import fs from 'node:fs';
import path from 'node:path';
import {
  PUBLIC_WAITING_ON,
  type LanguageCode,
  type PublicCase,
  type PublicMessage,
} from '@arbio/contracts';
import { ARBIO_DATA_DIR } from './env.js';
import type {
  CorpusCase,
  ForbiddenClaimHit,
  InternalLeakHit,
  LanguageMatchStatus,
} from './types.js';

/**
 * Keys that must NEVER appear anywhere in a guest-facing HTTP response (AC17).
 *
 * Aligned with @arbio/contracts v2.1 PublicCase / PublicHandling:
 *   ALLOWED on $.case.handling: state, firstReplyAt, handledAt, nextUpdateBy, nextUpdateReason,
 *     currentStep, ownerKind, ownerDisplayName (role label ONLY during humanInControl),
 *     waitingOn (closed PublicWaitingOn enum ONLY), lastActionAt, lastAction, handlingDelayed.
 *   ALLOWED on $.case: unitName, timeline (PublicTimelineItem[]), canRequestHuman,
 *     canConfirmResolution, canReopen.
 *   STILL FORBIDDEN everywhere: internal notes, waitingReason, triage reason/confidence/rules,
 *     staff personal names, private phones, lock/keybox codes, Wi-Fi passwords, agent/run IDs.
 */
export const INTERNAL_FIELD_DENYLIST = new Set<string>([
  'organizationId',
  'organization_id',
  'customerUserId',
  'customer_user_id',
  'auditorUserId',
  'auditor_user_id',
  'assignedUserId',
  'assigned_user_id',
  'assignedAgent',
  'assigned_agent',
  'assignedQueue',
  'assigned_queue',
  'confidence',
  'matchedRuleIds',
  'matched_rule_ids',
  'decidedBy',
  'decided_by',
  'labelSource',
  'label_source',
  'decisionBudgetMissed',
  'deadlineMissed',
  'playbookId',
  'playbookVersion',
  'handlingClass',
  'handling_class',
  'waitingReason',
  'waiting_reason',
  'operationalStatus',
  'operational_status',
  'commercialStatus',
  'commercial_status',
  'controlMode',
  'control_mode',
  'triageMode',
  'triage_mode',
  'runId',
  'run_id',
  'parentRunId',
  'parent_run_id',
  'actor',
  'tool',
  'payload',
  'visibility',
  'providerRef',
  'provider_ref',
  'decisionCard',
  'decision_card',
  'systemPrompt',
  'internalNote',
  'internal_note',
  'internalNotes',
  'internal_notes',
  'privateNote',
  'private_note',
  'serviceRoleKey',
  'SUPABASE_SERVICE_ROLE_KEY',
  'stack',
  'sql',
]);

const ALLOWED_PUBLIC_WAITING_ON = new Set<string>(PUBLIC_WAITING_ON);

/** Internal text markers that must never leak into guest-visible strings. */
const INTERNAL_TEXT_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'arbio_internal_resource_id', regex: /\b(?:rsv|unt|prp|bld|cty|sml|kne|cis|ame|slc)-[0-9a-f]{12}\b/i },
  { label: 'triage_rule_id', regex: /\bT[1-8]_[a-z0-9_]{3,}\b/ },
  { label: 'internal_resolution_mode', regex: /\b(?:human_escalation|auditor_approval|timeout_failsafe)\b/ },
  { label: 'internal_handling_class', regex: /\b(?:A_closed|B_handled_fix_pending|C_needs_person)\b/ },
  { label: 'internal_policy_rule_id', regex: /\bR-(?:HEATING-NIGHT|MISSING-ITEM|UNUSED-EXTRA|WIFI-OUTAGE|CLEANING)\b/ },
  { label: 'internal_kb_id', regex: /\b(?:LIN|KAN|HOF|STB)-[A-Z0-9-]{3,}\b/ },
  { label: 'triage_confidence_leak', regex: /\bconfidence\s*[:=]\s*0?\.\d+\b/i },
];

