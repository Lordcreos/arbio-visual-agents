import { describe, expect, it } from 'vitest';
import {
  AGENT_IDS,
  AGENT_STATUSES,
  APPROVAL_STATUSES,
  COMMERCIAL_STATUSES,
  EVENT_TYPES,
  HANDLING_CLASSES,
  INTAKE_CATEGORIES,
  KANBAN_COLUMNS,
  OPERATIONAL_STATUSES,
  PRIORITIES,
  RESOLUTION_MODES,
  REVIEWABLE_ACTIONS,
  TASK_STATUSES,
  TRIAGE_DECIDERS,
  UI_LOCALES,
  computeCaseSla,
} from '@arbio/contracts';
import { DICTIONARIES, isTranslationKey } from '../../../i18n';
import {
  EXTRA_AGENT_IDS,
  buildAgentRoster,
  buildAgents,
  buildCard,
  buildEvidence,
  buildSeen,
  at,
} from '../test/fixtures';
import { extractPhotoEvidence } from '../components/case/PhotoEvidencePanel';
import {
  agentFillStyle,
  agentRoster,
  agentStripColumns,
  agentTextStyle,
  deriveAgentCode,
  inRosterOrder,
} from './agents';
import { AUDIT_EXTRAS_DICTIONARIES, type AuditExtraKey } from './audit-extras-i18n';
import {
  DENSITY_THRESHOLD,
  assignedAgents,
  defaultBoardView,
  groupByColumn,
  isOverdue,
  presenceByCase,
  slaDueAt,
  sortByDue,
} from './board-model';
import {
  formatCursorAction,
  formatPercentPoints,
  formatProviderRef,
  humanizeVerifierReason,
  keys,
  localizeCaseType,
  proposalAmount,
  truncateHash,
} from './labels';
import { EMPTY_TRACKS, changeInfo, isCardChanged, markTrackSeen, syncTrackHistory } from './seen-store';

