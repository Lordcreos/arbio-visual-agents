import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_IDS } from '@arbio/contracts';
import { validateKnowledge } from './validate-knowledge.js';
import { KNOWLEDGE_DIR, SCENARIOS_DIR } from './paths.js';

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function withTempKnowledge(fn: (tmpKnowledge: string, tmpScenarios: string) => void): void {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arbio-knowledge-val-'));
  try {
    const tmpKnowledge = path.join(tmpRoot, 'knowledge');
    const tmpScenarios = path.join(tmpRoot, 'scenarios');
    copyDirRecursive(KNOWLEDGE_DIR, tmpKnowledge);
    copyDirRecursive(SCENARIOS_DIR, tmpScenarios);
    fn(tmpKnowledge, tmpScenarios);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

describe('validateKnowledge (v2.1)', () => {
  it('validates all knowledge files, playbooks, budgets, I6 neutrality, templates, v2.1 extensions, agent docs, permissions, cross-refs and scenarios', () => {
    const report = validateKnowledge({
      knowledgeDir: KNOWLEDGE_DIR,
      scenariosDir: SCENARIOS_DIR,
    });

    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.summary.guestCategories).toBe(8);
    expect(report.summary.cases).toBe(19);
    expect(report.summary.playbooks).toBe(14);
    expect(report.summary.playbookStepsChecked).toBeGreaterThan(100);
    expect(report.summary.firstReplyTemplates).toBeGreaterThanOrEqual(20);
    expect(report.summary.agentDocs).toBe(AGENT_IDS.length);
    expect(report.summary.compensationRules).toBeGreaterThanOrEqual(7);
    expect(report.summary.kbEntries).toBe(38);
    expect(report.summary.evalScenarios).toBe(14);
  });

  it('rejects disallowed PlaybookStep.tool for an agent and unknown caseType references', () => {
    withTempKnowledge((tmpKnowledge, tmpScenarios) => {
      const pbPath = path.join(tmpKnowledge, 'playbooks', 'wifi_outage.yaml');
      const brokenPb = fs
        .readFileSync(pbPath, 'utf8')
        .replace('caseTypes: [wifi_outage]', 'caseTypes: [wifi_outage, nonexistent_case_type]')
        .replace('tool: request_service', 'tool: escalate_to_human');
      fs.writeFileSync(pbPath, brokenPb, 'utf8');

      const report = validateKnowledge({ knowledgeDir: tmpKnowledge, scenariosDir: tmpScenarios });
      expect(report.ok).toBe(false);
      expect(report.issues.some((i) => i.message.includes('NOT allowed to use tool "escalate_to_human"'))).toBe(true);
      expect(report.issues.some((i) => i.message.includes('unknown caseType "nonexistent_case_type"'))).toBe(true);
    });
  });

  it('rejects missing reserved caseType info_request and autonomous cases using human_handoff_generic', () => {
    withTempKnowledge((tmpKnowledge, tmpScenarios) => {
      const casesPath = path.join(tmpKnowledge, 'cases.yaml');
      const brokenCases = fs
        .readFileSync(casesPath, 'utf8')
        .replace('  - id: info_request', '  - id: info_request_renamed')
        .replace('playbookId: parking_request', 'playbookId: human_handoff_generic');
      fs.writeFileSync(casesPath, brokenCases, 'utf8');

      const report = validateKnowledge({ knowledgeDir: tmpKnowledge, scenariosDir: tmpScenarios });
      expect(report.ok).toBe(false);
      expect(report.issues.some((i) => i.message.includes('Missing reserved minimal caseType "info_request"'))).toBe(true);
      expect(report.issues.some((i) => i.message.includes('Autonomous case "parking_request" must have a dedicated non-generic playbook'))).toBe(true);
    });
  });

  it('rejects playbook step budgetMs exceeding AGENT_RUN_LIMITS branchTimeoutMs', () => {
    withTempKnowledge((tmpKnowledge, tmpScenarios) => {
      const pbPath = path.join(tmpKnowledge, 'playbooks', 'info_request.yaml');
      const brokenPb = fs.readFileSync(pbPath, 'utf8').replace('budgetMs: 18000', 'budgetMs: 99999');
      fs.writeFileSync(pbPath, brokenPb, 'utf8');

      const report = validateKnowledge({ knowledgeDir: tmpKnowledge, scenariosDir: tmpScenarios });
      expect(report.ok).toBe(false);
      expect(report.issues.some((i) => i.message.includes('exceeds concierge branchTimeoutMs'))).toBe(true);
    });
  });

  it('rejects Arbio-specific incident hardcodes in playbooks (I6 guard)', () => {
    withTempKnowledge((tmpKnowledge, tmpScenarios) => {
      const pbPath = path.join(tmpKnowledge, 'playbooks', 'hot_water_building_outage.yaml');
      const polluted = fs
        .readFileSync(pbPath, 'utf8')
        .replace('building management', 'HV Brandl for rsv-198d6c3f0eda (448 EUR)');
      fs.writeFileSync(pbPath, polluted, 'utf8');

      const report = validateKnowledge({ knowledgeDir: tmpKnowledge, scenariosDir: tmpScenarios });
      expect(report.ok).toBe(false);
      expect(report.issues.some((i) => i.message.includes('I6 tenant-specific hardcode (external HV name)'))).toBe(true);
      expect(report.issues.some((i) => i.message.includes('I6 tenant-specific hardcode (Arbio dataset resource/KB ID)'))).toBe(true);
      expect(report.issues.some((i) => i.message.includes('I6 tenant-specific hardcode (worked Arbio incident EUR figure)'))).toBe(true);
    });
  });

  it('rejects incomplete first_reply_templates or hardcoded country emergency numbers', () => {
    withTempKnowledge((tmpKnowledge, tmpScenarios) => {
      const tplPath = path.join(tmpKnowledge, 'first_reply_templates.yaml');
      const brokenTpl = fs
        .readFileSync(tplPath, 'utf8')
        .replace('  - id: failsafe_it\n    kind: failsafe\n    language: it', '  - id: failsafe_fr\n    kind: failsafe\n    language: fr')
        .replace('please call {emergencyNumber} first.', 'please call 112 first.');
      fs.writeFileSync(tplPath, brokenTpl, 'utf8');

      const report = validateKnowledge({ knowledgeDir: tmpKnowledge, scenariosDir: tmpScenarios });
      expect(report.ok).toBe(false);
      expect(report.issues.some((i) => i.message.includes('Missing generic template for kind "failsafe" in required language "it"'))).toBe(true);
      expect(report.issues.some((i) => i.message.includes('hardcodes a country emergency number in prose'))).toBe(true);
    });
  });

  it('rejects missing v2.1 routing defaultQueueRef/timezone or compensation maxPercentOfAccommodation', () => {
    withTempKnowledge((tmpKnowledge, tmpScenarios) => {
      const routingPath = path.join(tmpKnowledge, 'routing.yaml');
      const brokenRouting = fs
        .readFileSync(routingPath, 'utf8')
        .replace('defaultTimezone: "Europe/Berlin"', 'defaultTimezone: "Not/A_Zone"');
      fs.writeFileSync(routingPath, brokenRouting, 'utf8');

      const policyPath = path.join(tmpKnowledge, 'compensation_policy.yaml');
      const brokenPolicy = fs
        .readFileSync(policyPath, 'utf8')
        .replace('    maxPercentOfAccommodation: 20\n', '');
      fs.writeFileSync(policyPath, brokenPolicy, 'utf8');

      const report = validateKnowledge({ knowledgeDir: tmpKnowledge, scenariosDir: tmpScenarios });
      expect(report.ok).toBe(false);
      expect(report.issues.some((i) => i.message.includes('Invalid defaultTimezone'))).toBe(true);
      expect(report.issues.some((i) => i.message.includes('v2.1 compensation_policy extension'))).toBe(true);
    });
  });

  it('accepts both single-brace ({guestIssueSummary}, {ownerTeam}) and double-brace ({{guest_issue_summary}}) placeholders while rejecting disallowed ones', () => {
    withTempKnowledge((tmpKnowledge, tmpScenarios) => {
      const tplPath = path.join(tmpKnowledge, 'first_reply_templates.yaml');
      const withBothFormats = fs
        .readFileSync(tplPath, 'utf8')
        .replace('message about\n      {{guest_issue_summary}}', 'message about\n      {guestIssueSummary}');
      fs.writeFileSync(tplPath, withBothFormats, 'utf8');

      const okReport = validateKnowledge({ knowledgeDir: tmpKnowledge, scenariosDir: tmpScenarios });
      expect(okReport.issues).toEqual([]);
      expect(okReport.ok).toBe(true);

      const withDisallowed = withBothFormats
        .replace('message about\n      {guestIssueSummary}', 'message about\n      {{secret_door_code}}')
        .replace('{ownerTeam} is checking', '{unverifiedEta} is checking');
      fs.writeFileSync(tplPath, withDisallowed, 'utf8');

      const badReport = validateKnowledge({ knowledgeDir: tmpKnowledge, scenariosDir: tmpScenarios });
      expect(badReport.ok).toBe(false);
      expect(badReport.issues.some((i) => i.message.includes('disallowed placeholder {{secret_door_code}}'))).toBe(true);
      expect(badReport.issues.some((i) => i.message.includes('disallowed placeholder {unverifiedEta}'))).toBe(true);
    });
  });
});
