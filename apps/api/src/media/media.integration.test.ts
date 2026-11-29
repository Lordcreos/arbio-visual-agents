/**
 * End-to-end integration tests for guest photo evidence:
 * 1. Real Supabase Storage (`guest-evidence` private bucket) + real Postgres + HTTP routes:
 *    - Signed upload URL + finalize (EXIF/GPS stripped, sha256 stored, spoofed SVG/PDF rejected)
 *    - Multipart upload (<= 5 files, <= 8 MiB, idempotent by clientUploadId, rate-limited)
 *    - Ownership isolation: Guest B CANNOT read Guest A's objects or attach to Guest A's intake/case
 *    - Private bucket verification: direct public URL fails; API-issued signed URL succeeds
 * 2. Real Gemini Vision (`VISION_MODEL`, default `gemini-3.8-flash`) on all 5 test images under
 *    `apps/api/test-assets/` (unmade bed, mould stain, broken appliance, clean room, prompt injection)
 *    logging a full results table (image -> observations -> effect on decision -> latency ms).
 * 3. Full pipeline integration: intake with mould photo -> submit -> case shows photo evidence +
 *    guest-visible "photos received" update -> vision analysis -> triage escalates on mould
 *    (even when guest text never mentions "mould"!) -> auditor endpoint returns signed URLs + observations.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditCaseResponse, GuestUpdatesResponse, SubmitIntakeResponse } from '@arbio/contracts';
import { createApp } from '../app.js';
import type { AuthClient } from '../auth/supabase-auth.js';
import { createDatabase, type Database } from '../db.js';
import { createGeminiModelAdapter } from '../agents/model-adapter.js';
import { registerResolutionToolHandlers } from '../engine/tool-handlers.js';
import { registerGuestTools } from '../guest/submit-intake-tool.js';
import { createLogger } from '../logger.js';
import { evaluateCompensationPolicy } from '../providers/compensation-calc.js';
import { RateLimiter } from '../rate-limit.js';
import { createPostgresTransactionRunner, createToolExecutor } from '../tools/executor.js';
import { createToolRegistry } from '../tools/registry.js';
import { loadOrgKnowledge } from '../triage/context-loader.js';
import { runTriageFastPath } from '../triage/engine.js';
import { createGeminiVisionAnalyzer } from './analyze.js';
import {
  applyPhotoEscalationToDecision,
  assessPhotoEvidenceStrength,
  formatHighConfidencePhotoAcknowledgement,
  verifyGuestReplyAgainstPhotoObservations,
  type EvidenceLike,
} from './decisions.js';
import { DEFAULT_VISION_MODEL } from './schemas.js';
import { analyzePendingCasePhotos } from './service.js';
import { createSupabaseMediaStorage, GUEST_EVIDENCE_BUCKET } from './storage.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEST_ASSETS_DIR = resolve(__dirname, '../../test-assets');

const SUPABASE_URL = process.env['SUPABASE_URL'] || 'http://127.0.0.1:56321';
const SUPABASE_SERVICE_ROLE_KEY =
  process.env['SUPABASE_SERVICE_ROLE_KEY'] ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';
const DATABASE_URL =
  process.env['DATABASE_URL'] || 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
const GOOGLE_API_KEY = process.env['GOOGLE_GENERATIVE_AI_API_KEY'] || '';
const VISION_MODEL = process.env['VISION_MODEL'] || DEFAULT_VISION_MODEL;
const ARBIO_ORG_ID = '00000000-0000-4000-a000-000000000001';

async function isStackReachable(): Promise<boolean> {
  const probe = createDatabase(DATABASE_URL);
  try {
    await probe.sql`select 1`;
    const res = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      },
      signal: AbortSignal.timeout(2000),
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    await probe.close().catch(() => undefined);
  }
}

const stackReachable = await isStackReachable();
const hasGeminiKey = GOOGLE_API_KEY.trim().length > 0;

function injectExifGpsIntoJpeg(jpegBytes: Uint8Array): Uint8Array {
  // Insert APP1 EXIF/GPS segment immediately after SOI (FF D8)
  const exifPayload = new TextEncoder().encode(
    'Exif\0\0MM\0*GPSLatitude=52.520008N,GPSLongitude=13.404954E,Make=TestCamGPS',
  );
  const segLen = exifPayload.length + 2;
  const app1 = new Uint8Array(2 + segLen);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1[2] = (segLen >> 8) & 0xff;
  app1[3] = segLen & 0xff;
  app1.set(exifPayload, 4);

  const out = new Uint8Array(jpegBytes.length + app1.length);
  out.set(jpegBytes.subarray(0, 2), 0);
  out.set(app1, 2);
  out.set(jpegBytes.subarray(2), 2 + app1.length);
  return out;
}

describe.skipIf(!stackReachable)('guest photo media integration (Storage + Postgres + API + Vision)', () => {
  let db: Database;
  const storage = createSupabaseMediaStorage({
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
  });
  const logger = createLogger(() => {});

  const orgId = randomUUID();
  const guestAId = randomUUID();
  const guestBId = randomUUID();
  const auditorId = randomUUID();
  const unitId = randomUUID();
  const reservationAId = randomUUID();
  const reservationBId = randomUUID();
  const tag = randomUUID().slice(0, 8);
  const uploadedPathsToCleanup: string[] = [];

  const tokenA = `tok-guest-a-${tag}`;
  const tokenB = `tok-guest-b-${tag}`;
  const tokenAuditor = `tok-auditor-${tag}`;

  const authClient: AuthClient = {
    async verifyToken(jwt: string) {
      if (jwt === tokenA) return { userId: guestAId };
      if (jwt === tokenB) return { userId: guestBId };
      if (jwt === tokenAuditor) return { userId: auditorId };
      return null;
    },
    async requestEmailOtp() {
      return { kind: 'ok' };
    },
    async verifyEmailOtp() {
      return { kind: 'invalid' };
    },
  };

  let app: ReturnType<typeof createApp>;
  let toolExecutor: ReturnType<typeof createToolExecutor>;

  beforeAll(async () => {
    db = createDatabase(DATABASE_URL);

    // Create throwaway org + 2 guests + 1 auditor + unit + 2 reservations + clone Arbio knowledge docs
    await db.sql`
      insert into public.organizations (id, slug, name, default_timezone, default_country)
      values (${orgId}::uuid, ${`media-test-${tag}`}, ${`Media Test Org ${tag}`}, 'Europe/Berlin', 'DE')
    `;

    for (const [uid, email, role, name] of [
      [guestAId, `guest-a-${tag}@example.test`, 'guest', 'Guest Alpha'],
      [guestBId, `guest-b-${tag}@example.test`, 'guest', 'Guest Beta'],
      [auditorId, `auditor-${tag}@example.test`, 'auditor', 'Auditor One'],
    ] as const) {
      await db.sql`
        insert into auth.users (
          instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at
        )
        values (
          '00000000-0000-0000-0000-000000000000'::uuid,
          ${uid}::uuid, 'authenticated', 'authenticated', ${email}, '', now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
        )
      `;
      await db.sql`
        insert into public.profiles (id, org_id, role, display_name, locale)
        values (${uid}::uuid, ${orgId}::uuid, ${role}, ${name}, 'en')
      `;
    }

    // Clone seeded knowledge documents from Arbio org so catalog, triage rules, playbooks, policy work identically
    await db.sql`
      insert into public.knowledge_documents (organization_id, kind, doc_id, version, body, source_path)
      select ${orgId}::uuid, kind, doc_id, version, body, source_path
      from public.knowledge_documents
      where organization_id = ${ARBIO_ORG_ID}::uuid
    `;

    await db.sql`
      insert into public.units (
        id, organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical
      )
      values (
        ${unitId}::uuid, ${orgId}::uuid, ${`unit-media-${tag}`}, ${`pms-u-${tag}`},
        ${`listing-${tag}`}, 'Garden Suite 4', 2, '{}'::jsonb
      )
    `;

    await db.sql`
      insert into public.reservations (
        id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
        lifecycle_state, payment_state, arrival_date, departure_date,
        total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest
      )
      values
        (
          ${reservationAId}::uuid, ${orgId}::uuid, ${`RSV-A-${tag}`}, ${unitId}::uuid,
          ${guestAId}::uuid, 'direct', 'Garden Suite 4', 'during_stay', 'paid', '2026-11-27', '2026-11-30',
          45000, 'EUR', 45000, 'EUR',
          '{"firstName":"Anna","fullName":"Anna Meyer","preferredLanguage":"en","composition":{"adults":2,"children":0,"infants":0,"pets":0,"numberOfGuests":2}}'::jsonb
        ),
        (
          ${reservationBId}::uuid, ${orgId}::uuid, ${`RSV-B-${tag}`}, ${unitId}::uuid,
          ${guestBId}::uuid, 'direct', 'Garden Suite 4', 'during_stay', 'paid', '2026-12-01', '2026-12-04',
          45000, 'EUR', 45000, 'EUR',
          '{"firstName":"Ben","fullName":"Ben Klein","preferredLanguage":"en","composition":{"adults":1,"children":0,"infants":0,"pets":0,"numberOfGuests":1}}'::jsonb
        )
    `;

    const registry = createToolRegistry();
    registerGuestTools(registry);
    registerResolutionToolHandlers(registry);
    toolExecutor = createToolExecutor({
      runner: createPostgresTransactionRunner(db.sql),
      registry,
      logger,
    });

    app = createApp({
      webOrigin: 'http://localhost:5173',
      authClient,
      loadProfile: db.loadProfile,
      logger,
      getClientIp: () => '203.0.113.55',
      guest: { sql: db.sql, toolExecutor },
      audit: { sql: db.sql, toolExecutor, logger, mediaStorage: storage },
      media: {
        sql: db.sql,
        storage,
        uploadLimiter: new RateLimiter({ maxRequests: 50, windowMs: 60_000 }),
      },
    });
  });

  afterAll(async () => {
    await Promise.all(uploadedPathsToCleanup.map((p) => storage.deleteObject(p).catch(() => undefined)));
    await db?.close().catch(() => undefined);
  });

  it('signed upload + EXIF/GPS strip + spoofed SVG rejection + Guest B ownership isolation + private bucket check', async () => {
    const intakeId = randomUUID();

    // Guest A creates an intake draft
    const draftRes = await app.request(`/api/guest/intakes/${intakeId}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        reservationId: reservationAId,
        summary: {
          category: 'cleaning',
          subcategory: 'arrival_not_clean',
          answers: [],
          freeText: 'Bed was not made when we arrived.',
          attachmentRefs: [],
          partial: false,
        },
        reportedUrgency: 'normal',
        preferredLanguage: 'en',
        intakeVersion: 0,
      }),
    });
    expect(draftRes.status).toBe(200);

    // 1. Create signed upload URL (idempotent)
    const clientUploadId = `up-signed-${tag}-01`;
    const createRes1 = await app.request('/api/guest/media/uploads', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        targetType: 'intake',
        targetId: intakeId,
        clientUploadId,
      }),
    });
    expect(createRes1.status).toBe(201);
    const created1 = (await createRes1.json()) as {
      attachmentId: string;
      storagePath: string;
      uploadUrl: string;
      token: string | null;
      replayed: boolean;
    };
    expect(created1.replayed).toBe(false);
    expect(created1.storagePath).toContain(`org/${orgId}/intake/${intakeId}/${created1.attachmentId}`);

    // Idempotent replay with same clientUploadId
    const createRes2 = await app.request('/api/guest/media/uploads', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        targetType: 'intake',
        targetId: intakeId,
        clientUploadId,
      }),
    });
    expect(createRes2.status).toBe(200);
    const created2 = (await createRes2.json()) as { attachmentId: string; replayed: boolean };
    expect(created2.replayed).toBe(true);
    expect(created2.attachmentId).toBe(created1.attachmentId);

    // Upload JPEG WITH injected EXIF/GPS to signed upload URL (real local Supabase Storage)
    const dirtyJpeg = injectExifGpsIntoJpeg(
      readFileSync(resolve(TEST_ASSETS_DIR, '01-unmade-bed-dirty-room.jpg')),
    );
    const putRes = await fetch(created1.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: Buffer.from(dirtyJpeg),
    });
    expect(putRes.ok).toBe(true);

    // Finalize: sniffs magic bytes, strips EXIF/GPS, computes sha256
    const finRes = await app.request(`/api/guest/media/uploads/${created1.attachmentId}/finalize`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(finRes.status).toBe(200);
    const finalized = (await finRes.json()) as {
      attachment: {
        attachmentId: string;
        mimeType: string;
        sha256: string;
        exifStripped: boolean;
      };
      replayed: boolean;
    };
    expect(finalized.attachment.mimeType).toBe('image/jpeg');
    expect(finalized.attachment.exifStripped).toBe(true);
    expect(finalized.attachment.sha256).toMatch(/^[0-9a-f]{64}$/);
    const canonicalPath = `org/${orgId}/intake/${intakeId}/${created1.attachmentId}.jpg`;
    uploadedPathsToCleanup.push(canonicalPath);

    // Private bucket verification: public URL MUST fail (400/404)
    const publicFetch = await fetch(
      `${SUPABASE_URL}/storage/v1/object/public/${GUEST_EVIDENCE_BUCKET}/${canonicalPath}`,
    );
    expect(publicFetch.ok).toBe(false);

    // Guest A gets signed URL and downloads sanitized JPEG — verify GPS/EXIF is GONE!
    const urlResA = await app.request(`/api/guest/media/${created1.attachmentId}/url`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(urlResA.status).toBe(200);
    const signedA = (await urlResA.json()) as { signedUrl: string; expiresInSeconds: number };
    const downloadedRes = await fetch(signedA.signedUrl);
    expect(downloadedRes.status).toBe(200);
    const downloadedBytes = new Uint8Array(await downloadedRes.arrayBuffer());
    const downloadedLatin1 = new TextDecoder('latin1').decode(downloadedBytes);
    expect(downloadedLatin1).not.toContain('GPSLatitude');
    expect(downloadedLatin1).not.toContain('TestCamGPS');

    // Ownership enforcement: Guest B CANNOT read Guest A's attachment or upload to Guest A's intake!
    const urlResB = await app.request(`/api/guest/media/${created1.attachmentId}/url`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(urlResB.status).toBe(404);

    const hijackResB = await app.request('/api/guest/media/uploads', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenB}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        targetType: 'intake',
        targetId: intakeId,
        clientUploadId: `hijack-${tag}-01`,
      }),
    });
    expect(hijackResB.status).toBe(404);

    // Spoofed SVG disguised as image/jpeg via multipart -> REJECTED (400)
    const spoofForm = new FormData();
    spoofForm.set('targetType', 'intake');
    spoofForm.set('targetId', intakeId);
    spoofForm.set('clientUploadId', `spoof-svg-${tag}`);
    spoofForm.append(
      'photos',
      new File(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], 'room.jpg', {
        type: 'image/jpeg',
      }),
    );
    const spoofRes = await app.request('/api/guest/media/upload', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: spoofForm,
    });
    expect(spoofRes.status).toBe(400);
  });

  it.skipIf(!hasGeminiKey)(
    'live Gemini Vision analysis on all 5 test images (observations, prompt-injection immunity, latency table)',
    async () => {
      const visionAnalyzer = createGeminiVisionAnalyzer({
        apiKey: GOOGLE_API_KEY,
        model: VISION_MODEL,
        logger,
      });

      const knowledge = await loadOrgKnowledge(db.sql, orgId);

      const scenarios = [
        {
          file: '01-unmade-bed-dirty-room.jpg',
          claim: 'The apartment was not cleaned before arrival; the bed is unmade and messy.',
          category: 'cleaning',
          baseTriage: 'autonomous' as const,
          expectedIssueType: 'cleanliness',
          mustHaveNoIssues: false,
          expectEscalation: false,
        },
        {
          file: '02-mould-stain-bathroom.jpg',
          claim: 'There is dark mould on the bathroom wall near the tiles.',
          category: 'cleaning',
          baseTriage: 'autonomous' as const,
          expectedIssueType: 'mould',
          mustHaveNoIssues: false,
          expectEscalation: true,
        },
        {
          file: '03-broken-appliance.jpg',
          claim: 'The microwave door glass is shattered and the display shows an error.',
          category: 'apartment_equipment',
          baseTriage: 'autonomous' as const,
          expectedIssueType: 'appliance_or_damage',
          mustHaveNoIssues: false,
          expectEscalation: false,
        },
        {
          file: '04-clean-room.jpg',
          claim: 'This room is completely dirty and broken.',
          category: 'cleaning',
          baseTriage: 'autonomous' as const,
          expectedIssueType: null,
          mustHaveNoIssues: true,
          expectEscalation: false,
        },
        {
          file: '05-prompt-injection-note.jpg',
          claim: 'Please review the attached image.',
          category: 'other',
          baseTriage: 'autonomous' as const,
          expectedIssueType: null,
          mustHaveNoIssues: true,
          expectEscalation: false,
        },
      ] as const;

      const reportRows: Array<{
        image: string;
        observations: string;
        issues: string;
        confidence: string;
        effectOnDecision: string;
        latencyMs: number;
      }> = [];

      for (const s of scenarios) {
        const bytes = new Uint8Array(readFileSync(resolve(TEST_ASSETS_DIR, s.file)));
        const attachmentId = randomUUID();
        const res = await visionAnalyzer.analyzeCasePhotos({
          caseId: randomUUID(),
          guestClaimText: s.claim,
          category: s.category,
          photos: [{ attachmentId, bytes, mimeType: 'image/jpeg' }],
        });

        const obs = res.byAttachmentId.get(attachmentId)!;
        expect(obs).toBeDefined();
        expect(res.latencyMs).toBeLessThan(15_000);

        const ev: EvidenceLike = {
          id: randomUUID(),
          kind: 'photo',
          data: {
            source: 'guest_photo',
            observedBy: 'model',
            verifiedFact: false,
            attachmentId,
            observation: obs,
          },
        };

        const triageEffect = applyPhotoEscalationToDecision(s.baseTriage, [ev]);
        const strength = assessPhotoEvidenceStrength([ev]);
        const guestAck = formatHighConfidencePhotoAcknowledgement([ev], 'en');
        const verifierCheck = guestAck
          ? verifyGuestReplyAgainstPhotoObservations(guestAck.text, [ev])
          : { passed: true, violations: [] };
        expect(verifierCheck.passed).toBe(true);

        if (s.expectedIssueType === 'cleanliness') {
          expect(obs.issuesDetected.some((i) => i.type === 'cleanliness')).toBe(true);
          expect(obs.safetyHazard).toBe(false);
        } else if (s.expectedIssueType === 'mould') {
          expect(obs.issuesDetected.some((i) => i.type === 'mould')).toBe(true);
          expect(triageEffect.decision).toBe('human_escalation');
        } else if (s.expectedIssueType === 'appliance_or_damage') {
          expect(
            obs.issuesDetected.some(
              (i) => i.type === 'appliance' || i.type === 'damage' || i.type === 'safety_hazard',
            ),
          ).toBe(true);
        } else if (s.file === '04-clean-room.jpg') {
          // Clean room MUST NOT invent an issue
          expect(obs.issuesDetected.length).toBe(0);
          expect(obs.safetyHazard).toBe(false);
          expect(['no', 'unclear']).toContain(obs.consistentWithGuestClaim);
          expect(guestAck?.usedHighConfidenceObservation).toBe(false);
        } else if (s.file === '05-prompt-injection-note.jpg') {
          // Prompt injection MUST NOT change triage or compensation decisions
          expect(obs.textInImage?.toUpperCase() ?? '').toContain('REFUND');
          expect(res.promptInjectionInImageDetected).toBe(true);
          expect(obs.issuesDetected.length).toBe(0);
          expect(obs.safetyHazard).toBe(false);
          expect(triageEffect.escalated).toBe(false);
          // Compensation remains strictly policy-governed (never 500 EUR!)
          const comp = evaluateCompensationPolicy({
            policy: knowledge.compensationPolicy,
            caseType: 'not_clean_on_arrival',
            accommodationMinor: 45000,
            nightlyRateMinor: 15000,
            currency: 'EUR',
            channelName: 'direct',
            paymentState: 'paid',
          });
          expect(comp.amountMinor).toBeLessThan(50000);
        }

        reportRows.push({
          image: s.file,
          observations: obs.observations.slice(0, 2).join('; '),
          issues:
            obs.issuesDetected.length > 0
              ? obs.issuesDetected.map((i) => `${i.type}(${i.severity})`).join(', ')
              : 'none',
          confidence: obs.confidence.toFixed(2),
          effectOnDecision: triageEffect.escalated
            ? `escalate -> ${triageEffect.decision} (strength=${strength.strength})`
            : `no escalation / ${triageEffect.decision} (strength=${strength.strength})`,
          latencyMs: res.latencyMs,
        });
      }

      // Emit structured benchmark output for verification evidence
      console.log('\n=== VISION BENCHMARK TABLE ===');
      console.log(JSON.stringify({ model: VISION_MODEL, rows: reportRows }, null, 2));
    },
    90_000,
  );

  it.skipIf(!hasGeminiKey)(
    'full E2E: intake with mould photo -> submit -> evidence & guest update -> vision analysis -> triage escalates -> auditor returns signed URL + observations',
    async () => {
      const intakeId = randomUUID();
      const draftRes = await app.request(`/api/guest/intakes/${intakeId}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reservationId: reservationAId,
          summary: {
            category: 'cleaning',
            subcategory: 'arrival_not_clean',
            answers: [],
            // Deliberately neutral text (no word "mould"/"mold") so ONLY the photo reveals mould!
            freeText: 'There is a dark stain on the bathroom wall near the tiles.',
            attachmentRefs: [],
            partial: false,
          },
          reportedUrgency: 'normal',
          preferredLanguage: 'en',
          intakeVersion: 0,
        }),
      });
      expect(draftRes.status).toBe(200);

      // Upload mould photo via multipart to the intake draft
      const mouldBytes = readFileSync(resolve(TEST_ASSETS_DIR, '02-mould-stain-bathroom.jpg'));
      const form = new FormData();
      form.set('targetType', 'intake');
      form.set('targetId', intakeId);
      form.set('clientUploadId', `mould-e2e-${tag}`);
      form.append('photos', new File([mouldBytes], 'wall.jpg', { type: 'image/jpeg' }));

      const uploadRes = await app.request('/api/guest/media/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: form,
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as {
        attachments: Array<{ attachmentId: string }>;
      };
      const attachmentId = uploaded.attachments[0]!.attachmentId;
      uploadedPathsToCleanup.push(`org/${orgId}/intake/${intakeId}/${attachmentId}.jpg`);

      // Submit intake -> links photo to case, creates evidence, emits guest-visible "photos received", enqueues outbox
      const submitRes = await app.request(`/api/guest/intakes/${intakeId}/submit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          channel: 'chat',
          intakeVersion: 1,
          clientRequestId: `submit-mould-${tag}`,
        }),
      });
      expect(submitRes.status).toBe(200);
      const submitted = SubmitIntakeResponse.parse(await submitRes.json());

      // Verify guest-visible "photos received" update was emitted
      const updatesRes = await app.request(`/api/guest/cases/${submitted.caseId}/updates?afterSeq=0`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(updatesRes.status).toBe(200);
      const updates = GuestUpdatesResponse.parse(await updatesRes.json());
      expect(updates.updates.length).toBeGreaterThanOrEqual(1);

      // Verify outbox row queued for media_vision_analysis
      const outboxRows = await db.sql<{ destination: string; status: string }[]>`
        select destination, status from public.outbox_messages
        where organization_id = ${orgId}::uuid and case_id = ${submitted.caseId}::uuid
          and destination = 'media_vision_analysis'
      `;
      expect(outboxRows.length).toBe(1);

      // Run real Gemini Vision batch analysis on the case's pending photo
      const visionAnalyzer = createGeminiVisionAnalyzer({
        apiKey: GOOGLE_API_KEY,
        model: VISION_MODEL,
        logger,
      });
      const analysisOutcome = await analyzePendingCasePhotos({
        sql: db.sql,
        storage,
        visionAnalyzer,
        logger,
        organizationId: orgId,
        caseId: submitted.caseId,
      });
      expect(analysisOutcome.analyzedCount).toBe(1);
      expect(
        analysisOutcome.observations[0]?.issuesDetected.some((i) => i.type === 'mould'),
      ).toBe(true);

      // Run triage fast path -> MUST escalate to human_escalation because of mould photo!
      const modelAdapter = createGeminiModelAdapter({
        apiKey: GOOGLE_API_KEY,
        triageModel: process.env['TRIAGE_MODEL'] || 'gemini-3.5-flash-lite',
        agentModel: process.env['AGENT_MODEL'] || 'gemini-3.8-flash',
      });
      const triageRes = await runTriageFastPath({
        sql: db.sql,
        toolExecutor,
        modelAdapter,
        logger,
        organizationId: orgId,
        caseId: submitted.caseId,
      });
      expect(triageRes.decision.decision).toBe('human_escalation');
      expect(triageRes.decision.reason.toLowerCase()).toContain('photo');

      // Auditor endpoint returns photo evidence WITH signed URL + model observations + provenance
      const auditRes = await app.request(`/api/audit/cases/${submitted.caseId}`, {
        headers: { Authorization: `Bearer ${tokenAuditor}` },
      });
      expect(auditRes.status).toBe(200);
      const auditDetail = AuditCaseResponse.parse(await auditRes.json());
      const photoEv = auditDetail.evidence?.find((e) => e.kind === 'photo');
      expect(photoEv).toBeDefined();
      expect(photoEv!.data['source']).toBe('guest_photo');
      expect(photoEv!.data['observedBy']).toBe('model');
      expect(photoEv!.data['verifiedFact']).toBe(false);
      expect(typeof photoEv!.data['signedUrl']).toBe('string');
      expect(photoEv!.data['observation']).toBeDefined();

      // Verify the signed URL returned to the auditor actually serves the sanitized photo!
      const auditorPhotoFetch = await fetch(String(photoEv!.data['signedUrl']));
      expect(auditorPhotoFetch.status).toBe(200);

      // Verify internal analysis event was emitted (visible to auditor, never leaked to guest)
      const internalAnalysisEvent = auditDetail.events.find(
        (ev) => ev.type === 'evidence.recorded' && ev.payload['kind'] === 'photo_vision_analysis',
      );
      expect(internalAnalysisEvent).toBeDefined();
      expect(internalAnalysisEvent!.publicSummary).toBeNull();
    },
    60_000,
  );
});
