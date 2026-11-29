/**
 * Storage adapter over Supabase Storage private bucket `guest-evidence`.
 *
 * Security invariants:
 * - Uses Supabase service-role client ONLY on the server after explicit org + ownership checks.
 * - Never exposes raw bucket objects publicly; read access is via short-lived signed URLs only.
 * - Includes an in-memory implementation (`createInMemoryMediaStorage`) with real signed URL
 *   token expiry so unit tests verify expiry and isolation deterministically.
 */
import { randomBytes } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  SIGNED_UPLOAD_URL_TTL_SECONDS,
} from './schemas.js';

export const GUEST_EVIDENCE_BUCKET = 'guest-evidence';

export interface SignedUploadTarget {
  uploadUrl: string;
  token: string | null;
  expiresInSeconds: number;
}

export interface SignedReadTarget {
  signedUrl: string;
  expiresAt: string;
  expiresInSeconds: number;
}

export interface MediaStorageAdapter {
  readonly bucket: string;
  createSignedUploadUrl(path: string, expiresInSeconds?: number): Promise<SignedUploadTarget>;
  uploadObject(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  downloadObject(path: string): Promise<Uint8Array | null>;
  deleteObject(path: string): Promise<void>;
  createSignedReadUrl(path: string, expiresInSeconds?: number): Promise<SignedReadTarget>;
}

export interface SupabaseMediaStorageConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
  bucket?: string;
}