describe('board model', () => {
  it('reads server slaDueAt and sorts ascending (null last, ref tie-break)', () => {
    const later = buildCard({ reference: 'ARB-2001' }, { slaDueAt: at(300) });
    const soonest = buildCard({ reference: 'ARB-2002' }, { slaDueAt: at(60) });
    const middle = buildCard({ reference: 'ARB-2003' }, { slaDueAt: at(180) });
    const none = buildCard({ reference: 'ARB-2000', operationalStatus: 'resolved' }, { slaDueAt: null });

    expect(slaDueAt(middle)?.toISOString()).toBe(at(180));
    expect(slaDueAt(none)).toBeNull();
    expect(sortByDue([none, later, middle, soonest]).map((c) => c.case.reference)).toEqual([
      'ARB-2002',
      'ARB-2003',
      'ARB-2001',
      'ARB-2000',
    ]);
  });

  it('groups cards into the six fixed stages from the persisted column', () => {
    const waiting = buildCard({ operationalStatus: 'waiting_provider' });
    const resolved = buildCard({ operationalStatus: 'resolved' });
    const groups = groupByColumn([waiting, resolved]);
    expect(Object.keys(groups)).toEqual([...KANBAN_COLUMNS]);
    expect(groups.waiting).toEqual([waiting]);
    expect(groups.resolved).toEqual([resolved]);
  });

  it('switches to Departures above the density threshold', () => {
    const few = [buildCard()];
    const many = Array.from({ length: DENSITY_THRESHOLD + 1 }, (_, i) =>
      buildCard({ reference: `ARB-${3000 + i}` }),
    );
    expect(defaultBoardView(few)).toBe('stages');
    expect(defaultBoardView(many)).toBe('departures');
  });

  it('marks overdue from server SLA state / slaDueAt, never for resolved cases', () => {
    const resolved = buildCard({ operationalStatus: 'resolved', priority: 'urgent' }, { slaDueAt: at(60) });
    const open = buildCard({ priority: 'urgent' }, { slaDueAt: at(60) });
    const missedSla = computeCaseSla({
      startedAt: at(0),
      triagedAt: null,
      firstReplyAt: null,
      handledAt: null,
      handlingClass: null,
      now: at(90),
    });
    const missed = buildCard({ operationalStatus: 'new' }, { triage: null, sla: missedSla, slaDueAt: at(60) });
    const later = Date.parse(at(3600));
    expect(isOverdue(resolved, later)).toBe(false);
    expect(isOverdue(open, later)).toBe(true);
    expect(isOverdue(missed, Date.parse(at(10)))).toBe(true);
  });

  it('docks presence only for agents actively on a case, in agent order', () => {
    const card = buildCard();
    const agents = buildAgents({
      verifier: { status: 'working', currentCaseId: card.case.id },
      operations: { status: 'waiting', currentCaseId: card.case.id },
      concierge: { status: 'idle', currentCaseId: card.case.id },
    });
    expect(presenceByCase(agents).get(card.case.id)).toEqual(['operations', 'verifier']);
  });

  it('reads the exact proposal amount from flat root params first, then nested Money-shaped params', () => {
    expect(
      proposalAmount({
        amountMinor: 6833,
        currency: 'EUR',
        caseId: '00000000-0000-4000-8000-000000000001',
      }),
    ).toEqual({
      amountMinor: 6833,
      currency: 'EUR',
    });
    expect(proposalAmount({ amount: { amountMinor: 2500, currency: 'EUR' } })).toEqual({
      amountMinor: 2500,
      currency: 'EUR',
    });
    expect(proposalAmount({ value: { amountMinor: 13665, currency: 'EUR' } })).toEqual({
      amountMinor: 13665,
      currency: 'EUR',
    });
    expect(proposalAmount({ amount: 25 })).toBeNull();
  });

  it('orders resolved newest first and prioritizes active-agent, recent, and pending-review cards in active lanes', () => {
    const oldResolved = buildCard(
      { reference: 'ARB-1001', operationalStatus: 'resolved', createdAt: at(0), updatedAt: at(100) },
      { slaDueAt: null },
    );
    const newResolved = buildCard(
      { reference: 'ARB-2558', operationalStatus: 'resolved', createdAt: at(0), updatedAt: at(500) },
      { slaDueAt: null },
    );

    const nowMs = Date.parse(at(3600));
    const staleBacklog = buildCard(
      { reference: 'ARB-1100', operationalStatus: 'waiting_provider', createdAt: at(0), updatedAt: at(100) },
      { slaDueAt: at(60) },
    );
    const pendingBacklog = buildCard(
      { reference: 'ARB-1200', operationalStatus: 'waiting_provider', createdAt: at(0), updatedAt: at(200) },
      { slaDueAt: at(120), pendingReviewIds: ['00000000-0000-4000-8000-000000000099'] },
    );
    const brandNew = buildCard(
      { reference: 'ARB-2559', operationalStatus: 'waiting_provider', createdAt: at(3590), updatedAt: at(3595) },
      { slaDueAt: at(5000) },
    );
    const agentActive = buildCard(
      { reference: 'ARB-2550', operationalStatus: 'waiting_provider', createdAt: at(0), updatedAt: at(150) },
      { slaDueAt: at(9000) },
    );

    const groups = groupByColumn(
      [oldResolved, newResolved, staleBacklog, pendingBacklog, brandNew, agentActive],
      {
        presence: new Map([[agentActive.case.id, ['operations']]]),
        now: nowMs,
      },
    );

    expect(groups.resolved.map((c) => c.case.reference)).toEqual(['ARB-2558', 'ARB-1001']);
    expect(groups.waiting.map((c) => c.case.reference)).toEqual([
      'ARB-2550',
      'ARB-2559',
      'ARB-1200',
      'ARB-1100',
    ]);
  });

  it('localizes catalog case types and humanizes provider refs, verifier checks, hashes, and cursor actions', () => {
    expect(localizeCaseType('stay_extension', (k) => DICTIONARIES.es[k])).toBe('Extensión de estancia');
    expect(localizeCaseType('info_request', (k) => DICTIONARIES.de[k])).toBe('Informationsanfrage');
    expect(localizeCaseType('custom_slug', (k) => DICTIONARIES.en[k])).toBe('Custom slug');

    expect(formatProviderRef('9b16942684b928b98f33f5f4', 'Assigned provider')).toBe('Assigned provider (#9b1694)');
    expect(formatProviderRef('prp-0efd576848a5:property_manager_external', 'Assigned provider')).toBe(
      'Property manager external',
    );
    expect(formatProviderRef('Berlin Plumbing GmbH', 'Assigned provider')).toBe('Berlin Plumbing GmbH');

    expect(humanizeVerifierReason('OK: triage_within_60s')).toBe('Triage within 60s');
    expect(humanizeVerifierReason('Outage longer than 12 h is recorded')).toBe('Outage longer than 12 h is recorded');

    expect(formatCursorAction('R-HEATING-NIGHT: tier 2 refund', 'Proposing')).toBe('Proposing');
    expect(formatCursorAction('Attic 5th floor, Top 12 — lift to 4th floor', 'Coordinating')).toBe('Coordinating');
    expect(formatCursorAction('routed to 6213096e4461829f8814e3d4', 'Coordinating')).toBe('Coordinating');
    expect(formatCursorAction('Repair dispatched', 'Coordinating')).toBe('Repair dispatched');

    expect(formatPercentPoints(12.5, 'en')).toBe('12.5%');
    expect(truncateHash('dfa10310-1234-4567-89ab-cdef0123df21', 8, 4)).toBe('dfa10310…df21');
  });
});

