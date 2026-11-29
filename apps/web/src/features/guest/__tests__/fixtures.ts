/**
 * Test-only builders. Every object goes through the @arbio/contracts zod schema so tests can't
 * drift from the API contract. Never imported by app code.
 */
import {
  GuestCatalog,
  GuestReservationsResponse,
  PublicCase,
  type PublicCase as PublicCaseType,
} from '@arbio/contracts';
import { vi } from 'vitest';
import type { ApiClient } from '../../../lib/api-client';

export const IDS = {
  reservation: '5b0d1d55-6f0c-4b47-8f3e-2b6f2f0c1a01',
  case: '7c1e2a44-0d3b-4a51-9c7e-3f8a1b2c3d02',
  conversation: '8d2f3b55-1e4c-4b62-8d8f-4a9b2c3d4e03',
  intake: '9e304c66-2f5d-4c73-9e90-5bac3d4e5f04',
  message1: 'a0415d77-3061-4d84-8fa1-6cbd4e5f6a05',
  message2: 'b1526e88-4172-4e95-90b2-7dce5f6a7b06',
  message3: 'c2637f99-5283-4fa6-81c3-8edf6a7b8c07',
} as const;

export function buildCatalog() {
  return GuestCatalog.parse({
    version: 1,
    categories: [
      {
        id: 'apartment_equipment',
        labelKey: 'intake.category.apartment_equipment',
        subcategories: [
          {
            id: 'hot_water',
            labelKey: 'intake.subcategory.apartment_equipment.hot_water',
            caseType: 'building_outage',
            questions: [
              { id: 'radiators_also_cold', labelKey: 'intake.question.radiators_also_cold', type: 'boolean', options: [] },
              {
                id: 'since_when',
                labelKey: 'intake.question.since_when',
                type: 'single',
                options: [
                  { id: 'this_morning', labelKey: 'intake.option.since_when.this_morning' },
                  { id: 'more_than_24h', labelKey: 'intake.option.since_when.more_than_24h' },
                ],
              },
              { id: 'vulnerable_or_child', labelKey: 'intake.question.vulnerable_or_child', type: 'boolean', options: [] },
            ],
          },
          {
            id: 'appliance',
            labelKey: 'intake.subcategory.apartment_equipment.appliance',
            caseType: null,
            questions: [
              {
                id: 'since_when',
                labelKey: 'intake.question.since_when',
                type: 'single',
                options: [
                  { id: 'since_arrival', labelKey: 'intake.option.since_when.since_arrival' },
                  { id: 'today', labelKey: 'intake.option.since_when.today' },
                ],
              },
              { id: 'technician_access_allowed', labelKey: 'intake.question.technician_access_allowed', type: 'boolean', options: [] },
            ],
          },
        ],
      },
      {
        id: 'wifi',
        labelKey: 'intake.category.wifi',
        subcategories: [
          {
            id: 'slow',
            labelKey: 'intake.subcategory.wifi.slow',
            caseType: null,
            questions: [{ id: 'all_devices', labelKey: 'intake.question.all_devices', type: 'boolean', options: [] }],
          },
        ],
      },
      {
        id: 'other',
        labelKey: 'intake.category.other',
        subcategories: [
          {
            id: 'other',
            labelKey: 'intake.subcategory.other.other',
            caseType: null,
            questions: [{ id: 'prefer_to_explain', labelKey: 'intake.question.prefer_to_explain', type: 'text', options: [] }],
          },
        ],
      },
    ],
  });
}

export function buildReservation() {
  const parsed = GuestReservationsResponse.parse({
    reservations: [
      {
        reservationId: IDS.reservation,
        unitName: 'Lindenhof Balcony 21',
        city: 'Berlin',
        arrivalDate: '2026-11-25',
        departureDate: '2026-11-29',
        lifecycleState: 'in_house',
        openCaseIds: [],
      },
    ],
  });
  const reservation = parsed.reservations[0];
  if (!reservation) throw new Error('fixture');
  return reservation;
}

export function buildPublicCase(overrides: Partial<PublicCaseType> = {}): PublicCaseType {
  return PublicCase.parse({
    id: IDS.case,
    reference: 'AV-2611-0281',
    category: 'apartment_equipment',
    subcategory: 'hot_water',
    status: 'received',
    triage: { state: 'pending', handledBy: null, decidedAt: null },
    services: [],
    benefits: [],
    refunds: [],
    humanInControl: false,
    messages: [
      {
        id: IDS.message1,
        author: 'guest',
        channel: 'chat',
        body: 'No hot water since 08:15.',
        seq: 1,
        createdAt: '2026-11-28T09:03:00+01:00',
      },
      {
        id: IDS.message2,
        author: 'assistant',
        channel: 'chat',
        body: 'I have opened your case and I am checking the building heating.',
        seq: 2,
        createdAt: '2026-11-28T09:04:00+01:00',
      },
    ],
    simulatedLabels: [],
    version: 3,
    updatedAt: '2026-11-28T09:04:00+01:00',
    ...overrides,
  });
}

/** ApiClient whose every method rejects unless overridden (no silent fake data). */
export function buildApi(overrides: Partial<ApiClient> = {}): ApiClient {
  const unexpected = () => vi.fn().mockRejectedValue(new Error('unexpected API call'));
  return {
    requestOtp: unexpected(),
    verifyOtp: unexpected(),
    getMe: unexpected(),
    getGuestReservations: unexpected(),
    getGuestCatalog: unexpected(),
    saveIntakeDraft: unexpected(),
    submitIntake: unexpected(),
    getGuestCases: unexpected(),
    getGuestCase: unexpected(),
    sendGuestMessage: unexpected(),
    getGuestUpdates: unexpected(),
    requestGuestHuman: unexpected(),
    sendGuestResolutionFeedback: unexpected(),
    createVoiceSession: unexpected(),
    createReservationVoiceSession: unexpected(),
    createGuestMediaUpload: unexpected(),
    finalizeGuestMediaUpload: unexpected(),
    uploadGuestMedia: unexpected(),
    getGuestMediaReadUrl: unexpected(),
    listGuestCaseMedia: vi.fn().mockResolvedValue({ caseId: IDS.case, photos: [] }),
    getAuditMediaReadUrl: unexpected(),
    getAuditBoard: unexpected(),
    getAuditCase: unexpected(),
    getAuditEvents: unexpected(),
    markCaseSeen: unexpected(),
    submitReviewDecision: unexpected(),
    escalateCase: unexpected(),
    takeoverConversation: unexpected(),
    releaseConversation: unexpected(),
    sendAuditorMessage: unexpected(),
    recordServiceAcceptance: unexpected(),
    ...overrides,
  };
}
