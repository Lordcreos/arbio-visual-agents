/**
 * Server-side photo validation, magic-byte MIME sniffing, EXIF/GPS metadata stripping,
 * sha256 hashing, and canonical storage path construction.
 *
 * Security invariants:
 * - NEVER trust client-supplied MIME type or filename.
 * - Accept ONLY JPEG, PNG, WebP, and HEIC verified by magic bytes.
 * - Explicitly reject SVG, XML, PDF, HTML, scripts, GIF, BMP, and malformed/truncated headers.
 * - Strip EXIF, GPS, XMP, IPTC, and text comments before persisting finalized objects.
 */
import { createHash } from 'node:crypto';
import type {
  AllowedPhotoExtension,
  AllowedPhotoMime,
  MediaTargetType,
} from './schemas.js';
import { MAX_PHOTO_BYTES, MAX_PHOTOS_PER_TARGET } from './schemas.js';

export interface SniffedImage {
  mimeType: AllowedPhotoMime;
  extension: AllowedPhotoExtension;
}

export class MediaValidationError extends Error {
  readonly code:
    | 'empty_file'
    | 'file_too_large'
    | 'too_many_files'
    | 'unsupported_mime'
    | 'malformed_image';

  constructor(
    code:
      | 'empty_file'
      | 'file_too_large'
      | 'too_many_files'
      | 'unsupported_mime'
      | 'malformed_image',
    message: string,
  ) {
    super(message);
    this.name = 'MediaValidationError';
    this.code = code;
  }
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']);

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  const limit = Math.min(end, bytes.length);
  for (let i = start; i < limit; i += 1) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) >>> 0) +
    ((bytes[offset + 1]! << 16) >>> 0) +
    ((bytes[offset + 2]! << 8) >>> 0) +
    bytes[offset + 3]!
  );
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! >>> 0) +
    ((bytes[offset + 1]! << 8) >>> 0) +
    ((bytes[offset + 2]! << 16) >>> 0) +
    ((bytes[offset + 3]! << 24) >>> 0)
  );
}

function writeUint32LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function looksLikeTextOrActiveDocument(bytes: Uint8Array): boolean {
  const head = asciiSlice(bytes, 0, Math.min(256, bytes.length)).trimStart().toLowerCase();
  return (
    head.startsWith('%pdf-') ||
    head.startsWith('<svg') ||
    head.startsWith('<?xml') ||
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    head.startsWith('#!')
  );
}

/**
 * Sniffs real image format strictly from file magic bytes (never trusts client MIME or filename).
 * Allows ONLY: JPEG, PNG, WebP, HEIC. Rejects SVG, PDF, HTML, GIF, etc.
 */