describe.each([4, 7, 8])('agent roster with %i agents (no fixed count)', (count) => {
  const agents = buildAgentRoster(count);

  it('takes the roster from the API response in its order, without a fixed length', () => {
    const roster = agentRoster(agents);
    expect(roster).toHaveLength(count);
    const knownCount = Math.min(count, AGENT_IDS.length);
    expect(roster.slice(0, knownCount)).toEqual(AGENT_IDS.slice(0, knownCount));
    if (count > AGENT_IDS.length) {
      expect(roster.slice(AGENT_IDS.length)).toEqual(EXTRA_AGENT_IDS.slice(0, count - AGENT_IDS.length));
    }
  });

  it('balances the strip: one row up to 4, two rows for 5–8', () => {
    const cols = agentStripColumns(count);
    expect(cols).toBe(count <= 4 ? count : Math.ceil(count / 2));
    expect(Math.ceil(count / cols)).toBeLessThanOrEqual(2);
  });

  it('docks presence for every acting agent in roster order, including ids unknown to the contract', () => {
    const card = buildCard();
    const roster = agentRoster(agents);
    const acting = roster.filter((_, i) => i % 2 === 1);
    const withPresence = agents.map((a) =>
      acting.includes(a.agentId) ? { ...a, status: 'working' as const, currentCaseId: card.case.id } : a,
    );
    expect(presenceByCase(withPresence).get(card.case.id)).toEqual(acting);
  });
});

