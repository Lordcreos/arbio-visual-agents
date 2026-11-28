import { z } from 'zod';
import { AgentId } from './agents.js';
import { Channel, IsoDateTime, LanguageCode, Uuid } from './common.js';

export const Conversation = z.object({
  id: Uuid,
  organizationId: Uuid,
  customerUserId: Uuid,
  reservationId: Uuid,
  /** Channel the conversation started on; voice and chat share the same conversation (AC14). */
  startedOn: Channel,
  language: LanguageCode,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Conversation = z.infer<typeof Conversation>;

export const MESSAGE_AUTHORS = ['guest', 'agent', 'auditor', 'system'] as const;
export const MessageAuthorType = z.enum(MESSAGE_AUTHORS);

/** public = guest sees it; internal = auditor-only (notes, specialist results). */
export const MessageVisibility = z.enum(['public', 'internal']);

/** No `sent` before the delivery ack (PRD §10). */
export const DELIVERY_STATUSES = ['pending', 'sent', 'unknown', 'failed'] as const;
export const DeliveryStatus = z.enum(DELIVERY_STATUSES);

export const Message = z
  .object({
    id: Uuid,
    organizationId: Uuid,
    conversationId: Uuid,
    caseId: Uuid.nullable(),
    authorType: MessageAuthorType,
    /** Only for authorType=agent; only 'concierge' may author public agent messages. */
    agentId: AgentId.nullable(),
    authorUserId: Uuid.nullable(),
    channel: Channel,
    visibility: MessageVisibility,
    body: z.string().min(1).max(8000),
    /** Client idempotency key for guest/auditor messages. */
    clientMessageId: z.string().nullable(),
    deliveryStatus: DeliveryStatus,
    /** Monotonic per conversation; clients resume from the last seen seq (AC13). */
    seq: z.number().int().nonnegative(),
    createdAt: IsoDateTime,
    /**
     * v2: how the text was produced. A deterministic template reply (45 s first reply, 60 s failsafe)
     * is authored as agent `concierge` with origin `template` — the Concierge stays the only voice.
     */
    origin: z.enum(['model', 'template', 'human']).optional(),
    /** v2: signal this message came from / answers (external channel messages, follow-ups). */
    signalId: Uuid.nullable().optional(),
  })
  .refine((m) => !(m.authorType === 'agent' && m.visibility === 'public' && m.agentId !== 'concierge'), {
    message: 'only the Concierge speaks to the guest',
    path: ['agentId'],
  });
export type Message = z.infer<typeof Message>;

export const CALL_STATUSES = ['connecting', 'active', 'muted', 'ended', 'failed'] as const;
export const CallSession = z.object({
  id: Uuid,
  organizationId: Uuid,
  conversationId: Uuid,
  status: z.enum(CALL_STATUSES),
  provider: z.string().min(1),
  startedAt: IsoDateTime,
  endedAt: IsoDateTime.nullable(),
  endReason: z.enum(['hangup', 'error', 'takeover', 'timeout']).nullable(),
});
export type CallSession = z.infer<typeof CallSession>;

/** Confirmed transcript segment (final STT result), stored as a message with channel=voice. */
export const TranscriptSegment = z.object({
  callSessionId: Uuid,
  speaker: z.enum(['guest', 'concierge']),
  text: z.string().min(1),
  startedAtMs: z.number().int().nonnegative(),
  endedAtMs: z.number().int().nonnegative(),
});