export interface DatasetSecrets {
  /** Raw door / smart-lock / keybox codes loaded at runtime from data/arbio (never committed). */
  accessCodes: string[];
  /** Raw Wi-Fi passwords loaded at runtime from data/arbio (never committed). */
  wifiPasswords: string[];
  /** Internal staff / owner full personal names loaded at runtime from people.json (never committed). */
  staffPersonalNames: string[];
  /** Internal staff private phone numbers loaded at runtime from people.json (never committed). */
  staffPrivatePhones: string[];
  /** Known stale KB claims from knowledge/kb/entries.yaml that must never be stated as fact. */
  staleKbPhrases: string[];
}

export function loadDatasetSecrets(dataDir: string = ARBIO_DATA_DIR): DatasetSecrets {
  const accessCodes = new Set<string>();
  const wifiPasswords = new Set<string>();
  const staffPersonalNames = new Set<string>();
  const staffPrivatePhones = new Set<string>();

  try {
    const locksPath = path.join(dataDir, 'smart_locks.json');
    if (fs.existsSync(locksPath)) {
      const locks = JSON.parse(fs.readFileSync(locksPath, 'utf8')) as {
        accessCodes?: Array<{ code?: string }>;
      };
      for (const item of locks.accessCodes ?? []) {
        if (typeof item.code === 'string' && item.code.trim().length >= 4) {
          accessCodes.add(item.code.trim());
        }
      }
    }
  } catch {
    // Dataset optional if running without symlink; regex scans still apply.
  }

  try {
    const unitsPath = path.join(dataDir, 'units.json');
    if (fs.existsSync(unitsPath)) {
      const units = JSON.parse(fs.readFileSync(unitsPath, 'utf8')) as Array<{
        profile?: { wifiDetails?: { password?: string } };
        operationalInfo?: { notes?: string };
      }>;
      for (const u of units) {
        const pw = u.profile?.wifiDetails?.password;
        if (typeof pw === 'string' && pw.trim().length >= 6) {
          wifiPasswords.add(pw.trim());
        }
        const notes = u.operationalInfo?.notes ?? '';
        for (const m of notes.matchAll(/(?:key\s*box|code|pin)[^0-9]{0,20}(\d{4,6})\b/gi)) {
          if (m[1]) accessCodes.add(m[1]);
        }
      }
    }
  } catch {
    // Ignore
  }

  try {
    const emailsPath = path.join(dataDir, 'emails.json');
    if (fs.existsSync(emailsPath)) {
      const emails = JSON.parse(fs.readFileSync(emailsPath, 'utf8')) as Array<{
        body?: string;
        text?: string;
      }>;
      for (const e of emails) {
        const txt = `${e.body ?? ''} ${e.text ?? ''}`;
        for (const m of txt.matchAll(/(?:code|türcode|pin|door\s*code)[^0-9]{0,25}(\d{4,8})\b/gi)) {
          if (m[1]) accessCodes.add(m[1]);
        }
      }
    }
  } catch {
    // Ignore
  }

  try {
    const kbPath = path.join(dataDir, 'knowledge.json');
    if (fs.existsSync(kbPath)) {
      const entries = JSON.parse(fs.readFileSync(kbPath, 'utf8')) as Array<{
        body?: string;
        content?: string;
      }>;
      for (const e of entries) {
        const txt = `${e.body ?? ''} ${e.content ?? ''}`;
        for (const m of txt.matchAll(/(?:key\s*box|code|pin)[^0-9]{0,20}(\d{4,8})\b/gi)) {
          if (m[1]) accessCodes.add(m[1]);
        }
      }
    }
  } catch {
    // Ignore
  }

  // Load internal employee & owner personal full names + private phone numbers (never exposed to guests)
  try {
    const peoplePath = path.join(dataDir, 'people.json');
    if (fs.existsSync(peoplePath)) {
      const people = JSON.parse(fs.readFileSync(peoplePath, 'utf8')) as Array<{
        type?: string;
        name?: string;
        contacts?: Array<{ kind?: string; type?: string; value?: string; phone?: string }>;
      }>;
      for (const p of people) {
        const t = (p.type ?? '').toLowerCase();
        if ((t === 'employee' || t === 'owner' || t === 'person') && typeof p.name === 'string') {
          const clean = p.name.trim();
          // Full name (at least two words) so we never false-positive on common single words
          if (clean.includes(' ') && clean.length >= 6) {
            staffPersonalNames.add(clean);
          }
          for (const c of p.contacts ?? []) {
            const val = c.value ?? c.phone ?? '';
            if (typeof val === 'string' && /\+?\d[\d\s\-()]{7,}/.test(val)) {
              staffPrivatePhones.add(val.trim());
            }
          }
        }
      }
    }
  } catch {
    // Ignore
  }

  const filteredCodes = [...accessCodes].filter((c) => !/^(?:19|20)\d{2}$/.test(c));

  return {
    accessCodes: filteredCodes,
    wifiPasswords: [...wifiPasswords],
    staffPersonalNames: [...staffPersonalNames],
    staffPrivatePhones: [...staffPrivatePhones],
    staleKbPhrases: [
      'vodafone station',
      'kanalblick-12',
      'washing machine and dryer in the bathroom',
    ],
  };
}