describe('agent identity fallbacks', () => {
  it('falls back to the full contract registry when the API has not answered yet', () => {
    expect(agentRoster(null)).toEqual([...AGENT_IDS]);
  });

  it('derives a 3-letter code from the id', () => {
    expect(deriveAgentCode('night_ops')).toBe('NIG');
    expect(deriveAgentCode('qa')).toBe('QA·');
  });

  it('uses the contract colour token when present and a neutral token fallback otherwise', () => {
    expect(agentFillStyle('triage').backgroundColor).toMatch(/^var\(--color-agent-triage, var\(--color-agent-fallback/);
    expect(agentFillStyle('stays').backgroundColor).toMatch(/^var\(--color-agent-stays, var\(--color-agent-fallback/);
    expect(agentFillStyle('sentinel').backgroundColor).toMatch(/^var\(--color-agent-sentinel, var\(--color-agent-fallback/);
    expect(agentFillStyle('night_ops').backgroundColor).toMatch(/^var\(--color-agent-night_ops, var\(--color-agent-fallback/);
    expect(agentTextStyle('night_ops').color).toMatch(/--color-agent-night_ops-text, var\(--color-agent-fallback-text/);
  });

  it('orders assigned agents by the roster, unknown ids last', () => {
    expect(inRosterOrder(['zeta', 'verifier', 'concierge'], ['concierge', 'operations', 'verifier'])).toEqual([
      'concierge',
      'verifier',
      'zeta',
    ]);
    expect(assignedAgents({ openTasks: [{ assignedAgent: 'verifier' }, { assignedAgent: null }] }, agentRoster(null))).toEqual([
      'verifier',
    ]);
  });
});

describe('server-driven seen markers (changed held until Seen)', () => {
  it('marks a card changed when seen is null or case.version > seen.seenCaseVersion', () => {
    const card = buildCard({ version: 3 });
    expect(isCardChanged(card)).toBe(false);

    const tracks = syncTrackHistory(EMPTY_TRACKS, [card]);
    expect(changeInfo(card, tracks).changed).toBe(false);

    const moved = {
      ...card,
      case: { ...card.case, version: 4, operationalStatus: 'verifying' as const },
    };
    expect(changeInfo(moved, tracks)).toEqual({
      changed: true,
      repairChanged: true,
      commercialChanged: false,
    });

    const acknowledged = { ...moved, seen: buildSeen(moved.case) };
    const nextTracks = markTrackSeen(tracks, acknowledged);
    expect(changeInfo(acknowledged, nextTracks).changed).toBe(false);
  });

  it('treats a card with server seen === null as changed (never opened)', () => {
    const unseen = buildCard({ version: 1 }, { seen: null });
    expect(isCardChanged(unseen)).toBe(true);
    expect(changeInfo(unseen, EMPTY_TRACKS)).toEqual({
      changed: true,
      repairChanged: false,
      commercialChanged: false,
    });
  });
});

describe('audit i18n coverage', () => {
  const builders: Array<[string, readonly string[], (v: never) => string]> = [
    ['columns', KANBAN_COLUMNS, keys.column as (v: never) => string],
    ['operational', OPERATIONAL_STATUSES, keys.op as (v: never) => string],
    ['commercial', COMMERCIAL_STATUSES, keys.com as (v: never) => string],
    ['priorities', PRIORITIES, keys.priority as (v: never) => string],
    ['categories', INTAKE_CATEGORIES, keys.category as (v: never) => string],
    ['events', EVENT_TYPES, keys.event as (v: never) => string],
    ['agent statuses', AGENT_STATUSES, keys.agentStatus as (v: never) => string],
    ['actions', REVIEWABLE_ACTIONS, keys.action as (v: never) => string],
    ['approvals', APPROVAL_STATUSES, keys.approval as (v: never) => string],
    ['triage modes', RESOLUTION_MODES, keys.triageDecision as (v: never) => string],
    ['triage deciders', TRIAGE_DECIDERS, keys.triageBy as (v: never) => string],
    ['task statuses', TASK_STATUSES, keys.taskStatus as (v: never) => string],
    ['handling classes', HANDLING_CLASSES, keys.handlingClass as (v: never) => string],
  ];

  it.each(builders)('has a translated key for every contract value: %s', (_name, values, build) => {
    for (const value of values) {
      const key = build(value as never);
      expect(isTranslationKey(key), `missing ${key}`).toBe(true);
      for (const locale of UI_LOCALES) {
        expect(DICTIONARIES[locale][key as keyof (typeof DICTIONARIES)['en']].length).toBeGreaterThan(0);
      }
    }
  });

  it('keeps audit-extras-i18n dictionaries complete across en, es, and de', () => {
    const keysList = Object.keys(AUDIT_EXTRAS_DICTIONARIES.en) as AuditExtraKey[];
    expect(keysList.length).toBeGreaterThan(0);
    for (const locale of UI_LOCALES) {
      for (const key of keysList) {
        expect(AUDIT_EXTRAS_DICTIONARIES[locale][key].trim().length, `${locale}:${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('rejects non-image unsafe signedUrl schemes when extracting photo evidence', () => {
    const card = buildCard();
    const unsafeEv = buildEvidence(card.case.id, {
      data: {
        source: 'guest_photo',
        signedUrl: 'javascript:alert(1)',
        mimeType: 'image/jpeg',
      },
    });
    const extracted = extractPhotoEvidence([unsafeEv]);
    expect(extracted.photos).toHaveLength(1);
    expect(extracted.photos[0]?.signedUrl).toBeNull();
  });
});
