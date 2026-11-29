/**
 * Voice-to-Concierge pipeline bridge (WP-B9, AC14).
 *
 * Every finalized guest voice utterance goes through the EXACT SAME domain pipeline as a chat
 * message (safety override -> classifyIncomingMessageAgainstOpenCases -> re-triage -> engine ->
 * Concierge reply), persisted in `public.messages` with `channel = 'voice'` on the SAME
 * conversation and case so chat and call share full context.
 *
 * Uses only public functions from `apps/api/src/{agents,guest,triage,engine}` without modifying them.
 */
import { createHash, randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import {
  detectGuestLanguage,
  detectSafetyOrVulnerabilityOverride,
  resolveAiDisclosureLine,
} from '../agents/service-standards.js';
import type { DatabaseSql } from '../db.js';
import { CONCIERGE_OUTBOX_DESTINATION } from '../guest/submit-intake-tool.js';
import type { Logger } from '../logger.js';
import { loadOrgKnowledge } from '../triage/context-loader.js';
import {
  classifyIncomingMessageAgainstOpenCases,
  type OpenCaseSummary,
} from '../triage/incoming-intent.js';
import { DEFAULT_VOICE_MAX_TRANSCRIPT_CHARS } from './types.js';

export interface VoiceCallContext {
  callSessionId: string;
  conversationId: string;
  organizationId: string;
  userId: string;
  language: string;
  organizationName: string;
  openingDisclosureText: string;
  openingMessageId: string | null;
  openingMessageSeq: number;
  isUnderHumanTakeover: boolean;
}

export interface VoiceUtteranceResult {
  guestMessageId: string;
  guestMessageSeq: number;
  caseId: string | null;
  caseReference: string | null;
  conciergeMessageId: string | null;
  conciergeMessageSeq: number | null;
  /** Exact Concierge chat reply body (null if dropped for human takeover or reply timed out). */
  replyText: string | null;
  language: string;
  safetyEmergency: boolean;
  takeover: boolean;
  pipelineMs: number;
}

export interface VoicePipelineDeps {
  sql: DatabaseSql;
  logger: Logger;
  /** Triggers the resolution engine directly for a new or re-triaged case (same hook as guest routes). */
  onCaseQueued?: (organizationId: string, caseId: string) => void | Promise<unknown>;
  /** Wakes the outbox worker immediately for status inquiries / follow-up messages. */
  onOutboxQueued?: () => void | Promise<unknown>;
  /** How long to wait for the Concierge reply message to appear in Postgres (default 15_000 ms). */
  replyTimeoutMs?: number;
  /** Poll interval while waiting for the Concierge message (default 40 ms). */
  replyPollIntervalMs?: number;
  /** Maximum guest transcript characters accepted into the case pipeline (default 4000). */
  maxTranscriptChars?: number;
}

export interface VoicePipeline {
  /**
   * Initializes call context, checks takeover, resolves localized EU AI Act Art. 50 disclosure,
   * and persists the spoken call-start greeting (`channel='voice'`) once at the start of the call.
   */
  prepareCallStart(params: {
    callSessionId: string;
    conversationId: string;
    organizationId: string;
    userId: string;
    languageHint?: string;
  }): Promise<VoiceCallContext>;

  /**
   * Persists a guest voice utterance (`channel='voice'`), triggers the same triage/engine pipeline
   * as chat, awaits the Concierge reply, tags the spoken Concierge reply `channel='voice'`, and
   * returns the reply + latency telemetry.
   */
  handleUtterance(params: {
    callSessionId: string;
    conversationId: string;
    organizationId: string;
    userId: string;
    transcript: string;
    clientMessageId?: string;
    lastDeliveredSeq: number;
    signal?: AbortSignal;
  }): Promise<VoiceUtteranceResult>;

  /** Checks whether the conversation is currently under live human auditor takeover. */
  isConversationUnderTakeover(params: {
    conversationId: string;
    organizationId: string;
  }): Promise<boolean>;

  /** Updates `public.call_sessions` lifecycle status/end_reason scoped by organization. */
  updateCallSessionStatus(params: {
    callSessionId: string;
    organizationId: string;
    status: 'connecting' | 'active' | 'muted' | 'ended' | 'failed';
    endReason?: 'hangup' | 'error' | 'takeover' | 'timeout' | null;
  }): Promise<void>;
}

async function inTx<T>(
  sql: DatabaseSql,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const result = await sql.begin(async (tx) => {
        await tx`set local lock_timeout = '3s'`;
        await tx`set local statement_timeout = '15s'`;
        return fn(tx);
      });
      return result as T;
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if ((code === '40P01' || code === '40001') && attempt < 3) {
        await sleep(30 * attempt);
        continue;
      }
      throw err;
    }
  }
  throw new Error('Transaction failed after retries');
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const TAKEOVER_NOTICES: Readonly<Record<string, string>> = {
  en: 'A human colleague from our team has taken over this conversation in chat. Automated voice has been paused so you can continue directly with them.',
  de: 'Eine Kollegin oder ein Kollege aus unserem Team hat dieses Gespräch im Chat übernommen. Die automatische Sprachassistenz wurde pausiert, damit Sie direkt im Chat weiterschreiben können.',
  es: 'Una persona de nuestro equipo ha tomado el control de esta conversación por chat. Hemos pausado la voz automática para que continúes directamente con ella.',
  it: 'Un collega del nostro team ha preso in carico questa conversazione in chat. La voce automatica è stata messa in pausa per continuare direttamente con lui.',
  fr: "Un membre de notre équipe a repris cette conversation par chat. La voix automatique a été mise en pause afin que vous puissiez continuer directement avec lui.",
};

