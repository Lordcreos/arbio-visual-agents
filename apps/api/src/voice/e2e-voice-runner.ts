/**
 * Scripted End-to-End Voice Run from Node (WP-B9 acceptance evidence).
 *
 * Runs REAL Gradium TTS -> guest audio PCM -> HTTP voiceSession -> WebSocket proxy ->
 * REAL Gradium live STT -> REAL Postgres + Resolution Engine (triage + Concierge reply) ->
 * REAL Gradium streaming TTS -> saves guest WAV, Concierge spoken reply WAV, and full
 * transcript + per-stage latency table under a temp directory, in BOTH EN and DE!
 *
 * Usage:
 *   node --env-file=.env --import tsx apps/api/src/voice/e2e-voice-runner.ts
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { VoiceSessionResponse } from '@arbio/contracts';
import { createGeminiModelAdapter } from '../agents/model-adapter.js';
import { createApp } from '../app.js';
import type { AuthClient } from '../auth/supabase-auth.js';
import { createDatabase } from '../db.js';
import { registerResolutionToolHandlers } from '../engine/tool-handlers.js';
import { createResolutionWorker } from '../engine/worker.js';
import { loadEnv } from '../env.js';
import { registerGuestTools } from '../guest/submit-intake-tool.js';
import { createLogger } from '../logger.js';
import { createPostgresTransactionRunner, createToolExecutor } from '../tools/executor.js';
import { createToolRegistry } from '../tools/registry.js';
import { registerSignalTools } from '../triage/signal-tools.js';
import {
  attachVoiceWebSocketServer,
  createVoicePipeline,
  createVoiceProviderFromEnv,
  createVoiceSessionStore,
  encodeWav,
  resamplePcm16,
  type ServerVoiceMessage,
} from './index.js';

const ARBIO_ORG_ID = '00000000-0000-4000-a000-000000000001';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface E2eScenario {
  label: string;
  lang: 'en' | 'de';
  guestSentence: string;
  expectSafety?: boolean;
}

const SCENARIOS: readonly E2eScenario[] = [
  {
    label: 'EN_HOT_WATER',
    lang: 'en',
    guestSentence: 'Hello, there is no hot water in the shower since this morning. Can someone check it?',
  },
  {
    label: 'DE_HOT_WATER',
    lang: 'de',
    guestSentence: 'Hallo, wir haben seit heute Morgen kein warmes Wasser in der Dusche. Kann das jemand prüfen?',
  },
  {
    label: 'EN_SAFETY_GAS',
    lang: 'en',
    guestSentence: 'Help, there is a strong gas smell in the kitchen right now!',
    expectSafety: true,
  },
];

async function main() {
  const env = loadEnv();
  const logger = createLogger(() => undefined);
  const db = createDatabase(env.DATABASE_URL);
  const { sql } = db;
  const outDir = mkdtempSync(join(tmpdir(), 'arbio-voice-e2e-'));

  const provider = createVoiceProviderFromEnv(env);
  const toolRegistry = createToolRegistry();
  registerGuestTools(toolRegistry);
  registerResolutionToolHandlers(toolRegistry);
  registerSignalTools(toolRegistry);
  const toolExecutor = createToolExecutor({
    runner: createPostgresTransactionRunner(sql),
    registry: toolRegistry,
    logger,
  });
  const modelAdapter = createGeminiModelAdapter({
    apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
    triageModel: env.TRIAGE_MODEL,
    agentModel: env.AGENT_MODEL,
  });
  const worker = createResolutionWorker({
    sql,
    toolExecutor,
    modelAdapter,
    logger,
    pollIntervalMs: 60_000,
    timerSweepIntervalMs: 60_000,
  });

  const sessionStore = createVoiceSessionStore();
  const pipeline = createVoicePipeline({
    sql,
    logger,
    onCaseQueued: (orgId, caseId) => worker.processCase(orgId, caseId),
    onOutboxQueued: () => worker.pollOnce(),
    replyTimeoutMs: 15_000,
    replyPollIntervalMs: 30,
  });

  const httpServer = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wsHandle = attachVoiceWebSocketServer(httpServer, {
    provider,
    sessionStore,
    pipeline,
    webOrigin: env.WEB_ORIGIN,
    logger,
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  // Create isolated throwaway org + unit + guest for clean E2E run
  const tag = randomUUID().slice(0, 8);
  const orgId = randomUUID();
  const guestId = randomUUID();
  const unitId = randomUUID();
  const token = `voice-e2e-${tag}`;

  await sql`
    insert into public.organizations (id, slug, name)
    values (${orgId}::uuid, ${`b9-e2e-${tag}`}, 'Arbio E2E')
  `;
  await sql`
    insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
    select ${orgId}::uuid, kind, doc_id, version, body
    from public.knowledge_documents
    where organization_id = ${ARBIO_ORG_ID}::uuid
  `;
  await sql`
    insert into auth.users (
      id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token
    )
    values (
      ${guestId}::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      ${`voice-e2e-${tag}@test.local`}, '', now(), '{"provider":"email","providers":["email"]}'::jsonb,
      '{}'::jsonb, now(), now(), '', '', '', '', '', '', '', ''
    )
  `;
  await sql`
    insert into public.profiles (id, org_id, role, display_name, locale)
    values (${guestId}::uuid, ${orgId}::uuid, 'guest', 'Elena Guest', 'en')
  `;
  await sql`
    insert into public.property_nodes (organization_id, external_ref, layer, pms_id, parent_pms_id, name, city)
    values (${orgId}::uuid, ${`cty-e2e-${tag}`}, 'city', ${`c${tag}`}, null, 'Berlin', 'Berlin')
  `;
  await sql`
    insert into public.property_nodes (organization_id, external_ref, layer, pms_id, parent_pms_id, name, city)
    values (${orgId}::uuid, ${`bld-e2e-${tag}`}, 'building', ${`c${tag}.b`}, ${`c${tag}`}, 'Mitte Building', 'Berlin')
  `;
  await sql`
    insert into public.units (
      id, organization_id, external_ref, pms_id, parent_pms_id, listing_ref, name, max_occupancy,
      technical, wifi
    )
    values (
      ${unitId}::uuid, ${orgId}::uuid, ${`unit-e2e-${tag}`}, ${`c${tag}.b.u`}, ${`c${tag}.b`},
      ${`lst-e2e-${tag}`}, 'Mitte Loft 3A', 2, ${sql.json({})}, ${sql.json({})}
    )
  `;

  const authClient: AuthClient = {
    async verifyToken(t) {
      return t === token ? { userId: guestId, email: `voice-e2e-${tag}@test.local` } : null;
    },
    async requestEmailOtp() {
      return { kind: 'ok' };
    },
    async verifyEmailOtp() {
      return { kind: 'invalid' };
    },
  };

  const app = createApp({
    webOrigin: env.WEB_ORIGIN,
    getClientIp: () => '127.0.0.1',
    authClient,
    loadProfile: db.loadProfile,
    logger,
    voice: {
      sql,
      sessionStore,
      provider,
      apiPublicUrl: `http://127.0.0.1:${port}`,
    },
  });

  const summaryRows: Array<Record<string, unknown>> = [];

  try {
    for (const sc of SCENARIOS) {
      const reservationId = randomUUID();
      await sql`
        insert into public.reservations (
          id, organization_id, unit_id, customer_user_id, external_ref, channel_name, listing_name,
          lifecycle_state, payment_state, arrival_date, departure_date,
          total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest
        )
        values (
          ${reservationId}::uuid, ${orgId}::uuid, ${unitId}::uuid, ${guestId}::uuid,
          ${`res-${sc.label}-${tag}`}, 'direct', 'Mitte Loft 3A', 'during_stay', 'paid',
          '2026-11-27', '2026-12-01', 42000, 'EUR', 42000, 'EUR',
          ${sql.json({ firstName: 'Elena', fullName: 'Elena Guest', preferredLanguage: sc.lang })}
        )
      `;

      // 1. Synthesize realistic guest speech with Gradium TTS
      const synthGuest = await provider.synthesize(sc.guestSentence, { language: sc.lang });
      const guestPcm24 = resamplePcm16(synthGuest.pcm, synthGuest.sampleRate, 24000);
      const guestWavPath = join(outDir, `guest-${sc.label.toLowerCase()}.wav`);
      writeFileSync(guestWavPath, encodeWav(guestPcm24, 24000, 1));

      // 2. Request voice session via HTTP API
      const httpRes = await app.request(`/api/guest/reservations/${reservationId}/voice-session`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (httpRes.status !== 201) {
        throw new Error(`voice-session failed (${httpRes.status}): ${await httpRes.text()}`);
      }
      const session = VoiceSessionResponse.parse(await httpRes.json());

      // 3. Connect WebSocket, receive AI disclosure greeting, stream guest audio in real-time 80ms frames
      const ws = new WebSocket(session.websocketUrl, { headers: { Origin: env.WEB_ORIGIN } });
      const events: ServerVoiceMessage[] = [];
      let currentTurnAudio: Buffer[] = [];
      let currentAudioKind: 'greeting' | 'reply' | null = null;
      const greetingAudio: Buffer[] = [];
      const replyAudio: Buffer[] = [];
      let replySampleRate = 48000;

      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const buf = Buffer.from(data as Buffer);
          if (currentAudioKind === 'greeting') greetingAudio.push(buf);
          else if (currentAudioKind === 'reply') replyAudio.push(buf);
          currentTurnAudio.push(buf);
          return;
        }
        const msg = JSON.parse(data.toString()) as ServerVoiceMessage;
        events.push(msg);
        if (msg.type === 'tts_start') {
          currentTurnAudio = [];
          replySampleRate = msg.sampleRate;
          currentAudioKind = msg.turnId.startsWith('greeting:') ? 'greeting' : 'reply';
        } else if (msg.type === 'tts_end') {
          currentAudioKind = null;
        }
      });

      const waitFor = (pred: () => boolean, timeoutMs = 20_000) =>
        new Promise<void>((resolve, reject) => {
          const start = Date.now();
          const iv = setInterval(() => {
            if (pred()) {
              clearInterval(iv);
              resolve();
            } else if (Date.now() - start > timeoutMs) {
              clearInterval(iv);
              reject(new Error(`Timeout in ${sc.label}; events=${events.map((e) => e.type).join(',')}`));
            }
          }, 25);
        });

      // Wait for greeting AI disclosure to finish speaking
      await waitFor(() => events.some((e) => e.type === 'tts_end'));

      // Stream guest 24kHz PCM in real-time 80ms frames (3840 bytes) so Gradium live STT keeps pace
      const frameBytes = 1920 * 2;
      for (let off = 0; off < guestPcm24.length; off += frameBytes) {
        ws.send(guestPcm24.subarray(off, Math.min(off + frameBytes, guestPcm24.length)), {
          binary: true,
        });
        await sleep(75);
      }
      const endOfSpeechWall = performance.now();
      ws.send(JSON.stringify({ type: 'end_of_speech' }));

      // Wait for Concierge reply TTS + metrics
      let firstReplyAudioWall: number | null = null;
      const onFirstReplyAudio = (_data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary && currentAudioKind === 'reply' && firstReplyAudioWall === null) {
          firstReplyAudioWall = performance.now();
        }
      };
      ws.on('message', onFirstReplyAudio);

      await waitFor(() => events.some((e) => e.type === 'metrics'));
      ws.off('message', onFirstReplyAudio);

      const wallFirstAudibleMs =
        firstReplyAudioWall !== null ? Math.round(firstReplyAudioWall - endOfSpeechWall) : null;

      // Hang up cleanly
      ws.send(JSON.stringify({ type: 'hangup' }));
      await waitFor(() => events.some((e) => e.type === 'ended'));

      const greetingWavPath = join(outDir, `greeting-${sc.label.toLowerCase()}.wav`);
      const replyWavPath = join(outDir, `reply-${sc.label.toLowerCase()}.wav`);
      writeFileSync(greetingWavPath, encodeWav(Buffer.concat(greetingAudio), replySampleRate, 1));
      writeFileSync(replyWavPath, encodeWav(Buffer.concat(replyAudio), replySampleRate, 1));

      const guestTranscript = events.find(
        (e) => e.type === 'transcript' && e.speaker === 'guest' && e.final,
      );
      const conciergeTranscript = events.find(
        (e) =>
          e.type === 'transcript' &&
          e.speaker === 'concierge' &&
          e.final &&
          !e.turnId.startsWith('greeting:'),
      );
      const metrics = events.find((e) => e.type === 'metrics');

      const record = {
        scenario: sc.label,
        lang: sc.lang,
        inputSentence: sc.guestSentence,
        guestTranscript: guestTranscript?.type === 'transcript' ? guestTranscript.text : null,
        conciergeReply: conciergeTranscript?.type === 'transcript' ? conciergeTranscript.text : null,
        caseReference: conciergeTranscript?.type === 'transcript' ? conciergeTranscript.caseReference : null,
        safetyEmergency:
          conciergeTranscript?.type === 'transcript' ? Boolean(conciergeTranscript.safetyEmergency) : false,
        sttMs: metrics?.type === 'metrics' ? metrics.sttMs : null,
        pipelineMs: metrics?.type === 'metrics' ? metrics.pipelineMs : null,
        ttsFirstAudioMs: metrics?.type === 'metrics' ? metrics.ttsFirstAudioMs : null,
        ttsTotalMs: metrics?.type === 'metrics' ? metrics.ttsTotalMs : null,
        reportedFirstAudibleMs: metrics?.type === 'metrics' ? metrics.firstAudibleMs : null,
        wallFirstAudibleMs,
        replyWavBytes: Buffer.concat(replyAudio).length,
        files: { guestWavPath, greetingWavPath, replyWavPath },
      };

      writeFileSync(
        join(outDir, `transcript-${sc.label.toLowerCase()}.json`),
        JSON.stringify(record, null, 2),
      );
      summaryRows.push(record);
    }

    console.log(`\nE2E artifacts saved to: ${outDir}\n`);
    console.log(JSON.stringify(summaryRows, null, 2));
  } finally {
    await wsHandle.close();
    await worker.stop();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await db.close();
  }
}

main().catch((err) => {
  console.error('E2E voice runner failed:', err);
  process.exit(1);
});