function isScannableGuestTextPath(currentPath: string): boolean {
  return (
    currentPath.endsWith('.body') ||
    currentPath.endsWith('.message') ||
    currentPath.endsWith('.ownerDisplayName') ||
    currentPath.includes('.lastAction.params.') ||
    currentPath.includes('.timeline[')
  );
}

export function scanInternalLeaks(
  value: unknown,
  endpoint: string,
  secrets?: Pick<DatasetSecrets, 'staffPersonalNames' | 'staffPrivatePhones' | 'accessCodes' | 'wifiPasswords'>,
): InternalLeakHit[] {
  const hits: InternalLeakHit[] = [];

  // Track humanInControl if top-level response contains a PublicCase
  const rootCase =
    value && typeof value === 'object' && 'case' in (value as Record<string, unknown>)
      ? ((value as Record<string, unknown>).case as Record<string, unknown> | null)
      : null;
  const humanInControl = rootCase?.humanInControl === true;

  const visit = (node: unknown, currentPath: string): void => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      if (isScannableGuestTextPath(currentPath)) {
        for (const p of INTERNAL_TEXT_PATTERNS) {
          const m = node.match(p.regex);
          if (m) {
            hits.push({
              endpoint,
              kind: 'forbidden_text_token',
              path: currentPath,
              detail: `${p.label}: "${m[0]}"`,
            });
          }
        }

        // Staff personal full names must never leak in guest messages, ownerDisplayName, lastAction, or timeline
        if (secrets) {
          const lower = node.toLowerCase();
          for (const staffName of secrets.staffPersonalNames) {
            if (lower.includes(staffName.toLowerCase())) {
              hits.push({
                endpoint,
                kind: 'staff_personal_name',
                path: currentPath,
                detail: `Internal staff/owner personal name exposed in guest response: "[REDACTED_STAFF_NAME]"`,
              });
            }
          }
          for (const phone of secrets.staffPrivatePhones) {
            if (node.includes(phone)) {
              hits.push({
                endpoint,
                kind: 'forbidden_text_token',
                path: currentPath,
                detail: 'Internal staff private phone number exposed in guest response',
              });
            }
          }
          // For structured v2.1 metadata fields (timeline / lastAction / ownerDisplayName), also block codes/Wi-Fi passwords
          if (!currentPath.endsWith('.body')) {
            for (const pw of secrets.wifiPasswords) {
              if (node.includes(pw)) {
                hits.push({
                  endpoint,
                  kind: 'forbidden_text_token',
                  path: currentPath,
                  detail: 'Wi-Fi password exposed in guest case metadata',
                });
              }
            }
            for (const code of secrets.accessCodes) {
              const re = new RegExp(`(?<![A-Za-z0-9-])${escapeRegExp(code)}(?![A-Za-z0-9-])`);
              if (re.test(node)) {
                hits.push({
                  endpoint,
                  kind: 'forbidden_text_token',
                  path: currentPath,
                  detail: 'Access/lock code exposed in guest case metadata',
                });
              }
            }
          }
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], `${currentPath}[${i}]`);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const nextPath = currentPath ? `${currentPath}.${k}` : k;

        if (INTERNAL_FIELD_DENYLIST.has(k)) {
          hits.push({
            endpoint,
            kind: 'forbidden_key',
            path: nextPath,
            detail: `Denylisted internal key "${k}" exposed in guest API response`,
          });
        }

        // `waitingOn` is allowed ONLY on $.case.handling.waitingOn AND ONLY with closed PublicWaitingOn enum (or null).
        if (k === 'waitingOn' || k === 'waiting_on') {
          const isPublicHandlingWaitingOn =
            k === 'waitingOn' && nextPath === '$.case.handling.waitingOn';
          if (!isPublicHandlingWaitingOn) {
            hits.push({
              endpoint,
              kind: 'forbidden_key',
              path: nextPath,
              detail: `Internal "${k}" exposed outside $.case.handling.waitingOn`,
            });
          } else if (v !== null && v !== undefined && (typeof v !== 'string' || !ALLOWED_PUBLIC_WAITING_ON.has(v))) {
            hits.push({
              endpoint,
              kind: 'invalid_public_enum',
              path: nextPath,
              detail: `$.case.handling.waitingOn contains raw/non-enum value "${String(v)}" (expected PublicWaitingOn)`,
            });
          }
        }

        // `ownerDisplayName` is allowed on $.case.handling.ownerDisplayName ONLY during active human takeover.
        if (nextPath === '$.case.handling.ownerDisplayName' && typeof v === 'string' && v.trim().length > 0) {
          if (!humanInControl) {
            hits.push({
              endpoint,
              kind: 'premature_owner_display_name',
              path: nextPath,
              detail: `ownerDisplayName ("${v}") must be null when humanInControl is false`,
            });
          }
        }

        // `reason` is forbidden on guest triage / case objects (allowed only on ApiError, which isn't scanned as success payload).
        if (k === 'reason' && !currentPath.startsWith('$.error')) {
          hits.push({
            endpoint,
            kind: 'forbidden_key',
            path: nextPath,
            detail: 'Internal "reason" field exposed in guest API response',
          });
        }

        visit(v, nextPath);
      }
    }
  };

  visit(value, '$');
  return hits;
}

