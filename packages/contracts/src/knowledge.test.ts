import { describe, expect, it } from 'vitest';
import { AGENT_TOOL_PERMISSIONS, CompensationPolicy, GuestCatalog, Playbook } from './index.js';

describe('knowledge schemas', () => {
  it('compensation policy must be labelled simulated and refunds need approval', () => {
    const policy = {
      id: 'demo_policy',
      version: 1,
      simulation: { simulated: true, kind: 'commercial_policy', label: 'Demo policy — not an approved Arbio policy' },
      currency: 'EUR',
      effectiveFrom: '2026-11-28',
      autoIssueMaxAmountMinor: 3000,
      tiers: [{ level: 'auto', maxAmountMinor: 3000 }],
      ignoredFactors: ['review_threat'],
      refundsRequireApproval: true,
      rules: [
        {
          id: 'hot_water_coupon',
          caseTypes: ['hot_water'],
          kind: 'coupon',
          basis: 'fixed',
          amount: 2500,
          maxAmountMinor: 3000,
          conditions: ['outage > 4h'],
          validityDays: 90,
          approver: 'auto',
        },
      ],
    };
    expect(CompensationPolicy.safeParse(policy).success).toBe(true);
    expect(CompensationPolicy.safeParse({ ...policy, simulation: undefined }).success).toBe(false);
    expect(CompensationPolicy.safeParse({ ...policy, refundsRequireApproval: false }).success).toBe(false);
  });

  it('guest catalog allows at most three questions per branch', () => {
    const q = (id: string) => ({ id, labelKey: `q.${id}`, type: 'boolean' });
    const catalog = (n: number) => ({
      version: 1,
      categories: [
        {
          id: 'cleaning',
          labelKey: 'cat.cleaning',
          subcategories: [{ id: 'not_cleaned', labelKey: 'sub.not_cleaned', questions: ['a', 'b', 'c', 'd'].slice(0, n).map(q), caseType: 'dirty_on_arrival' }],
        },
      ],
    });
    expect(GuestCatalog.safeParse(catalog(3)).success).toBe(true);
    expect(GuestCatalog.safeParse(catalog(4)).success).toBe(false);
  });

  it('playbook steps can be checked against the agent permission matrix', () => {
    const pb = Playbook.parse({
      id: 'hot_water',
      version: 1,
      title: 'No hot water',
      caseTypes: ['hot_water'],
      sourceRefs: ['S04', 'HWW-7'],
      safety: ['Never instruct the guest to open or reset a gas boiler beyond the documented reset'],
      steps: [
        { id: 'delegate_ops', agent: 'concierge', tool: 'delegate_task', instruction: 'Delegate repair to Operations' },
        { id: 'request_tech', agent: 'operations', tool: 'request_service', instruction: 'Request maintenance' },
      ],
      closeConditions: ['fix_confirmed', 'guest_informed'],
    });
    for (const s of pb.steps) if (s.tool) expect(AGENT_TOOL_PERMISSIONS[s.agent]).toContain(s.tool);
  });
});
