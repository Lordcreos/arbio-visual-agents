/**
 * Response shapes for guest routes that `packages/contracts/src/api.ts` lists in API_ROUTES but
 * does not type yet (`guestCases`, `guestUpdates`). Built only from contract projection schemas,
 * so they expose nothing beyond PublicCase. Reported as a contracts-v2 gap; move them to
 * contracts and delete this file once they exist there.
 */
import { GuestCaseResponse, IsoDateTime, PublicCase, PublicMessage, Uuid } from '@arbio/contracts';
import { z } from 'zod';

export const GuestCasesResponse = z.strictObject({ cases: z.array(GuestCaseResponse) });
export type GuestCasesResponse = z.infer<typeof GuestCasesResponse>;

/** Guest-safe event notice: only the event's `publicSummary` (i18n key + params). */
export const PublicNotice = z.strictObject({
  id: Uuid,
  seq: z.number().int().nonnegative(),
  key: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
  createdAt: IsoDateTime,
});
export type PublicNotice = z.infer<typeof PublicNotice>;

export const GuestUpdatesQuery = z.object({
  /** Conversation message seq already seen (AC13). */
  afterSeq: z.coerce.number().int().nonnegative().default(0),
  /** Organization event seq already seen, for notices. */
  afterEventSeq: z.coerce.number().int().nonnegative().default(0),
});

export const GuestUpdatesResponse = z.strictObject({
  caseId: Uuid,
  status: PublicCase.shape.status,
  triage: PublicCase.shape.triage,
  humanInControl: z.boolean(),
  version: z.number().int().nonnegative(),
  updatedAt: IsoDateTime,
  messages: z.array(PublicMessage),
  notices: z.array(PublicNotice),
  nextAfterSeq: z.number().int().nonnegative(),
  nextAfterEventSeq: z.number().int().nonnegative(),
});
export type GuestUpdatesResponse = z.infer<typeof GuestUpdatesResponse>;