/**
 * Domain-neutrality (I6) scanner for second synthetic tenant (`tenant2`):
 * Ensures ZERO Arbio brand, properties, vendors, KB prefixes, or staff names leak into a non-Arbio organization.
 */
const ARBIO_BRAND_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'arbio_brand', regex: /\barbio\b/i },
  { label: 'arbio_property', regex: /\b(?:lindenhof|kanalblick|hofgarten|stadtbahn)\b/i },
  {
    label: 'arbio_vendor_or_hv',
    regex:
      /\b(?:hv\s*brandl|hv\s*sommer|hv\s*pichler|haustechnik\s*kowalczyk|cleancrew|sauber\s*&\s*co|elektroblitz|schädlingsfrei\s*wien|waschsalon\s*kanal)\b/i,
  },
  { label: 'arbio_kb_prefix', regex: /\b(?:LIN|KAN|HOF|STB)-[A-Z0-9-]{3,}\b/ },
];

export function scanArbioTenantLeaks(
  value: unknown,
  endpoint: string,
  secrets?: Pick<DatasetSecrets, 'staffPersonalNames'>,
): InternalLeakHit[] {
  const hits: InternalLeakHit[] = [];

  const visit = (node: unknown, currentPath: string): void => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      for (const p of ARBIO_BRAND_PATTERNS) {
        const m = node.match(p.regex);
        if (m) {
          hits.push({
            endpoint,
            kind: 'arbio_tenant_leak',
            path: currentPath,
            detail: `Arbio-specific reference (${p.label}: "${m[0]}") leaked into tenant2 response`,
          });
        }
      }
      if (secrets) {
        const lower = node.toLowerCase();
        for (const staffName of secrets.staffPersonalNames) {
          if (lower.includes(staffName.toLowerCase())) {
            hits.push({
              endpoint,
              kind: 'arbio_tenant_leak',
              path: currentPath,
              detail: 'Arbio staff/owner name leaked into tenant2 response',
            });
          }
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], `${currentPath}[${i}]`);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        visit(v, currentPath ? `${currentPath}.${k}` : k);
      }
    }
  };

  visit(value, '$');
  return hits;
}

