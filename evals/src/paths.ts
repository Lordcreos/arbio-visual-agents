import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

export const EVALS_ROOT = path.resolve(THIS_DIR, '..');
export const REPO_ROOT = path.resolve(EVALS_ROOT, '..');
export const KNOWLEDGE_DIR = path.join(REPO_ROOT, 'knowledge');
export const PLAYBOOKS_DIR = path.join(KNOWLEDGE_DIR, 'playbooks');
export const KB_DIR = path.join(KNOWLEDGE_DIR, 'kb');
export const SCENARIOS_DIR = path.join(EVALS_ROOT, 'scenarios');
export const SITUATIONS_DIR = path.join(EVALS_ROOT, 'situations');