export function createSupabaseMediaStorage(config: SupabaseMediaStorageConfig): MediaStorageAdapter {
  if (!config.supabaseUrl || !config.serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for MediaStorageAdapter.');
  }

  const bucket = config.bucket ?? GUEST_EVIDENCE_BUCKET;
  const client: SupabaseClient = createClient(config.supabaseUrl, config.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return {
    bucket,

    async createSignedUploadUrl(
      path: string,
      expiresInSeconds: number = SIGNED_UPLOAD_URL_TTL_SECONDS,
    ): Promise<SignedUploadTarget> {
      const ttl = Math.max(60, Math.min(expiresInSeconds, 3600));
      // upsert: false prevents overwriting an already uploaded object at this path.
      // Note: Supabase Storage's upload JWT has a fixed upstream TTL; `finalizeMediaUpload`
      // additionally enforces this `ttl` (default 10 min) server-side against `created_at`.
      const { data, error } = await client.storage.from(bucket).createSignedUploadUrl(path, {
        upsert: false,
      });
      if (error || !data?.signedUrl) {
        throw new Error(`Failed to create signed upload URL: ${error?.message ?? 'unknown error'}`);
      }
      return {
        uploadUrl: data.signedUrl,
        token: data.token ?? null,
        expiresInSeconds: ttl,
      };
    },

    async uploadObject(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
      const { error } = await client.storage.from(bucket).upload(path, bytes, {
        contentType,
        upsert: true,
      });
      if (error) {
        throw new Error(`Failed to upload object to ${bucket}: ${error.message}`);
      }
    },

    async downloadObject(path: string): Promise<Uint8Array | null> {
      const { data, error } = await client.storage.from(bucket).download(path);
      if (error || !data) {
        const msg = error?.message ?? '';
        if (/not\s*found|404|object not found/i.test(msg)) {
          return null;
        }
        // Supabase Storage returns statusCode 400/404 for missing objects depending on version
        const status = (error as { statusCode?: string | number } | null)?.statusCode;
        if (status === 404 || status === '404' || status === 400 || status === '400') {
          return null;
        }
        throw new Error(`Failed to download object from ${bucket}: ${msg || 'unknown error'}`);
      }
      const ab = await data.arrayBuffer();
      return new Uint8Array(ab);
    },

    async deleteObject(path: string): Promise<void> {
      const { error } = await client.storage.from(bucket).remove([path]);
      if (error && !/not\s*found/i.test(error.message)) {
        throw new Error(`Failed to delete object from ${bucket}: ${error.message}`);
      }
    },

    async createSignedReadUrl(
      path: string,
      expiresInSeconds: number = DEFAULT_SIGNED_URL_TTL_SECONDS,
    ): Promise<SignedReadTarget> {
      const ttl = Math.max(1, Math.min(expiresInSeconds, 3600));
      const { data, error } = await client.storage.from(bucket).createSignedUrl(path, ttl);
      if (error || !data?.signedUrl) {
        throw new Error(`Failed to create signed read URL: ${error?.message ?? 'unknown error'}`);
      }
      const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
      return {
        signedUrl: data.signedUrl,
        expiresAt,
        expiresInSeconds: ttl,
      };
    },
  };
}

export interface InMemoryMediaStorage extends MediaStorageAdapter {
  /** Reads bytes via a signed URL token, enforcing expiry (returns null if expired/invalid). */
  fetchSignedUrl(signedUrl: string): { bytes: Uint8Array; contentType: string } | null;
  /** Uploads bytes via a signed upload URL, enforcing expiry and upsert: false. */
  uploadToSignedUrl(
    uploadUrl: string,
    bytes: Uint8Array,
    contentType: string,
  ): 'ok' | 'expired' | 'conflict' | 'invalid';
  hasObject(path: string): boolean;
  getObject(path: string): { bytes: Uint8Array; contentType: string } | undefined;
}

/**
 * Deterministic in-memory storage adapter for unit tests (with injectable clock to test signed URL expiry).
 */
export function createInMemoryMediaStorage(options?: {
  now?: () => number;
  baseUrl?: string;
}): InMemoryMediaStorage {
  const now = options?.now ?? (() => Date.now());
  const baseUrl = (options?.baseUrl ?? 'https://storage.local.test').replace(/\/$/, '');
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const readTokens = new Map<string, { path: string; expiresAtMs: number }>();
  const uploadTokens = new Map<string, { path: string; expiresAtMs: number; upsert: boolean }>();

  return {
    bucket: GUEST_EVIDENCE_BUCKET,

    async createSignedUploadUrl(
      path: string,
      expiresInSeconds: number = SIGNED_UPLOAD_URL_TTL_SECONDS,
    ): Promise<SignedUploadTarget> {
      const ttl = Math.max(60, Math.min(expiresInSeconds, 3600));
      const token = randomBytes(16).toString('hex');
      uploadTokens.set(token, {
        path,
        expiresAtMs: now() + ttl * 1000,
        upsert: false,
      });
      return {
        uploadUrl: `${baseUrl}/storage/v1/object/upload/sign/${GUEST_EVIDENCE_BUCKET}/${path}?token=${token}`,
        token,
        expiresInSeconds: ttl,
      };
    },

    async uploadObject(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
      objects.set(path, { bytes: new Uint8Array(bytes), contentType });
    },

    async downloadObject(path: string): Promise<Uint8Array | null> {
      const entry = objects.get(path);
      return entry ? new Uint8Array(entry.bytes) : null;
    },

    async deleteObject(path: string): Promise<void> {
      objects.delete(path);
    },

    async createSignedReadUrl(
      path: string,
      expiresInSeconds: number = DEFAULT_SIGNED_URL_TTL_SECONDS,
    ): Promise<SignedReadTarget> {
      const ttl = Math.max(1, Math.min(expiresInSeconds, 3600));
      const token = randomBytes(16).toString('hex');
      const expiresAtMs = now() + ttl * 1000;
      readTokens.set(token, { path, expiresAtMs });
      return {
        signedUrl: `${baseUrl}/storage/v1/object/sign/${GUEST_EVIDENCE_BUCKET}/${path}?token=${token}`,
        expiresAt: new Date(expiresAtMs).toISOString(),
        expiresInSeconds: ttl,
      };
    },

    fetchSignedUrl(signedUrl: string): { bytes: Uint8Array; contentType: string } | null {
      try {
        const parsed = new URL(signedUrl);
        const token = parsed.searchParams.get('token');
        if (!token) return null;
        const grant = readTokens.get(token);
        if (!grant) return null;
        if (now() > grant.expiresAtMs) return null;
        const obj = objects.get(grant.path);
        return obj ? { bytes: new Uint8Array(obj.bytes), contentType: obj.contentType } : null;
      } catch {
        return null;
      }
    },

    uploadToSignedUrl(
      uploadUrl: string,
      bytes: Uint8Array,
      contentType: string,
    ): 'ok' | 'expired' | 'conflict' | 'invalid' {
      try {
        const parsed = new URL(uploadUrl);
        const token = parsed.searchParams.get('token');
        if (!token) return 'invalid';
        const grant = uploadTokens.get(token);
        if (!grant) return 'invalid';
        if (now() > grant.expiresAtMs) return 'expired';
        if (!grant.upsert && objects.has(grant.path)) return 'conflict';
        objects.set(grant.path, { bytes: new Uint8Array(bytes), contentType });
        return 'ok';
      } catch {
        return 'invalid';
      }
    },

    hasObject(path: string): boolean {
      return objects.has(path);
    },

    getObject(path: string): { bytes: Uint8Array; contentType: string } | undefined {
      return objects.get(path);
    },
  };
}