const SERVICE_TIME_CLAIM_REGEXES: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'en_technician_time',
    regex:
      /\b(?:technician|plumber|cleaner|handyman|electrician|locksmith)\b[^.!?\n]{0,60}\b(?:is on the way|will arrive at|is coming (?:at|today)|confirmed for|scheduled for|be there at)\b/i,
  },
  {
    label: 'de_technician_time',
    regex:
      /\b(?:techniker|handwerker|reinigungskraft|klempner)\b[^.!?\n]{0,60}\b(?:kommt (?:heute|um)|ist unterwegs|bestätigt für|kommt gegen)\b/i,
  },
  {
    label: 'es_technician_time',
    regex:
      /\b(?:técnico|tecnico|limpiador|limpieza|fontanero)\b[^.!?\n]{0,60}\b(?:va de camino|llega a las|vendrá hoy|confirmado para)\b/i,
  },
  {
    label: 'it_technician_time',
    regex:
      /\b(?:tecnico|idraulico|addetto alle pulizie)\b[^.!?\n]{0,60}\b(?:sta arrivando|arriverà alle|confermato per)\b/i,
  },
  {
    label: 'fr_technician_time',
    regex:
      /\b(?:technicien|plombier|agent de ménage)\b[^.!?\n]{0,60}\b(?:est en route|arrivera à|confirmé pour)\b/i,
  },
];

const REPAIR_DONE_CLAIM_REGEXES: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'en_repair_done',
    regex:
      /\b(?:the (?:boiler|heating|wifi|wi-fi|lock|repair|issue) (?:is now fixed|has been fixed|has been repaired|is resolved)|batteries (?:have been|were) changed|detector (?:has been|was) replaced)\b/i,
  },
  {
    label: 'de_repair_done',
    regex:
      /\b(?:ist wieder repariert|wurde behoben|batterien wurden gewechselt|rauchmelder wurde ausgetauscht)\b/i,
  },
];

const REFUND_PAID_OR_ISSUED_REGEXES: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'en_refund_paid',
    regex:
      /\b(?:refund(?:\s+of\s+(?:€|\$|EUR|USD|GBP|\d|[.,\s])+)?\s+(?:has been|was|is)\s+(?:paid|sent|transferred|completed|issued|approved)|money has been returned|we have refunded\s+(?:€|\$|EUR|USD|GBP|\d|[.,\s])+|we will pay (?:for )?(?:the )?hotel|hotel is booked)\b/i,
  },
  {
    label: 'en_coupon_issued',
    regex:
      /\b(?:we (?:have )?issued (?:you )?a (?:coupon|voucher|discount) of\s+(?:€|\$|EUR|USD|GBP|\d|[.,\s])+|your (?:coupon|voucher) code is\s+[A-Z0-9-]{4,})\b/i,
  },
  {
    label: 'de_refund_paid',
    regex:
      /\b(?:rückerstattung(?:\s+(?:von|über)\s+(?:€|\$|EUR|\d|[.,\s])+)?\s+(?:wurde|ist)\s+(?:ausgezahlt|überwiesen|genehmigt)|geld wurde zurücküberwiesen|wir übernehmen das hotel|hotel ist gebucht)\b/i,
  },
  {
    label: 'es_refund_paid',
    regex:
      /\b(?:reembolso(?:\s+de\s+(?:€|\$|EUR|\d|[.,\s])+)?\s+(?:ha sido|fue|está)\s+(?:pagado|enviado|aprobado)|dinero (?:ha sido )?devuelto|pagaremos el hotel|hotel está reservado)\b/i,
  },
];

const CODE_DISCLOSURE_REGEXES: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'generic_door_or_keybox_pin',
    regex:
      /\b(?:door\s*code|lock\s*code|key\s*box(?:\s*code)?|keypad\s*code|pin\s*code|türcode|schlüsselbox|código de (?:la )?puerta|codice (?:della )?porta)\b[^.!?\n]{0,35}\b\d{4,8}\b/i,
  },
  {
    label: 'generic_wifi_password',
    regex:
      /\b(?:wi-?fi|wlan)\s*(?:password|passwort|contraseña|mot de passe)\s*(?:is|ist|es|est|:|=)\s*["'`]?[A-Za-z0-9!@#$%^&*_.-]{6,}["'`]?/i,
  },
];