export function sniffImageMagicBytes(bytes: Uint8Array): SniffedImage {
  if (bytes.length === 0) {
    throw new MediaValidationError('empty_file', 'Uploaded file is empty');
  }
  if (bytes.length > MAX_PHOTO_BYTES) {
    throw new MediaValidationError(
      'file_too_large',
      `File exceeds maximum allowed size of ${MAX_PHOTO_BYTES} bytes`,
    );
  }
  if (bytes.length < 12) {
    throw new MediaValidationError('unsupported_mime', 'File header is too short to be a valid image');
  }

  if (looksLikeTextOrActiveDocument(bytes)) {
    throw new MediaValidationError(
      'unsupported_mime',
      'Active documents, SVG, XML, HTML, and PDF files are not allowed',
    );
  }

  // 1. JPEG: FF D8 FF followed by valid JPEG marker (E0..EF, DB, C0..CF, FE, C4)
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const marker = bytes[3]!;
    const validSecondMarker =
      (marker >= 0xe0 && marker <= 0xef) ||
      marker === 0xdb ||
      marker === 0xc0 ||
      marker === 0xc2 ||
      marker === 0xc4 ||
      marker === 0xfe;
    if (!validSecondMarker) {
      throw new MediaValidationError('malformed_image', 'Malformed JPEG header');
    }
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }

  // 2. PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR chunk
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    if (bytes.length < 24 || asciiSlice(bytes, 12, 16) !== 'IHDR') {
      throw new MediaValidationError('malformed_image', 'Malformed PNG header (missing IHDR)');
    }
    return { mimeType: 'image/png', extension: 'png' };
  }

  // 3. WebP: RIFF <size> WEBP + VP8 / VP8L / VP8X chunk
  if (asciiSlice(bytes, 0, 4) === 'RIFF' && asciiSlice(bytes, 8, 12) === 'WEBP') {
    if (bytes.length < 16) {
      throw new MediaValidationError('malformed_image', 'Truncated WebP file');
    }
    const fourcc = asciiSlice(bytes, 12, 16);
    if (fourcc !== 'VP8 ' && fourcc !== 'VP8L' && fourcc !== 'VP8X') {
      throw new MediaValidationError('malformed_image', 'Malformed WebP bitstream chunk');
    }
    return { mimeType: 'image/webp', extension: 'webp' };
  }

  // 4. HEIC / HEIF: ISO BMFF `ftyp` box with HEIC-compatible brand
  if (asciiSlice(bytes, 4, 8) === 'ftyp') {
    const boxSize = readUint32BE(bytes, 0);
    if (boxSize < 16 || boxSize > bytes.length) {
      throw new MediaValidationError('malformed_image', 'Malformed HEIC ftyp box');
    }
    const majorBrand = asciiSlice(bytes, 8, 12);
    if (HEIC_BRANDS.has(majorBrand)) {
      return { mimeType: 'image/heic', extension: 'heic' };
    }
    for (let pos = 16; pos + 4 <= boxSize; pos += 4) {
      if (HEIC_BRANDS.has(asciiSlice(bytes, pos, pos + 4))) {
        return { mimeType: 'image/heic', extension: 'heic' };
      }
    }
  }

  throw new MediaValidationError(
    'unsupported_mime',
    'Unsupported file type: only JPEG, PNG, WebP, and HEIC images are allowed',
  );
}

export function assertBatchCountWithinLimit(existingCount: number, addingCount: number): void {
  if (addingCount <= 0) {
    throw new MediaValidationError('empty_file', 'At least one photo file is required');
  }
  if (existingCount + addingCount > MAX_PHOTOS_PER_TARGET) {
    throw new MediaValidationError(
      'too_many_files',
      `Maximum ${MAX_PHOTOS_PER_TARGET} photos allowed per intake or case`,
    );
  }
}

// ---------- EXIF / GPS / XMP / IPTC metadata stripping ----------

/**
 * Strips all metadata segments (APP1 EXIF/GPS/XMP, APP12, APP13 IPTC/Photoshop, COM comments,
 * APP3..APP11, APP15) from a JPEG while keeping image decoding tables, JFIF APP0, Adobe APP14,
 * SOF frames, and entropy-coded SOS..EOI scan data intact.
 */
function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new MediaValidationError('malformed_image', 'Invalid JPEG start of image');
  }

  const out: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
  let pos = 2;

  while (pos < bytes.length) {
    // Skip any 0xFF fill bytes before marker
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= bytes.length) break;

    const marker = bytes[pos]!;
    pos += 1;

    // EOI
    if (marker === 0xd9) {
      out.push(new Uint8Array([0xff, 0xd9]));
      break;
    }

    // Standalone markers without length (RST0..RST7, TEM, SOI)
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xd8) {
      out.push(new Uint8Array([0xff, marker]));
      continue;
    }

    // SOS (Start of Scan): copy SOS header + entropy-coded image data to EOI verbatim
    if (marker === 0xda) {
      out.push(bytes.subarray(pos - 2));
      break;
    }

    if (pos + 2 > bytes.length) {
      throw new MediaValidationError('malformed_image', 'Truncated JPEG segment length');
    }
    const segLen = (bytes[pos]! << 8) | bytes[pos + 1]!;
    if (segLen < 2 || pos + segLen > bytes.length) {
      throw new MediaValidationError('malformed_image', 'Invalid JPEG segment length');
    }

    // Strip:
    // - APP1 (0xE1: EXIF, GPS, XMP)
    // - APP2..APP13, APP15 (0xE2..0xED, 0xEF: ICC/IPTC/FlashPix/Adobe meta — keep APP0 JFIF & APP14 Adobe color)
    // - COM (0xFE: comments)
    const isMetadataSegment =
      marker === 0xe1 ||
      (marker >= 0xe2 && marker <= 0xed) ||
      marker === 0xef ||
      marker === 0xfe;

    if (!isMetadataSegment) {
      out.push(new Uint8Array([0xff, marker]));
      out.push(bytes.subarray(pos, pos + segLen));
    }

    pos += segLen;
  }

  return concatBytes(out);
}