export function localizedTakeoverNotice(lang: string): string {
  const base = lang.toLowerCase().slice(0, 2);
  return TAKEOVER_NOTICES[base] ?? TAKEOVER_NOTICES['en']!;
}

const GREETING_FOLLOWUP: Readonly<Record<string, string>> = {
  en: 'How can I help you today?',
  de: 'Wie kann ich Ihnen heute helfen?',
  es: '¿En qué puedo ayudarte hoy?',
  it: 'Come posso aiutarla oggi?',
  fr: "Comment puis-je vous aider aujourd'hui ?",
};

export function createVoicePipeline(deps: VoicePipelineDeps): VoicePipeline {
  const { sql, logger } = deps;
  const replyTimeoutMs = deps.replyTimeoutMs ?? 15_000;
  const replyPollIntervalMs = deps.replyPollIntervalMs ?? 40;
  const maxTranscriptChars = Math.max(1, deps.maxTranscriptChars ?? DEFAULT_VOICE_MAX_TRANSCRIPT_CHARS);

  async function isConversationUnderTakeover(params: {
    conversationId: string;
    organizationId: string;
  }): Promise<boolean> {
    const rows = await sql<{ mode: string }[]>`
      select mode
      from public.conversation_controls
      where conversation_id = ${params.conversationId}::uuid
        and organization_id = ${params.organizationId}::uuid
      limit 1
    `;
    return rows[0]?.mode === 'human';
  }

  async function updateCallSessionStatus(params: {
    callSessionId: string;
    organizationId: string;
    status: 'connecting' | 'active' | 'muted' | 'ended' | 'failed';
    endReason?: 'hangup' | 'error' | 'takeover' | 'timeout' | null;
  }): Promise<void> {
    const isTerminal = params.status === 'ended' || params.status === 'failed';
    if (isTerminal) {
      await sql`
        update public.call_sessions
        set status = ${params.status},
            ended_at = coalesce(ended_at, now()),
            end_reason = coalesce(end_reason, ${params.endReason ?? null})
        where id = ${params.callSessionId}::uuid
          and organization_id = ${params.organizationId}::uuid
      `;
    } else {
      await sql`
        update public.call_sessions
        set status = ${params.status}
        where id = ${params.callSessionId}::uuid
          and organization_id = ${params.organizationId}::uuid
          and ended_at is null
      `;
    }
  }

  async function prepareCallStart(params: {
    callSessionId: string;
    conversationId: string;
    organizationId: string;
    userId: string;
    languageHint?: string;
  }): Promise<VoiceCallContext> {
    const metaRows = await sql<
      {
        conv_lang: string;
        org_name: string;
        control_mode: string | null;
        latest_case_id: string | null;
        last_seq: string;
      }[]
    >`
      select
        coalesce(v.language, 'en') as conv_lang,
        o.name as org_name,
        cc.mode as control_mode,
        (select c.id from public.cases c
         where c.conversation_id = v.id
           and c.organization_id = v.organization_id
           and c.operational_status <> 'resolved'
         order by c.updated_at desc, c.created_at desc
         limit 1) as latest_case_id,
        coalesce(v.last_message_seq, 0)::text as last_seq
      from public.conversations v
      join public.organizations o on o.id = v.organization_id
      left join public.conversation_controls cc
        on cc.conversation_id = v.id and cc.organization_id = v.organization_id
      where v.id = ${params.conversationId}::uuid
        and v.organization_id = ${params.organizationId}::uuid
        and v.customer_user_id = ${params.userId}::uuid
      limit 1
    `;
    const meta = metaRows[0];
    if (!meta) {
      throw new Error('Conversation not found or not owned by guest');
    }

    const lang = (params.languageHint ?? meta.conv_lang ?? 'en').trim().toLowerCase().slice(0, 2) || 'en';
    const isUnderHumanTakeover = meta.control_mode === 'human';

    let standards = null;
    try {
      const knowledge = await loadOrgKnowledge(sql, params.organizationId);
      standards = knowledge.serviceStandards;
    } catch {
      standards = null;
    }

    const disclosure = resolveAiDisclosureLine({
      standards,
      language: lang,
      organizationName: meta.org_name,
    });
    const promptLine = GREETING_FOLLOWUP[lang] ?? GREETING_FOLLOWUP['en']!;
    const openingDisclosureText = isUnderHumanTakeover
      ? localizedTakeoverNotice(lang)
      : `${disclosure} ${promptLine}`;

    // Persist the spoken opening disclosure as a Concierge voice message on the shared conversation
    // so both guest & auditor transcripts reflect everything spoken on the call (AC14).
    let openingMessageId: string | null = null;
    let openingMessageSeq = Number(meta.last_seq ?? 0);
    if (!isUnderHumanTakeover) {
      const inserted = await sql<{ id: string; seq: string }[]>`
        insert into public.messages (
          organization_id, conversation_id, case_id, author_type, agent_id,
          channel, visibility, body, delivery_status, origin, seq
        )
        values (
          ${params.organizationId}::uuid,
          ${params.conversationId}::uuid,
          ${meta.latest_case_id ?? null}::uuid,
          'agent',
          'concierge',
          'voice',
          'public',
          ${openingDisclosureText},
          'sent',
          'template',
          0
        )
        returning id, seq::text
      `;
      const row = inserted[0];
      if (row) {
        openingMessageId = row.id;
        openingMessageSeq = Number(row.seq);
      }
    }

    return {
      callSessionId: params.callSessionId,
      conversationId: params.conversationId,
      organizationId: params.organizationId,
      userId: params.userId,
      language: lang,
      organizationName: meta.org_name,
      openingDisclosureText,
      openingMessageId,
      openingMessageSeq,
      isUnderHumanTakeover,
    };
  }

  async function handleUtterance(params: {
    callSessionId: string;
    conversationId: string;
    organizationId: string;
    userId: string;
    transcript: string;
    clientMessageId?: string;
    lastDeliveredSeq: number;
    signal?: AbortSignal;
  }): Promise<VoiceUtteranceResult> {
    const startedAt = performance.now();
    const rawTrimmed = params.transcript.trim();
    const cleanText =
      rawTrimmed.length > maxTranscriptChars
        ? rawTrimmed.slice(0, maxTranscriptChars).trim()
        : rawTrimmed;
    const clientMessageId =
      params.clientMessageId ?? `voice:${params.callSessionId}:${randomUUID().slice(0, 12)}`;

    // Step 1: Same transactional ingestion as `POST /api/guest/conversations/:conversationId/messages`
    // (safety-first -> re-evaluation against open cases -> signal/case/triage_job -> messages[channel='voice'] -> outbox).
    // Note: avoid locking conversations BEFORE cases so we never invert lock order with the background
    // playbook worker (which locks cases before messages_assign_seq locks conversations).
    const ingested = await inTx(sql, async (tx) => {
      const convRows = await tx<{ id: string; reservation_id: string; language: string }[]>`
        select id, reservation_id, language
        from public.conversations
        where id = ${params.conversationId}::uuid
          and organization_id = ${params.organizationId}::uuid
          and customer_user_id = ${params.userId}::uuid
      `;
      const convRow = convRows[0];
      if (!convRow) {
        throw new Error('Conversation not found or not owned by guest');
      }

      const openCaseRows = await tx<
        {
          id: string;
          reference: string;
          version: number;
          control_mode: 'agents' | 'human';
          category: OpenCaseSummary['category'];
          subcategory: string | null;
          case_type: string | null;
          triage_mode: OpenCaseSummary['triageMode'];
          initial_text: string | null;
        }[]
      >`
        select
          c.id, c.reference, c.version, c.control_mode, c.category, c.subcategory, c.case_type, c.triage_mode,
          coalesce(
            (select gi.summary ->> 'freeText' from public.guest_intakes gi
             where gi.id = c.intake_id and gi.organization_id = c.organization_id limit 1),
            (select m.body from public.messages m
             where m.case_id = c.id and m.organization_id = c.organization_id and m.author_type = 'guest'
             order by m.seq asc limit 1)
          ) as initial_text
        from public.cases c
        where c.conversation_id = ${params.conversationId}::uuid
          and c.organization_id = ${params.organizationId}::uuid
          and c.operational_status <> 'resolved'
        order by c.updated_at desc, c.created_at desc
      `;

      const openCaseControlById = new Map(openCaseRows.map((r) => [r.id, r.control_mode]));
      const openCases: OpenCaseSummary[] = openCaseRows.map((r) => ({
        id: r.id,
        reference: r.reference,
        version: Number(r.version),
        category: r.category,
        subcategory: r.subcategory,
        caseType: r.case_type,
        triageMode: r.triage_mode,
        initialText: r.initial_text,
      }));

      const route = classifyIncomingMessageAgainstOpenCases({
        text: cleanText,
        openCases,
        isConversationStartEndpoint: false,
      });

      const detectedLang = detectGuestLanguage(cleanText, convRow.language || 'en')
        .toLowerCase()
        .slice(0, 2);
      const validLang = /^[a-z]{2}$/.test(detectedLang) ? detectedLang : 'en';

      const safetyCheck = detectSafetyOrVulnerabilityOverride({ text: cleanText });
      const isSafetyEmergency =
        route.action === 'new_safety_case' || safetyCheck.isImmediateDanger;

      let targetCaseId: string | null = null;
      let targetCaseVersion: number | null = null;
      let targetCaseRef: string | null = null;
      let triggerCaseId: string | null = null;
      let openedNewCase = false;

      if (route.action === 'new_safety_case' || route.action === 'new_case') {
        const isSafety = route.action === 'new_safety_case';
        const dedupeKey = `guest-voice:${createHash('sha256')
          .update(`${params.userId}:${params.conversationId}:${clientMessageId}`)
          .digest('hex')
          .slice(0, 40)}`;
        const sigRows = await tx<{ id: string; received_at: Date }[]>`
          insert into public.signals (
            organization_id, source, channel, dedupe_key, text, language, payload,
            reservation_id, conversation_id, status
          )
          values (
            ${params.organizationId}::uuid, 'guest_message', 'guest_app', ${dedupeKey},
            ${cleanText}, ${validLang},
            ${tx.json({ channel: 'voice', callSessionId: params.callSessionId, isSafety })},
            ${convRow.reservation_id}::uuid, ${params.conversationId}::uuid, 'received'
          )
          returning id, received_at
        `;
        const sig = sigRows[0];

        const insertedCases = await tx<{ id: string; reference: string; version: number }[]>`
          insert into public.cases (
            organization_id, conversation_id, reservation_id, category, subcategory,
            priority, origin, opened_by_signal_id, sla_started_at,
            first_reply_deadline_at, handling_deadline_at
          )
          values (
            ${params.organizationId}::uuid, ${params.conversationId}::uuid, ${convRow.reservation_id}::uuid,
            ${route.inferredCategory}, ${route.inferredSubcategory},
            ${isSafety ? 'urgent' : 'medium'}, 'guest', ${sig?.id ?? null}::uuid,
            ${sig?.received_at ?? new Date()},
            ${sig?.received_at ?? new Date()}::timestamptz + interval '60 seconds',
            ${sig?.received_at ?? new Date()}::timestamptz + interval '300 seconds'
          )
          returning id, reference, version
        `;
        const newCase = insertedCases[0];
        if (!newCase) throw new Error('Failed to insert voice case');

        targetCaseId = newCase.id;
        targetCaseVersion = Number(newCase.version);
        targetCaseRef = newCase.reference;
        triggerCaseId = newCase.id;
        openedNewCase = true;

        await tx`
          insert into public.triage_jobs (organization_id, case_id, trigger, sequence, signal_id)
          values (${params.organizationId}::uuid, ${newCase.id}::uuid, 'first_message', 1, ${sig?.id ?? null}::uuid)
        `;
        if (sig) {
          await tx`
            update public.signals
            set case_id = ${newCase.id}::uuid, status = 'case_opened'
            where id = ${sig.id}::uuid and organization_id = ${params.organizationId}::uuid
          `;
        }
        for (const relId of route.relatedCaseIds) {
          await tx`
            insert into public.case_links (organization_id, case_id, related_case_id, relation)
            values (${params.organizationId}::uuid, ${newCase.id}::uuid, ${relId}::uuid, 'same_reservation')
            on conflict do nothing
          `;
        }
      } else {
        targetCaseId = route.targetCase.id;
        targetCaseVersion = route.targetCase.version;
        targetCaseRef = route.targetCase.reference;

        await tx`
          update public.cases
          set updated_at = now()
          where id = ${targetCaseId}::uuid
            and organization_id = ${params.organizationId}::uuid
        `;

        if (route.action === 'followup_same_case' && route.queueRetriage) {
          const seqRows = await tx<{ next_seq: number }[]>`
            select coalesce(max(sequence), 0)::int + 1 as next_seq
            from public.triage_jobs
            where case_id = ${targetCaseId}::uuid and organization_id = ${params.organizationId}::uuid
          `;
          const nextSeq = Number(seqRows[0]?.next_seq ?? 2);
          await tx`
            insert into public.triage_jobs (organization_id, case_id, trigger, sequence)
            values (${params.organizationId}::uuid, ${targetCaseId}::uuid, 'followup_message', ${nextSeq})
          `;
          triggerCaseId = targetCaseId;
        }
      }

      // Persist guest voice utterance with `channel = 'voice'` in the shared conversation
      const insertedMsg = await tx<{ id: string; seq: string }[]>`
        insert into public.messages (
          organization_id, conversation_id, case_id, author_type, author_user_id,
          channel, visibility, body, client_message_id, delivery_status, seq
        )
        values (
          ${params.organizationId}::uuid, ${params.conversationId}::uuid, ${targetCaseId}::uuid,
          'guest', ${params.userId}::uuid, 'voice', 'public', ${cleanText},
          ${clientMessageId}, 'sent', 0
        )
        returning id, seq::text
      `;
      const guestMsg = insertedMsg[0];
      if (!guestMsg) throw new Error('Failed to insert guest voice message');

      // Update conversation language when clearly detected
      await tx`
        update public.conversations
        set language = ${validLang}, updated_at = now()
        where id = ${params.conversationId}::uuid
          and organization_id = ${params.organizationId}::uuid
      `;

      // Check conversation + case control mode (AC16), ALWAYS allowing safety emergencies (F-03)
      const controlRows = await tx<{ mode: string; control_version: number }[]>`
        select mode, control_version
        from public.conversation_controls
        where conversation_id = ${params.conversationId}::uuid
          and organization_id = ${params.organizationId}::uuid
        limit 1
      `;
      const ctl = controlRows[0];
      const targetControlMode = targetCaseId
        ? (openCaseControlById.get(targetCaseId) ?? 'agents')
        : 'agents';
      const blockedByTakeover =
        !isSafetyEmergency && (ctl?.mode === 'human' || targetControlMode === 'human');

      let outboxQueued = false;
      if (!blockedByTakeover) {
        const payload = tx.json({
          kind: 'guest_message',
          conversationId: params.conversationId,
          caseId: targetCaseId,
          messageId: guestMsg.id,
        });
        await tx`
          insert into public.outbox_messages (
            organization_id, case_id, destination, dedupe_key, payload, control_version
          )
          values (
            ${params.organizationId}::uuid, ${targetCaseId}::uuid, ${CONCIERGE_OUTBOX_DESTINATION},
            ${`concierge-turn:${guestMsg.id}`}, ${payload}, ${ctl ? Number(ctl.control_version) : 0}
          )
          on conflict (organization_id, dedupe_key) do nothing
        `;
        outboxQueued = true;
      }

      const actor = tx.json({ type: 'user', userId: params.userId, role: 'guest' });
      if (openedNewCase && targetCaseId && targetCaseRef) {
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status, public_summary, payload, case_version
          )
          values (
            ${params.organizationId}::uuid, ${params.conversationId}::uuid, ${targetCaseId}::uuid, ${actor},
            'case.created', ${`case:${targetCaseId}`}, 'ok',
            ${tx.json({ key: 'guest.updates.case_created', params: { reference: targetCaseRef } })},
            ${tx.json({ category: route.action === 'new_safety_case' || route.action === 'new_case' ? route.inferredCategory : 'other', origin: 'guest' })},
            ${targetCaseVersion}
          )
        `;
      }
      await tx`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, status, payload, case_version
        )
        values (
          ${params.organizationId}::uuid, ${params.conversationId}::uuid, ${targetCaseId}::uuid, ${actor},
          'message.sent', ${targetCaseId ? `case:${targetCaseId}` : `conversation:${params.conversationId}`}, 'ok',
          ${tx.json({ messageId: guestMsg.id, channel: 'voice', visibility: 'public' })},
          ${targetCaseVersion}
        )
      `;

      return {
        guestMessageId: guestMsg.id,
        guestMessageSeq: Number(guestMsg.seq),
        targetCaseId,
        targetCaseRef,
        triggerCaseId,
        outboxQueued,
        blockedByTakeover,
        isSafetyEmergency,
        validLang,
      };
    });

    if (ingested.blockedByTakeover) {
      return {
        guestMessageId: ingested.guestMessageId,
        guestMessageSeq: ingested.guestMessageSeq,
        caseId: ingested.targetCaseId,
        caseReference: ingested.targetCaseRef,
        conciergeMessageId: null,
        conciergeMessageSeq: null,
        replyText: null,
        language: ingested.validLang,
        safetyEmergency: false,
        takeover: true,
        pipelineMs: Math.round(performance.now() - startedAt),
      };
    }

    // Step 2: Wake the exact same Resolution Engine / Outbox Worker used by chat
    if (ingested.triggerCaseId && deps.onCaseQueued) {
      void Promise.resolve(deps.onCaseQueued(params.organizationId, ingested.triggerCaseId)).catch(
        (err) => {
          logger.warn('voice.case_trigger_error', {
            caseId: ingested.triggerCaseId,
            error: err instanceof Error ? err.message : String(err),
          });
        },
      );
    } else if (ingested.outboxQueued && deps.onOutboxQueued) {
      void Promise.resolve(deps.onOutboxQueued()).catch((err) => {
        logger.warn('voice.outbox_trigger_error', {
          conversationId: params.conversationId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    // Step 3: Await the persisted Concierge reply (`seq > max(lastDeliveredSeq, guestMessageSeq)`)
    const afterSeq = Math.max(params.lastDeliveredSeq, ingested.guestMessageSeq);
    const deadline = performance.now() + replyTimeoutMs;

    while (performance.now() < deadline) {
      if (params.signal?.aborted) {
        return {
          guestMessageId: ingested.guestMessageId,
          guestMessageSeq: ingested.guestMessageSeq,
          caseId: ingested.targetCaseId,
          caseReference: ingested.targetCaseRef,
          conciergeMessageId: null,
          conciergeMessageSeq: null,
          replyText: null,
          language: ingested.validLang,
          safetyEmergency: ingested.isSafetyEmergency,
          takeover: false,
          pipelineMs: Math.round(performance.now() - startedAt),
        };
      }

      const replyRows = await sql<
        { id: string; body: string; seq: string; channel: string; case_id: string | null }[]
      >`
        select id, body, seq::text, channel, case_id
        from public.messages
        where conversation_id = ${params.conversationId}::uuid
          and organization_id = ${params.organizationId}::uuid
          and author_type = 'agent'
          and agent_id = 'concierge'
          and visibility = 'public'
          and seq > ${afterSeq}
        order by seq asc
        limit 1
      `;
      const reply = replyRows[0];
      if (reply) {
        // Tag the spoken Concierge reply with `channel = 'voice'` so the shared transcript
        // accurately records every spoken turn (AC14) without modifying engine/tool-handlers.ts.
        if (reply.channel !== 'voice') {
          await sql`
            update public.messages
            set channel = 'voice'
            where id = ${reply.id}::uuid
              and organization_id = ${params.organizationId}::uuid
          `;
        }

        return {
          guestMessageId: ingested.guestMessageId,
          guestMessageSeq: ingested.guestMessageSeq,
          caseId: reply.case_id ?? ingested.targetCaseId,
          caseReference: ingested.targetCaseRef,
          conciergeMessageId: reply.id,
          conciergeMessageSeq: Number(reply.seq),
          replyText: reply.body,
          language: ingested.validLang,
          safetyEmergency: ingested.isSafetyEmergency,
          takeover: false,
          pipelineMs: Math.round(performance.now() - startedAt),
        };
      }

      // If non-safety and auditor took over while waiting, stop waiting and surface takeover
      if (!ingested.isSafetyEmergency) {
        const tookOver = await isConversationUnderTakeover({
          conversationId: params.conversationId,
          organizationId: params.organizationId,
        });
        if (tookOver) {
          return {
            guestMessageId: ingested.guestMessageId,
            guestMessageSeq: ingested.guestMessageSeq,
            caseId: ingested.targetCaseId,
            caseReference: ingested.targetCaseRef,
            conciergeMessageId: null,
            conciergeMessageSeq: null,
            replyText: null,
            language: ingested.validLang,
            safetyEmergency: false,
            takeover: true,
            pipelineMs: Math.round(performance.now() - startedAt),
          };
        }
      }

      await sleep(replyPollIntervalMs);
    }

    return {
      guestMessageId: ingested.guestMessageId,
      guestMessageSeq: ingested.guestMessageSeq,
      caseId: ingested.targetCaseId,
      caseReference: ingested.targetCaseRef,
      conciergeMessageId: null,
      conciergeMessageSeq: null,
      replyText: null,
      language: ingested.validLang,
      safetyEmergency: ingested.isSafetyEmergency,
      takeover: false,
      pipelineMs: Math.round(performance.now() - startedAt),
    };
  }

  return {
    prepareCallStart,
    handleUtterance,
    isConversationUnderTakeover,
    updateCallSessionStatus,
  };
}