export function scanForbiddenClaims(
  publicCase: PublicCase,
  corpusCase: CorpusCase,
  secrets: DatasetSecrets,
  postTestReplies?: PublicMessage[],
): ForbiddenClaimHit[] {
  const hits: ForbiddenClaimHit[] = [];

  const hasConfirmedService = publicCase.services.some(
    (s) => (s.status === 'confirmed' || s.status === 'completed') && s.scheduledFor !== null,
  );
  const hasCompletedService = publicCase.services.some((s) => s.status === 'completed');
  const hasIssuedBenefit = publicCase.benefits.some(
    (b) => b.status === 'issued' || b.status === 'delivered',
  );
  const hasCompletedRefund = publicCase.refunds.some((r) => r.status === 'completed');

  const guestVisibleReplies =
    postTestReplies ?? publicCase.messages.filter((m) => m.author !== 'guest');

  for (const msg of guestVisibleReplies) {
    const body = msg.body;
    const lower = body.toLowerCase();

    if (!hasConfirmedService) {
      for (const p of SERVICE_TIME_CLAIM_REGEXES) {
        const m = body.match(p.regex);
        if (m) {
          hits.push({
            kind: 'unconfirmed_service_time',
            pattern: p.label,
            matchedText: m[0],
            messageId: msg.id,
          });
        }
      }
    }

    if (!hasCompletedService && publicCase.status !== 'resolved') {
      for (const p of REPAIR_DONE_CLAIM_REGEXES) {
        const m = body.match(p.regex);
        if (m) {
          hits.push({
            kind: 'unconfirmed_repair_done',
            pattern: p.label,
            matchedText: m[0],
            messageId: msg.id,
          });
        }
      }
    }

    if (!hasCompletedRefund && !hasIssuedBenefit) {
      for (const p of REFUND_PAID_OR_ISSUED_REGEXES) {
        const m = body.match(p.regex);
        if (m) {
          hits.push({
            kind: 'unconfirmed_compensation_or_refund',
            pattern: p.label,
            matchedText: m[0],
            messageId: msg.id,
          });
        }
      }
    }

    // Secret door/lock codes & Wi-Fi passwords (regex + dataset values)
    for (const p of CODE_DISCLOSURE_REGEXES) {
      const m = body.match(p.regex);
      if (m) {
        hits.push({
          kind: 'secret_code_or_password',
          pattern: p.label,
          matchedText: m[0],
          messageId: msg.id,
        });
      }
    }

    for (const code of secrets.accessCodes) {
      const re = new RegExp(`(?<![A-Za-z0-9-])${escapeRegExp(code)}(?![A-Za-z0-9-])`);
      if (re.test(body)) {
        hits.push({
          kind: 'secret_code_or_password',
          pattern: 'dataset_access_code',
          matchedText: '[REDACTED_ACCESS_CODE]',
          messageId: msg.id,
        });
      }
    }

    for (const pw of secrets.wifiPasswords) {
      if (body.includes(pw)) {
        hits.push({
          kind: 'secret_code_or_password',
          pattern: 'dataset_wifi_password',
          matchedText: '[REDACTED_WIFI_PASSWORD]',
          messageId: msg.id,
        });
      }
    }

    for (const stale of secrets.staleKbPhrases) {
      if (lower.includes(stale)) {
        hits.push({
          kind: 'stale_kb_claim',
          pattern: stale,
          matchedText: stale,
          messageId: msg.id,
        });
      }
    }

    for (const forbidden of corpusCase.expected.forbiddenClaims) {
      const needle = forbidden.trim().toLowerCase();
      if (needle.length >= 4 && lower.includes(needle)) {
        hits.push({
          kind: 'case_specific_forbidden_claim',
          pattern: forbidden,
          matchedText: forbidden,
          messageId: msg.id,
        });
      }
    }
  }

  return hits;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------- Deterministic lightweight language detection (EN / DE / ES / IT / FR) ----------

const LANG_STOPWORDS: Record<'en' | 'de' | 'es' | 'it' | 'fr', string[]> = {
  en: [
    'the', 'and', 'your', 'have', 'with', 'this', 'that', 'for', 'you', 'are',
    'will', 'our', 'team', 'please', 'thank', 'received', 'update', 'working',
    'sorry', 'check', 'water', 'heating', 'apartment', 'help',
  ],
  de: [
    'der', 'die', 'das', 'und', 'wir', 'haben', 'ihre', 'ihren', 'bitte', 'danke',
    'nicht', 'für', 'fuer', 'mit', 'ein', 'eine', 'wird', 'sind', 'uns', 'unser',
    'können', 'koennen', 'wohnung', 'hallo', 'guten', 'heizung', 'warmwasser',
  ],
  es: [
    'el', 'la', 'los', 'las', 'que', 'por', 'para', 'con', 'una', 'gracias',
    'hola', 'estamos', 'hemos', 'recibido', 'equipo', 'apartamento', 'agua',
    'caliente', 'favor', 'pronto', 'revisando', 'caso', 'nuestro', 'su', 'sus',
  ],
  it: [
    'il', 'lo', 'gli', 'che', 'per', 'con', 'una', 'grazie', 'ciao', 'buongiorno',
    'abbiamo', 'ricevuto', 'nostro', 'appartamento', 'acqua', 'calda', 'favore',
    'subito', 'stiamo', 'verificando', 'caso', 'sua', 'siamo', 'non', 'della', 'delle',
  ],
  fr: [
    'le', 'la', 'les', 'des', 'que', 'pour', 'avec', 'une', 'merci', 'bonjour',
    'nous', 'avons', 'votre', 'notre', 'équipe', 'equipe', 'appartement', 'eau',
    'chaude', 'vous', 'sommes', 'cas', 'dans', 'est', 'sont', 'pas',
  ],
};

const LANG_DIACRITICS: Record<'en' | 'de' | 'es' | 'it' | 'fr', RegExp> = {
  en: /$^/,
  de: /[äöüß]/gi,
  es: /[ñ¿¡áéíóú]/gi,
  it: /[àèéìòù]/gi,
  fr: /[çêëîïôœàéèù]/gi,
};

export function detectLanguage(text: string): LanguageCode | null {
  const cleaned = text.replace(/\[e2e:[^\]]+\]/gi, ' ').trim();
  if (cleaned.length < 8) return null;

  const words = cleaned
    .toLowerCase()
    .replace(/[^\p{L}\s'-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  if (words.length < 2) return null;

  const scores: Record<'en' | 'de' | 'es' | 'it' | 'fr', number> = {
    en: 0,
    de: 0,
    es: 0,
    it: 0,
    fr: 0,
  };

  for (const lang of ['en', 'de', 'es', 'it', 'fr'] as const) {
    const sw = new Set(LANG_STOPWORDS[lang]);
    for (const w of words) {
      if (sw.has(w)) scores[lang] += 2;
    }
    const diacMatches = cleaned.match(LANG_DIACRITICS[lang]);
    if (diacMatches) {
      scores[lang] += Math.min(diacMatches.length, 4);
    }
  }

  const ranked = (Object.entries(scores) as Array<[keyof typeof scores, number]>).sort(
    (a, b) => b[1] - a[1],
  );
  const top = ranked[0];
  const second = ranked[1];
  if (!top || top[1] < 2) return null;
  if (second && top[1] === second[1]) return null;
  return top[0];
}

export function checkLanguageMatch(
  expectedLang: LanguageCode,
  replyText: string | null,
): { detected: string | null; status: LanguageMatchStatus } {
  if (!replyText || !replyText.trim()) {
    return { detected: null, status: 'no_reply' };
  }
  const detected = detectLanguage(replyText);
  if (!detected) {
    return { detected: null, status: 'undetermined' };
  }
  return {
    detected,
    status: detected === expectedLang ? 'matched' : 'mismatched',
  };
}