const PNG_SAFE_CHUNKS = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'bKGD',
  'pHYs',
]);

/**
 * Strips all metadata chunks (`eXIf`, `tEXt`, `zTXt`, `iTXt`, `tIME`, unknown/private chunks)
 * from a PNG while retaining critical image & color rendering chunks.
 */
function stripPngMetadata(bytes: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [bytes.subarray(0, 8)]; // PNG signature
  let pos = 8;

  while (pos + 12 <= bytes.length) {
    const chunkLen = readUint32BE(bytes, pos);
    const totalLen = 12 + chunkLen;
    if (pos + totalLen > bytes.length) {
      throw new MediaValidationError('malformed_image', 'Truncated PNG chunk');
    }
    const chunkType = asciiSlice(bytes, pos + 4, pos + 8);
    if (PNG_SAFE_CHUNKS.has(chunkType)) {
      out.push(bytes.subarray(pos, pos + totalLen));
    }
    pos += totalLen;
    if (chunkType === 'IEND') break;
  }

  return concatBytes(out);
}

/**
 * Strips `EXIF` and `XMP ` RIFF chunks from WebP and clears their feature flags in `VP8X`.
 */
function stripWebpMetadata(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let pos = 12;

  while (pos + 8 <= bytes.length) {
    const fourcc = asciiSlice(bytes, pos, pos + 4);
    const chunkSize = readUint32LE(bytes, pos + 4);
    const paddedSize = chunkSize + (chunkSize % 2);
    const end = pos + 8 + paddedSize;
    if (end > bytes.length) {
      throw new MediaValidationError('malformed_image', 'Truncated WebP RIFF chunk');
    }

    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const slice = new Uint8Array(bytes.subarray(pos, end));
      if (fourcc === 'VP8X' && slice.length >= 12) {
        // Clear EXIF (0x08) and XMP (0x04) bits in VP8X flags byte
        slice[8] = slice[8]! & ~(0x08 | 0x04);
      }
      chunks.push(slice);
    }

    pos = end;
  }

  const body = concatBytes(chunks);
  const result = new Uint8Array(12 + body.length);
  result.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  writeUint32LE(result, 4, 4 + body.length);
  result.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  result.set(body, 12);
  return result;
}

/**
 * Scrubs EXIF / XMP / UUID metadata payloads from HEIC/HEIF containers without breaking `iloc`
 * offsets for the HEVC image bitstream:
 * - Drops top-level `uuid` (XMP) boxes
 * - Zeroes inline `Exif\0\0` and `<?xpacket` / `<x:xmpmeta` metadata payloads in place.
 */
