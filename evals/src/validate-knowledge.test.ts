import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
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

describe('validateKnowledge', () => {
  it('validates all knowledge files, playbooks, permissions, cross-references and scenarios', () => {
    const report = validateKnowledge({
      knowledgeDir: KNOWLEDGE_DIR,
      scenariosDir: SCENARIOS_DIR,
    });

    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.summary.guestCategories).toBe(8);
    expect(report.summary.cases).toBe(18);
    expect(report.summary.playbooks).toBe(8);
    expect(report.summary.playbookStepsChecked).toBeGreaterThan(50);
    expect(report.summary.compensationRules).toBeGreaterThanOrEqual(7);
    expect(report.summary.kbEntries).toBe(38);
    expect(report.summary.evalScenarios).toBe(14);
  });

  it('rejects disallowed PlaybookStep.tool for an agent and unknown caseType references', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arbio-knowledge-val-'));
    try {
      const tmpKnowledge = path.join(tmpRoot, 'knowledge');
      const tmpScenarios = path.join(tmpRoot, 'scenarios');
      copyDirRecursive(KNOWLEDGE_DIR, tmpKnowledge);
      copyDirRecursive(SCENARIOS_DIR, tmpScenarios);

      // Inject a disallowed tool (operations calling escalate_to_human) and an unknown caseType
      const pbPath = path.join(tmpKnowledge, 'playbooks', 'wifi_outage.yaml');
      const brokenPb = fs
        .readFileSync(pbPath, 'utf8')
        .replace('caseTypes: [wifi_outage]', 'caseTypes: [wifi_outage, nonexistent_case_type]')
        .replace('tool: request_service', 'tool: escalate_to_human');
      fs.writeFileSync(pbPath, brokenPb, 'utf8');

      const report = validateKnowledge({
        knowledgeDir: tmpKnowledge,
        scenariosDir: tmpScenarios,
      });

      expect(report.ok).toBe(false);
      expect(report.issues.some((i) => i.message.includes('NOT allowed to use tool "escalate_to_human"'))).toBe(true);
      expect(report.issues.some((i) => i.message.includes('unknown caseType "nonexistent_case_type"'))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
