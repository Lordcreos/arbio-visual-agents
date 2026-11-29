import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatFewShotExamplesBlock,
  loadTrainFewShotExamples,
  resetFewShotCache,
  selectFewShotExamples,
  stripExamplePii,
  tokenizeForSimilarity,
  type TriageFewShotExample,
} from './few-shot.js';

const tempDirs: string[] = [];

afterEach(() => {
  resetFewShotCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('triage dynamic few-shot selector', () => {
  const SAMPLE_TRAIN_POOL: TriageFewShotExample[] = [
    {
      id: 'ex-01',
      message: 'The shower water is freezing cold and the radiators are cold too.',
      decision: 'autonomous',
      caseType: 'building_outage',
      category: 'apartment_equipment',
      reason: 'Daytime building hot-water outage covered by building_outage playbook.',
      language: 'en',
    },
    {
      id: 'ex-02',
      message: 'We have a toddler and the boiler shows F.28 at 15 degrees.',
      decision: 'human_escalation',
      caseType: 'unit_heating_failure',
      category: 'apartment_equipment',
      reason: 'Vulnerable child in cold unit requires immediate human escalation.',
      language: 'en',
    },
    {
      id: 'ex-03',
      message: 'Nobody followed up about compensation for the cold night, I want a refund.',
      decision: 'auditor_approval',
      caseType: 'compensation_followup',
      category: 'payments',
      reason: 'Refund/compensation claim requires auditor approval.',
      language: 'en',
    },
    {
      id: 'ex-04',
      message: 'Can we check out later at 12:30 tomorrow? Our train leaves at 14:00.',
      decision: 'autonomous',
      caseType: 'late_checkout_turnover',
      category: 'booking_schedule',
      reason: 'Check cleaning schedule before confirming late check-out.',
      language: 'en',
    },
    {
      id: 'ex-05',
      message: 'Der Rauchmelder piept alle paar Sekunden in der Nacht.',
      decision: 'autonomous',
      caseType: 'safety_device_chirp',
      category: 'apartment_equipment',
      reason: 'Periodic end-of-life chirp handled via verified KB mount-twist instruction.',
      language: 'de',
    },
    {
      id: 'ex-06',
      message: 'Police were called after a loud party and formal building complaint.',
      decision: 'human_escalation',
      caseType: 'noise_house_rules',
      category: 'noise',
      reason: 'Police and formal building management complaint require immediate human takeover.',
      language: 'en',
    },
  ];

  it('normalizes accents, German ß, punctuation, and case consistently', () => {
    expect(tokenizeForSimilarity('Calefacción fría y wi-fi roto')).toEqual([
      'calefaccion',
      'fria',
      'wifi',
      'roto',
    ]);
    expect(tokenizeForSimilarity('Große Straße — Check-Out 12:30')).toEqual([
      'grosse',
      'strasse',
      'checkout',
      '12',
      '30',
    ]);
  });

  it('ranks lexically similar examples highest with strictly deterministic ordering', () => {
    const query = 'Only freezing cold water in the shower and cold radiators since morning';
    const runA = selectFewShotExamples(query, SAMPLE_TRAIN_POOL, { k: 4 });
    const runB = selectFewShotExamples(query, [...SAMPLE_TRAIN_POOL].reverse(), { k: 4 });

    expect(runA.length).toBe(4);
    expect(runA[0]?.example.id).toBe('ex-01');
    // Deterministic regardless of input array order
    expect(runA.map((s) => s.example.id)).toEqual(runB.map((s) => s.example.id));
    expect(runA.map((s) => s.score)).toEqual(runB.map((s) => s.score));
  });

  it('applies candidate caseType and category bonuses when rules produced a candidate', () => {
    const query = 'We have a question about our schedule tomorrow';
    const withoutBonus = selectFewShotExamples(query, SAMPLE_TRAIN_POOL, { k: 3 });
    const withBonus = selectFewShotExamples(query, SAMPLE_TRAIN_POOL, {
      k: 3,
      candidateCaseType: 'late_checkout_turnover',
      candidateCategory: 'booking_schedule',
    });

    expect(withBonus[0]?.example.id).toBe('ex-04');
    expect(withBonus[0]!.score).toBeGreaterThan(
      withoutBonus.find((x) => x.example.id === 'ex-04')?.score ?? 0,
    );
  });

  it('breaks exact score ties deterministically by example id ascending', () => {
    const tied: TriageFewShotExample[] = [
      { id: 'z-case', message: 'unrelated alpha', decision: 'autonomous', caseType: null, category: null, reason: 'r', language: 'en' },
      { id: 'a-case', message: 'unrelated beta', decision: 'autonomous', caseType: null, category: null, reason: 'r', language: 'en' },
      { id: 'm-case', message: 'unrelated gamma', decision: 'auditor_approval', caseType: null, category: null, reason: 'r', language: 'en' },
    ];
    const selected = selectFewShotExamples('completely different tokens', tied, {
      k: 3,
      ensureDecisionContrast: false,
    });
    expect(selected.map((s) => s.example.id)).toEqual(['a-case', 'm-case', 'z-case']);
  });

  it('strips personal data: names, emails, phones, street addresses, lock codes, and internal IDs', () => {
    const dirty = [
      'Hi Sarah, my name is Lukas Meyer (lukas.meyer@example.org, +49 170 555 8821).',
      'I am at 42 Oak Avenue and Musterstraße 18, 10115 Sampletown.',
      'The lock code is 4921# and keybox PIN: 7788 and Wi-Fi password: UltraSecret99.',
      'Reference kne-0c2424dac83b job 31428789 email 0c68605f from Hausverwaltung Pichler to Katharina.',
      'Regards: Anna Schmidt',
    ].join(' ');

    const cleaned = stripExamplePii(dirty);
    expect(cleaned).not.toContain('Sarah');
    expect(cleaned).not.toContain('Lukas Meyer');
    expect(cleaned).not.toContain('lukas.meyer@example.org');
    expect(cleaned).not.toContain('170 555 8821');
    expect(cleaned).not.toContain('42 Oak Avenue');
    expect(cleaned).not.toContain('Musterstraße 18');
    expect(cleaned).not.toContain('10115 Sampletown');
    expect(cleaned).not.toContain('4921#');
    expect(cleaned).not.toContain('7788');
    expect(cleaned).not.toContain('UltraSecret99');
    expect(cleaned).not.toContain('kne-0c2424dac83b');
    expect(cleaned).not.toContain('31428789');
    expect(cleaned).not.toContain('0c68605f');
    expect(cleaned).not.toContain('Pichler');
    expect(cleaned).not.toContain('Katharina');
    expect(cleaned).not.toContain('Anna Schmidt');
  });

  it('loads strictly train-split cases and NEVER leaks dev or test cases', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'triage-few-shot-'));
    tempDirs.push(tmp);
    const goldDir = path.join(tmp, 'gold');
    const scenariosDir = path.join(tmp, 'scenarios');
    mkdirSync(goldDir, { recursive: true });
    mkdirSync(scenariosDir, { recursive: true });

    writeFileSync(
      path.join(goldDir, 'splits.yaml'),
      [
        'splits:',
        '  train:',
        '    caseIds:',
        '      - case-train-1',
        '      - case-train-2',
        '  dev:',
        '    caseIds:',
        '      - case-dev-1',
        '  test:',
        '    caseIds:',
        '      - case-test-1',
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      path.join(goldDir, 'gold.yaml'),
      [
        'cases:',
        '  - id: case-train-1',
        '    expectedDecision: autonomous',
        '    caseType: wifi_outage',
        '    language: en',
        '    message: "Hi Marcus, wifi is down at 14 Maple Street. Contact me at m@example.com."',
        '    rationale: "Standard wifi troubleshooting."',
        '  - id: case-train-2',
        '    expectedDecision: auditor_approval',
        '    caseType: compensation_followup',
        '    language: en',
        '    message: "Please refund my stay."',
        '    rationale: "Refund claims require auditor approval."',
        '  - id: case-dev-1',
        '    expectedDecision: human_escalation',
        '    caseType: pests_infestation',
        '    language: en',
        '    message: "DEV SECRET MESSAGE"',
        '    rationale: "Must never load dev."',
        '  - id: case-test-1',
        '    expectedDecision: human_escalation',
        '    caseType: health_mould',
        '    language: en',
        '    message: "TEST SECRET MESSAGE"',
        '    rationale: "Must never load test."',
      ].join('\n'),
      'utf8',
    );

    const loaded = loadTrainFewShotExamples({
      repoRoot: tmp,
      goldDir,
      scenariosDir,
      conversationsPath: null,
    });

    expect(loaded.map((e) => e.id)).toEqual(['case-train-1', 'case-train-2']);
    expect(loaded.some((e) => e.id.includes('dev') || e.id.includes('test'))).toBe(false);
    expect(loaded[0]!.message).not.toContain('Marcus');
    expect(loaded[0]!.message).not.toContain('14 Maple Street');
    expect(loaded[0]!.message).not.toContain('m@example.com');

    const block = formatFewShotExamplesBlock(loaded);
    expect(block).toContain('decision=autonomous');
    expect(block).toContain('decision=auditor_approval');
    expect(block).not.toContain('DEV SECRET');
    expect(block).not.toContain('TEST SECRET');
  });
});