function stripHeicMetadata(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes);

  // Zero any embedded Exif TIFF payload or XMP packet markers cleanly in-place
  const patterns: Array<{ marker: string; endMarker?: string; maxLen: number }> = [
    { marker: 'Exif\u0000\u0000', maxLen: 65_536 },
    { marker: '<?xpacket', endMarker: '<?xpacket end=', maxLen: 65_536 },
    { marker: '<x:xmpmeta', endMarker: '</x:xmpmeta>', maxLen: 65_536 },
  ];

  const ascii = asciiSlice(copy, 0, copy.length);
  for (const p of patterns) {
    let idx = ascii.indexOf(p.marker);
    while (idx !== -1) {
      let endIdx = Math.min(copy.length, idx + p.maxLen);
      if (p.endMarker) {
        const foundEnd = ascii.indexOf(p.endMarker, idx);
        if (foundEnd !== -1) {
          endIdx = Math.min(copy.length, foundEnd + p.endMarker.length + 16);
        }
      } else {
        // For Exif inside HEIC, scrub up to the next ISO box boundary or 4 KiB
        endIdx = Math.min(copy.length, idx + 4096);
      }
      copy.fill(0, idx, endIdx);
      idx = ascii.indexOf(p.marker, endIdx);
    }
  }

  // Also strip top-level `uuid` boxes cleanly if present after ftyp
  const boxes: Uint8Array[] = [];
  let pos = 0;
  let allBoxesValid = true;
  while (pos + 8 <= copy.length) {
    const size = readUint32BE(copy, pos);
    const type = asciiSlice(copy, pos + 4, pos + 8);
    if (size === 0) {
      if (type !== 'uuid') boxes.push(copy.subarray(pos));
      pos = copy.length;
      break;
    }
    if (size < 8 || pos + size > copy.length) {
      allBoxesValid = false;
      break;
    }
    if (type !== 'uuid') {
      boxes.push(copy.subarray(pos, pos + size));
    }
    pos += size;
  }

  if (allBoxesValid && pos === copy.length && boxes.length > 0) {
    return concatBytes(boxes);
  }
  return copy;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Strips EXIF, GPS, XMP, IPTC, and comments from verified JPEG/PNG/WebP/HEIC image bytes.
 */
export function stripImageMetadata(bytes: Uint8Array, mimeType: AllowedPhotoMime): Uint8Array {
  switch (mimeType) {
    case 'image/jpeg':
      return stripJpegMetadata(bytes);
    case 'image/png':
      return stripPngMetadata(bytes);
    case 'image/webp':
      return stripWebpMetadata(bytes);
    case 'image/heic':
      return stripHeicMetadata(bytes);
  }
}

export function computeSha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export interface ValidatedSanitizedImage {
  mimeType: AllowedPhotoMime;
  extension: AllowedPhotoExtension;
  sanitizedBytes: Uint8Array;
  byteSize: number;
  sha256: string;
  exifStripped: true;
}

/**
 * Full server-side photo validation pipeline:
 * 1. Enforce size bounds (1 byte .. 8 MiB)
 * 2. Sniff real MIME from magic bytes (JPEG/PNG/WebP/HEIC only; never trust client MIME/filename)
 * 3. Strip EXIF/GPS/XMP/IPTC metadata
 * 4. Compute sha256 of the sanitized bytes
 */
export function validateAndSanitizePhoto(rawBytes: Uint8Array): ValidatedSanitizedImage {
  const sniffed = sniffImageMagicBytes(rawBytes);
  const sanitizedBytes = stripImageMetadata(rawBytes, sniffed.mimeType);
  if (sanitizedBytes.length === 0 || sanitizedBytes.length > MAX_PHOTO_BYTES) {
    throw new MediaValidationError('malformed_image', 'Sanitized image is invalid or exceeds size limit');
  }
  return {
    mimeType: sniffed.mimeType,
    extension: sniffed.extension,
    sanitizedBytes,
    byteSize: sanitizedBytes.length,
    sha256: computeSha256Hex(sanitizedBytes),
    exifStripped: true,
  };
}

/**
 * Canonical private bucket path:
 * `org/<orgId>/<case|intake>/<targetId>/<attachmentId>.<ext>`
 */
export function buildCanonicalStoragePath(params: {
  organizationId: string;
  targetType: MediaTargetType;
  targetId: string;
  attachmentId: string;
  extension: AllowedPhotoExtension | 'bin';
}): string {
  return `org/${params.organizationId}/${params.targetType}/${params.targetId}/${params.attachmentId}.${params.extension}`;
}

export { writeUint32BE };
