/**
 * Response / query shapes for guest routes not yet in packages/contracts/src/api.ts (`guestCases`
 * list wrapper and the query schema for `guestUpdates`). Built strictly from contract schemas.
 */
import { GuestCaseResponse } from '@arbio/contracts';
import { z } from 'zod';

export const GuestCasesResponse = z.strictObject({ cases: z.array(GuestCaseResponse) });
export type GuestCasesResponse = z.infer<typeof GuestCasesResponse>;

export const GuestUpdatesQuery = z.object({
  /** Opaque event seq already seen by the guest (AC13, AC17). */
  afterSeq: z.coerce.number().int().nonnegative().default(0),
});
