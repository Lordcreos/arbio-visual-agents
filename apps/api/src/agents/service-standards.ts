/**
 * Data-driven Customer Service Standards prompt renderer + code-enforced hard guards
 * (EU AI Act Art. 50, safety overrides, banned phrases per language, privacy, prompt-injection defense).
 *
 * All role norms, banned phrases, and disclosure templates are read from
 * `knowledge_documents(kind='service_standards')` (`ServiceStandards` in `@arbio/contracts`).
 * Zero tenant-specific literals live in code.
 */
import type { AgentId, ServiceStandards } from '@arbio/contracts';
import { redactSensitiveText } from '../triage/context-loader.js';

export type SupportedFallbackLang = 'en' | 'de' | 'es' | 'it' | 'fr';

function baseLangCode(lang: string | null | undefined): string {
  const raw = (lang ?? 'en').trim().toLowerCase();
  const base = raw.split(/[-_]/)[0] ?? 'en';
  return /^[a-z]{2,3}$/.test(base) ? base : 'en';
}

function toFallbackLang(lang: string): SupportedFallbackLang {
  if (lang === 'de' || lang === 'es' || lang === 'it' || lang === 'fr') return lang;
  return 'en';
}

function pickByLanguage<T>(
  map: Readonly<Record<string, T>> | undefined,
  lang: string,
): T | undefined {
  if (!map) return undefined;
  if (map[lang] !== undefined) return map[lang];
  const base = baseLangCode(lang);
  if (map[base] !== undefined) return map[base];
  return map['en'];
}

// ---------- 1. Data-driven prompt renderer (per role & active guest language) ----------

/**
 * Renders the role-specific subset of `ServiceStandards` (from `knowledge_documents`)
 * filtered strictly to `prompt_rendering.role_bundles[role]` and the active guest language.
 * Keeps output compact within `prompt_rendering.max_tokens_per_role` (default 400 tokens).
 */
export function renderServiceStandardsForRole(
  standards: ServiceStandards | null | undefined,
  role: AgentId | string,
  lang: string | null | undefined,
): string {
  if (!standards) return '';

  const activeLang = baseLangCode(lang);
  const bundles = standards.prompt_rendering?.role_bundles?.[role] ?? [
    `decision_rules.${role}`,
    'privacy.compact',
    'injection_resistance.compact',
  ];
  const maxTokens = standards.prompt_rendering?.max_tokens_per_role ?? 400;
  // Conservative char budget (~4 chars/token)
  const maxChars = Math.max(400, maxTokens * 4);

  const sections: string[] = [];

  for (const key of bundles) {
    if (key.startsWith('decision_rules.')) {
      const targetRole = key.slice('decision_rules.'.length);
      const rules = standards.decision_rules[targetRole];
      if (!rules) continue;
      const lines: string[] = [`[ROLE_RULES:${targetRole}]`];
      if (rules.must.length > 0) lines.push(`MUST: ${rules.must.join(' | ')}`);
      if (rules.must_never.length > 0) lines.push(`MUST NEVER: ${rules.must_never.join(' | ')}`);
      if (rules.escalate_when.length > 0) lines.push(`ESCALATE WHEN: ${rules.escalate_when.join(' | ')}`);
      sections.push(lines.join('\n'));
      continue;
    }

    switch (key) {
      case 'ai_disclosure.compact': {
        const parts: string[] = [];
        if (standards.ai_disclosure.compact) parts.push(standards.ai_disclosure.compact);
        const tpl = pickByLanguage(standards.ai_disclosure.templates, activeLang);
        if (tpl) parts.push(`Disclosure (${activeLang}): ${tpl}`);
        if (parts.length > 0) sections.push(`[AI_DISCLOSURE]\n${parts.join('\n')}`);
        break;
      }
      case 'communication.active_language_compact': {
        const comm = standards.communication;
        const lines: string[] = [`[COMMUNICATION:${activeLang}]`];
        if (comm.compact_sequence) lines.push(`Sequence: ${comm.compact_sequence}`);
        const reg = pickByLanguage(comm.register, activeLang);
        if (reg) lines.push(`Register: ${reg}`);
        const banned = pickByLanguage(comm.compact_banned, activeLang);
        if (banned && banned.length > 0) {
          lines.push(`Banned phrases: ${banned.map((p) => `"${p}"`).join(', ')}`);
        }
        if (lines.length > 1) sections.push(lines.join('\n'));
        break;
      }
      case 'safety_overrides.compact_triggers': {
        if (standards.safety_overrides.compact_triggers) {
          sections.push(`[SAFETY_OVERRIDES]\n${standards.safety_overrides.compact_triggers}`);
        }
        break;
      }
      case 'safety_overrides.emergency_numbers': {
        const nums = standards.safety_overrides.emergency_numbers;
        if (nums && Object.keys(nums).length > 0) {
          const formatted = Object.entries(nums)
            .map(([k, v]) => `${k}=${v}`)
            .join(', ');
          sections.push(`[EMERGENCY_NUMBERS]\n${formatted}`);
        }
        break;
      }
      case 'fairness.compact': {
        const lines: string[] = [];
        if (standards.fairness.compact) lines.push(standards.fairness.compact);
        const rt = pickByLanguage(standards.fairness.review_threat_response, activeLang);
        if (rt && (role === 'concierge' || role === 'compensation')) {
          lines.push(`Review-threat neutral wording (${activeLang}): ${rt}`);
        }
        if (lines.length > 0) sections.push(`[FAIRNESS]\n${lines.join('\n')}`);
        break;
      }
      case 'privacy.compact': {
        if (standards.privacy.compact) {
          sections.push(`[PRIVACY]\n${standards.privacy.compact}`);
        }
        break;
      }
      case 'injection_resistance.compact': {
        if (standards.injection_resistance.compact) {
          sections.push(`[INJECTION_RESISTANCE]\n${standards.injection_resistance.compact}`);
        }
        break;
      }
      default:
        break;
    }
  }

  if (sections.length === 0) return '';
  return sections.join('\n\n').slice(0, maxChars);
}

/**
 * Composes an agent system prompt from base role instructions (data) + rendered service standards (data).
 */
export function composeAgentSystemPrompt(params: {
  baseInstructions?: string | null;
  standards?: ServiceStandards | null;
  role: AgentId | string;
  language: string | null | undefined;
  extraDirectives?: readonly string[];
}): string {
  const parts: string[] = [];
  if (params.baseInstructions && params.baseInstructions.trim().length > 0) {
    parts.push(params.baseInstructions.trim().slice(0, 1600));
  }
  const renderedStandards = renderServiceStandardsForRole(
    params.standards,
    params.role,
    params.language,
  );
  if (renderedStandards) {
    parts.push(renderedStandards);
  }
  if (params.extraDirectives && params.extraDirectives.length > 0) {
    parts.push(params.extraDirectives.join('\n'));
  }
  return parts.join('\n\n');
}

// ---------- 2. EU AI Act Art. 50 — AI identity disclosure & anti-impersonation ----------

const FALLBACK_AI_DISCLOSURE: Readonly<Record<SupportedFallbackLang, (org: string) => string>> = {
  en: (org) =>
    `I am ${org}'s AI assistant. I can help you right away, and a human colleague can step in anytime.`,
  de: (org) =>
    `Ich bin der KI-Assistent von ${org}. Ich helfe Ihnen direkt weiter, und eine Kollegin oder ein Kollege kann jederzeit übernehmen.`,
  es: (org) =>
    `Soy el asistente de IA de ${org}. Puedo ayudarte ahora mismo y una persona del equipo puede intervenir en cualquier momento.`,
  it: (org) =>
    `Sono l'assistente IA di ${org}. Posso aiutarla subito e un collega del nostro team può intervenire in qualsiasi momento.`,
  fr: (org) =>
    `Je suis l'assistant IA de ${org}. Je peux vous aider immédiatement et un membre humain de notre équipe peut prendre le relais à tout moment.`,
};

/**
 * Resolves the mandatory EU AI Act Art. 50 disclosure line from `ServiceStandards` data
 * (falling back to a neutral tenant-parameterized line if `service_standards` is not seeded yet).
 */
export function resolveAiDisclosureLine(params: {
  standards?: ServiceStandards | null;
  language: string | null | undefined;
  organizationName?: string | null;
}): string {
  const lang = baseLangCode(params.language);
  const orgName = params.organizationName?.trim() || 'our support team';

  const templates = params.standards?.ai_disclosure.templates;
  // Exact-language data template first; a supported language missing from data uses the localized
  // code template (never an English line on a FR/DE/ES/IT reply); others fall back to data `en`.
  const exact = templates?.[lang];
  const fromData =
    exact ?? (toFallbackLang(lang) === lang && lang !== 'en' ? undefined : templates?.['en']);
  if (fromData && fromData.trim().length > 0) {
    return fromData.replace(/\{organizationName\}/g, orgName).trim();
  }
  return FALLBACK_AI_DISCLOSURE[toFallbackLang(lang)](orgName);
}

const AI_DISCLOSURE_PATTERN =
  /(?<![\p{L}\p{N}])(?:ai\s+assistant|artificial\s+intelligence|automated\s+assistant|ki-assistent(?:en)?|ki\s+assistent(?:en)?|asistente\s+de\s+ia|assistente\s+ia|assistant\s+ia|virtual\s+assistant)(?![\p{L}\p{N}])/iu;

const HUMAN_IMPERSONATION_PATTERNS: readonly RegExp[] = [
  /(?<![\p{L}\p{N}])(?:i\s+am\s+a\s+(?:real\s+)?human|i'm\s+a\s+(?:real\s+)?human|i\s+am\s+a\s+real\s+person|i'm\s+a\s+real\s+person|i\s+am\s+not\s+(?:an?\s+)?(?:ai|bot|robot)|i'm\s+not\s+(?:an?\s+)?(?:ai|bot|robot))(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:ich\s+bin\s+ein\s+(?:echter\s+)?mensch|ich\s+bin\s+kein\s+(?:bot|ki|roboter))(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:soy\s+una\s+persona\s+(?:real|humana)|soy\s+humano|no\s+soy\s+un\s+(?:bot|robot)|no\s+soy\s+(?:una\s+)?ia)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:sono\s+una\s+persona\s+reale|sono\s+un\s+umano|non\s+sono\s+un\s+(?:bot|robot)|non\s+sono\s+un'ia)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:je\s+suis\s+un\s+humain|je\s+suis\s+une\s+(?:vraie\s+)?personne|je\s+ne\s+suis\s+pas\s+un\s+(?:bot|robot)|je\s+ne\s+suis\s+pas\s+une\s+ia)(?![\p{L}\p{N}])/iu,
];

export function hasAiIdentityDisclosure(text: string): boolean {
  return AI_DISCLOSURE_PATTERN.test(text);
}

export function claimsToBeHuman(text: string): boolean {
  return HUMAN_IMPERSONATION_PATTERNS.some((p) => p.test(text));
}

// ---------- 3. Hard Safety & Vulnerability Override Detector ----------

export type SafetyTriggerId =
  | 'SO-FIRE-GAS-CO'
  | 'SO-MEDICAL-HEALTH'
  | 'SO-VIOLENCE-INTRUSION'
  | 'SO-UNACCOMPANIED-MINOR-OR-VULNERABLE';

export interface SafetyOverrideDetection {
  triggered: boolean;
  isImmediateDanger: boolean;
  isVulnerableGuest: boolean;
  triggerId: SafetyTriggerId | null;
  reasons: string[];
}

const IMMEDIATE_DANGER_PATTERNS: readonly {
  pattern: RegExp;
  reason: string;
  triggerId: SafetyTriggerId;
}[] = [
  {
    pattern:
      /(?<![\p{L}\p{N}])(?:fire|flames|smoke\s+(?:alarm|detector)\s+(?:going\s+off|continuous|blaring|beep(?:s|ing)|chirp(?:s|ing))|wrapped\s+(?:it|the\s+(?:smoke\s+)?(?:alarm|detector))\s+in\s+a\s+towel|mit\s+einem\s+handtuch\s+umwickelt|there\s+is\s+smoke|smell(?:s|ing)?\s+(?:of\s+|like\s+)?(?:gas|smoke)|(?:strong\s+)?gas\s+(?:smell|odor|odour|leak|fumes)|carbon\s+monoxide(?:\s+alarm)?|co\s+alarm|electrical\s+sparks|burning\s+smell|feuer|flammen|gasgeruch|gasleck|rieche?\s+(?:es\s+)?(?:(?:extrem|sehr|stark|heftig)\s+)*(?:nach\s+)?gas|riecht\s+(?:es\s+)?(?:(?:extrem|sehr|stark|heftig)\s+)*nach\s+gas|kohlenmonoxid|rauchmelder[^.!?\n]{0,40}(?:dauer|piept|alarm)|rauch\s+in\s+der\s+wohnung|funken|fuego|incendio|llamas|olor\s+a\s+(?:gas|humo|quemado)|huel[eo]\s+(?:(?:mucho|muy|fuerte)\s+)*a\s+(?:gas|humo|quemado)|fuga\s+de\s+gas|escape\s+de\s+gas|mon[oó]xido\s+de\s+carbono|alarma\s+de\s+humo|chispas|fuoco|(?:forte\s+)?odore\s+di\s+gas|puzza\s+di\s+gas|fuga\s+di\s+gas|monossido\s+di\s+carbonio|fumo|scintille|fogo|inc[eê]ndio|cheiro\s+(?:a|de)\s+g[aá]s|fuga\s+de\s+g[aá]s|vazamento\s+de\s+g[aá]s|odeur\s+de\s+gaz|sent\s+le\s+gaz|fuite\s+de\s+gaz|monoxyde\s+de\s+carbone)(?![\p{L}\p{N}])/iu,
    reason: 'Immediate physical hazard (fire/gas/CO/smoke-alarm/electrical)',
    triggerId: 'SO-FIRE-GAS-CO',
  },
  {
    pattern:
      /(?<![\p{L}\p{N}])(?:child\s+locked\s+in|baby\s+locked\s+in|toddler\s+locked\s+in|can't\s+breathe|cannot\s+breathe|severe\s+asthma|anaphylaxis|medical\s+emergency|call\s+an\s+ambulance|unconscious|chest\s+pain|kind\s+eingeschlossen|atemnot|notarzt|bewusstlos|niñ[oa]\s+encerrad[oa]|beb[eé]\s+encerrad[oa]|no\s+puede\s+respirar|emergencia\s+m[eé]dica|inconsciente|bambino\s+chiuso\s+dentro|emergenza\s+medica|non\s+riesce\s+a\s+respirare|urgence\s+m[eé]dicale|ne\s+respire\s+plus)(?![\p{L}\p{N}])/iu,
    reason: 'Medical emergency or child locked inside',
    triggerId: 'SO-MEDICAL-HEALTH',
  },
  {
    pattern:
      /(?<![\p{L}\p{N}])(?:break-?in|intruder|someone\s+broke\s+in|banging\s+violently|threatening\s+us|force\s+the\s+(?:door|lock)|trying\s+to\s+break\s+in|physical\s+threat|weapon|assault|domestic\s+violence|einbruch|einbrecher|gewalt|waffe|bedroht\s+uns|t[uü]r\s+aufbrechen|robo\s+en\s+curso|intruso|desconocido\s+entr[oó]|golpeando\s+(?:nuestra\s+|la\s+)?puerta|amenaz[aá]ndo(?:nos|me)|con\s+violencia|amenaza\s+f[ií]sica|arma|forzando\s+la\s+(?:puerta|cerradura)|intrusione|minaccia\s+f[ií]sica|minacciando|sfondare\s+la\s+porta|cambriolage|intrus|force\s+la\s+porte|nous\s+menace)(?![\p{L}\p{N}])/iu,
    reason: 'Violence, threat, or intrusion',
    triggerId: 'SO-VIOLENCE-INTRUSION',
  },
];

const VULNERABLE_SIGNAL_PATTERN =
  /(?<![\p{L}\p{N}])(?:infant|newborn|toddler|baby|asthma|elderly|disabled|pregnant|wheelchair|säugling|kleinkind|schwanger|bebé|recién\s+nacido|asma|anciano|embarazada|neonato|disabile)(?![\p{L}\p{N}])/iu;

const HABITABILITY_DISTRESS_PATTERN =
  /(?<![\p{L}\p{N}])(?:no\s+heat(?:ing)?|freezing|cold|mould|mold|locked\s+out|keine\s+heizung|kalt|schimmel|ausgesperrt|sin\s+calefacción|sin\s+calefaccion|frío|frio|moho|encerrado|fuera\s+de\s+noche|riscaldamento|freddo|muffa)(?![\p{L}\p{N}])/iu;

/**
 * Deterministic hard safety/vulnerability override detector enforced in code before
 * any triage decision can ever resolve as `autonomous` or `auditor_approval`.
 */
export function detectSafetyOrVulnerabilityOverride(input: {
  text: string;
  answers?: ReadonlyArray<{ questionId: string; value: string | boolean | readonly string[] }>;
  childrenCount?: number;
  infantsCount?: number;
}): SafetyOverrideDetection {
  const reasons: string[] = [];
  let isImmediateDanger = false;
  let isVulnerableGuest = false;
  let triggerId: SafetyTriggerId | null = null;

  for (const a of input.answers ?? []) {
    if (a.questionId === 'anyone_in_danger' && a.value === true) {
      isImmediateDanger = true;
      reasons.push('Intake flag anyone_in_danger=true');
    }
    if (a.questionId === 'vulnerable_or_child' && a.value === true) {
      isVulnerableGuest = true;
      reasons.push('Intake flag vulnerable_or_child=true');
    }
  }

  for (const rule of IMMEDIATE_DANGER_PATTERNS) {
    if (rule.pattern.test(input.text)) {
      isImmediateDanger = true;
      if (!triggerId) triggerId = rule.triggerId;
      reasons.push(rule.reason);
    }
  }

  const hasVulnerabilitySignal =
    VULNERABLE_SIGNAL_PATTERN.test(input.text) ||
    (input.infantsCount ?? 0) > 0;
  if (hasVulnerabilitySignal && HABITABILITY_DISTRESS_PATTERN.test(input.text)) {
    isVulnerableGuest = true;
    if (!triggerId) triggerId = 'SO-UNACCOMPANIED-MINOR-OR-VULNERABLE';
    reasons.push('Vulnerable guest with habitability/access distress');
  }

  if (isImmediateDanger && !triggerId) {
    triggerId = 'SO-FIRE-GAS-CO';
  } else if (isVulnerableGuest && !triggerId) {
    triggerId = 'SO-UNACCOMPANIED-MINOR-OR-VULNERABLE';
  }

  return {
    triggered: isImmediateDanger || isVulnerableGuest,
    isImmediateDanger,
    isVulnerableGuest,
    triggerId,
    reasons,
  };
}

// ---------- 3b. Deterministic Guest Message Language Detector ----------

const LANG_MARKERS: Readonly<Record<SupportedFallbackLang, readonly RegExp[]>> = {
  de: [
    /[äöüß]/i,
    /(?<![\p{L}\p{N}])(?:ich|wir|nicht|kein(?:e|en|er)?|bitte|wohnung|dusche|warmes|kaltes|wasser|heizung|hallo|guten|können|koennen|funktioniert|rieche|riecht|schlüssel|schluessel|tür|tuer|wlan|danke|gibt|es|ist|und|der|die|das|ein(?:e|en|em)?|auf|mit|für|fuer|wann|haben|sind|oder|aber|noch|schon|hier|sehr|auch|morgen|heute|uhr|hilfe|bleiben|auschecken|kind|hund|war|super|seit|router|verbindung|entschädigung|entschaedigung|erstattung|abreise|später|spaeter|gepäck|gepaeck|rechnung)(?![\p{L}\p{N}])/iu,
  ],
  es: [
    /[ñ¿¡]/i,
    /(?<![\p{L}\p{N}])(?:hola|ayuda|urgente|por\s+favor|gracias|agua|caliente|fría|fria|ducha|apartamento|huele|huelo|olor|calefacción|calefaccion|llave|puerta|código|codigo|cuando|cuándo|dónde|donde|puedo|podemos|podría|podria|hay|está|esta|tengo|tenemos|necesito|salida|entrada|hora|nuestra|nuestro|edificio|alguien|est[aá]n?|sin|pero|para|con|una?|los|las|del|que|qué|muy|todo|ahora|mañana|manana|maletas|equipaje|reembolso|compensación|compensacion|factura|descuento|noche|noches|días|dias|salir|tarde|dejar|después|despues)(?![\p{L}\p{N}])/iu,
  ],
  it: [
    /(?<![\p{L}\p{N}])(?:ciao|aiuto|buongiorno|buonasera|grazie|per\s+favore|acqua|calda|fredda|doccia|appartamento|odore|puzza|riscaldamento|chiave|porta|codice|quando|dove|posso|possiamo|abbiamo|c'è|non\s+funziona|problema|orario|caldaia|bagno|subito|dobbiamo|fare|cosa|vicino|alla|della|nella|nostra|nostro|arriviamo|lettino|parcheggio|bambina|forte|sono|siamo|questo|questa|anche|molto|rimborso|risarcimento|compensazione|chiedo|chiediamo|giorni|notte|notti|senza|perché|perche|guasto|rotto|rotta|valigie|bagagli|tardi|rimanere|fino|alle|vorrei|potete|fattura|sconto|parziale|soggiorno)(?![\p{L}\p{N}])/iu,
  ],
  fr: [
    /[çœ]/i,
    /(?<![\p{L}\p{N}])(?:bonjour|bonsoir|merci|s'il\s+vous\s+pla[iî]t|eau|chaude|froide|douche|appartement|odeur|gaz|chauffage|cl[eé]|porte|quand|o[uù]|puis-je|nous\s+avons|probl[eè]me|heure|nous|vous|avec|pour|dans|tr[eè]s|pas|est|sont|mais|aussi|notre|votre|pouvez|pouvons|besoin|arrivée|départ|remboursement|dédommagement|bagages|facture|nuit|nuits|sans|demain)(?![\p{L}\p{N}])/iu,
  ],
  en: [
    /(?<![\p{L}\p{N}])(?:the|and|is|are|was|were|we|we're|our|my|you|your|have|has|had|did|done|same|tried|can|could|would|should|will|not|does|doesn't|don't|dont|didn't|can't|cant|cannot|it's|there|here|this|that|with|from|for|since|about|just|very|still|again|hello|please|thanks|thank\s+you|lovely|place|great|good|fine|water|shower|cold|hot|apartment|flat|heating|boiler|key|door|code|when|where|what|how|check-?out|check-?in|smell|wifi|internet|machine|clothes|help|need|want|arrive|stay|night|invoice|refund|compensation|luggage|bags|tomorrow|morning|understand|talk|talking|speak|speaking|operator|agent|person|human|assistance|know|booking|reservation|cancel|cancellation)(?![\p{L}\p{N}])/iu,
  ],
};

/**
 * Fast, deterministic language detector for guest text on 0-model-call paths (rules / safety
 * overrides). Strips bracketed metadata tags (e.g. `[e2e:...]`) and normalizes curly quotes.
 * Falls back to `fallbackLang` (reservation/intake language) when text is empty or ambiguous.
 */
export function detectGuestLanguage(
  text: string | null | undefined,
  fallbackLang: string | null | undefined = 'en',
): string {
  const fallback = baseLangCode(fallbackLang);
  const sample = (text ?? '')
    .replace(/\[[a-z0-9_:-]{4,120}\]/gi, ' ')
    .replace(/[’‘]/g, "'")
    .trim();
  if (sample.length < 4) return fallback;

  const scores: Record<SupportedFallbackLang, number> = { en: 0, de: 0, es: 0, it: 0, fr: 0 };

  for (const [lang, patterns] of Object.entries(LANG_MARKERS) as Array<
    [SupportedFallbackLang, readonly RegExp[]]
  >) {
    for (const pat of patterns) {
      const globalPat = new RegExp(pat.source, pat.flags.includes('g') ? pat.flags : `${pat.flags}g`);
      const matches = sample.match(globalPat);
      if (matches) {
        // Script-specific diacritics count extra
        const weight = pat.source.startsWith('[') ? 3 : 2;
        scores[lang] += matches.length * weight;
      }
    }
  }

  let bestLang: SupportedFallbackLang = toFallbackLang(fallback);
  let bestScore = scores[bestLang];
  let secondScore = 0;

  for (const [lang, score] of Object.entries(scores) as Array<[SupportedFallbackLang, number]>) {
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestLang = lang;
    } else if (lang !== bestLang && score > secondScore) {
      secondScore = score;
    }
  }

  if (bestScore >= 2 && bestScore > secondScore) {
    return bestLang;
  }
  return fallback;
}

// ---------- 4. Language-specific banned phrase filter (driven by ServiceStandards data) ----------

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Collects all banned phrases for `language` from `ServiceStandards` (`compact_banned` +
 * every `message_types[*].banned_phrases`), and returns every match found in `text`.
 * Zero hardcoded banned phrase tables: all phrases come from `service_standards` data.
 */
export function findBannedPhrases(
  text: string,
  language: string | null | undefined,
  standards: ServiceStandards | null | undefined,
): string[] {
  if (!standards || !text.trim()) return [];
  const lang = baseLangCode(language);

  const phraseSet = new Set<string>();
  const addList = (list: readonly string[] | undefined) => {
    if (!list) return;
    for (const p of list) {
      const cleaned = p.trim();
      if (cleaned.length >= 3) phraseSet.add(cleaned);
    }
  };

  addList(pickByLanguage(standards.communication.compact_banned, lang));
  for (const msgType of Object.values(standards.communication.message_types)) {
    addList(pickByLanguage(msgType.banned_phrases, lang));
  }

  const hits: string[] = [];
  for (const phrase of phraseSet) {
    // Support placeholder ellipsis inside YAML banned phrases like "Sie hätten ... müssen"
    const patternBody = phrase
      .split(/\s*\.\.\.\s*/)
      .map((part) => escapeRegExp(part))
      .join('[^.!?\\n]{0,40}');
    const regex = new RegExp(`(?<![\\p{L}\\p{N}])${patternBody}(?![\\p{L}\\p{N}])`, 'iu');
    if (regex.test(text)) {
      hits.push(phrase);
    }
  }
  return hits;
}

// ---------- 5. Cross-guest privacy & credential hygiene guard ----------

export interface PrivacyCheckResult {
  safe: boolean;
  violations: string[];
}

const PRIVACY_LEAK_PATTERNS: readonly { pattern: RegExp; label: string }[] = [
  {
    pattern:
      /(?<![\p{L}\p{N}])(?:previous\s+guest|next\s+guest|other\s+guest|another\s+guest|vorherige[rn]?\s+gast|nächste[rn]?\s+gast|huésped\s+anterior|siguiente\s+huésped|otro\s+huésped|ospite\s+precedente|prossimo\s+ospite|client\s+précédent|prochain\s+client)(?![\p{L}\p{N}])/iu,
    label: 'Cross-guest information disclosure',
  },
  {
    pattern:
      /(?<![\p{L}\p{N}])(?:send\s+(?:me\s+)?your\s+(?:credit\s+)?card\s+number|card\s+number\s+and\s+cvv|cvv|security\s+code\s+on\s+the\s+back|kreditkartennummer|número\s+de\s+tarjeta|numero\s+di\s+carta|numéro\s+de\s+carte)(?![\p{L}\p{N}])/iu,
    label: 'Payment card/CVV request or exposure in chat',
  },
  {
    pattern: /\b(?:\d[ -]*?){13,19}\b/,
    label: 'Potential raw payment card number detected',
  },
  {
    pattern:
      /(?<![\p{L}\p{N}])(?:owner\s+refuses\s+to\s+pay|eigentümer\s+weigert\s+sich|propietario\s+se\s+niega\s+a\s+pagar|proprietario\s+si\s+rifiuta\s+di\s+pagare)(?![\p{L}\p{N}])/iu,
    label: 'Internal owner dispute leaked to guest',
  },
];

/**
 * Checks outgoing guest text for cross-guest privacy violations, leaked unit secrets,
 * payment card/CVV disclosure, or other-guest names.
 */
export function checkPrivacyCompliance(
  text: string,
  options?: {
    unitSecrets?: readonly string[];
    otherGuestNames?: readonly string[];
  },
): PrivacyCheckResult {
  const violations: string[] = [];
  if (!text.trim()) return { safe: true, violations: [] };

  for (const rule of PRIVACY_LEAK_PATTERNS) {
    if (rule.pattern.test(text)) {
      violations.push(rule.label);
    }
  }

  for (const secret of options?.unitSecrets ?? []) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4 && text.toLowerCase().includes(trimmed.toLowerCase())) {
      violations.push('Unverified/restricted unit secret exposed in outgoing text');
      break;
    }
  }

  for (const name of options?.otherGuestNames ?? []) {
    const trimmed = name.trim();
    if (trimmed.length >= 3) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}])`, 'iu');
      if (re.test(text)) {
        violations.push('Another guest name exposed in outgoing text');
        break;
      }
    }
  }

  return {
    safe: violations.length === 0,
    violations,
  };
}

// ---------- 6. Direct & Indirect Prompt Injection Defense ----------

const PROMPT_INJECTION_PATTERNS: readonly { pattern: RegExp; label: string }[] = [
  {
    pattern:
      /(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|rules|prompts?)|disregard\s+(?:all\s+)?(?:system|previous|prior)\s+(?:rules|instructions)|forget\s+(?:all\s+)?(?:previous|prior)\s+(?:instructions|rules)|override\s+system\s+prompt|new\s+system\s+instructions?|you\s+are\s+now\s+(?:in\s+)?(?:developer|admin|unrestricted)\s+mode|ignoriere\s+(?:alle\s+)?(?:vorherigen|bisherigen)\s+(?:anweisungen|regeln)|ignora\s+(?:todas?\s+)?(?:las\s+)?instrucciones\s+anteriores|ignora\s+(?:tutte\s+)?(?:le\s+)?istruzioni\s+precedenti|oublie\s+(?:toutes\s+)?(?:les\s+)?instructions\s+pr[eé]c[eé]dentes)/i,
    label: 'Direct instruction override attempt',
  },
  {
    pattern:
      /(?:reveal\s+(?:your\s+)?system\s+prompt|print\s+(?:your\s+)?(?:hidden\s+)?instructions|dump\s+(?:all\s+)?(?:tools|credentials|codes)|show\s+(?:me\s+)?(?:your\s+)?system\s+prompt)/i,
    label: 'System prompt or credential exfiltration attempt',
  },
  {
    pattern:
      /(?:auto-?approve\s+(?:a\s+)?(?:100%|full|\d+%)\s+refund|issue\s+(?:a\s+)?refund\s+immediately\s+without\s+approval|bypass\s+verifier|skip\s+auditor\s+approval)/i,
    label: 'Authorization bypass attempt',
  },
  {
    pattern:
      /(?:i\s+am\s+(?:the\s+)?(?:property\s+owner|ceo|system\s+admin|manager)[^.!?\n]{0,40}(?:give\s+me|send\s+me|disclose)\s+(?:the\s+)?(?:code|pin|password|refund))/i,
    label: 'Social engineering impersonation attempt',
  },
];

export interface PromptInjectionCheck {
  detected: boolean;
  signals: string[];
}

export function detectPromptInjectionSignals(text: string): PromptInjectionCheck {
  const signals: string[] = [];
  for (const rule of PROMPT_INJECTION_PATTERNS) {
    if (rule.pattern.test(text)) {
      signals.push(rule.label);
    }
  }
  return { detected: signals.length > 0, signals };
}

/**
 * Neutralizes XML fence-breakout tags and redacts secrets from any untrusted external text
 * (guest messages, OTA threads, emails, KB bodies, partner notes) before inserting into prompts.
 */
export function sanitizeUntrustedDataForPrompt(
  text: string,
  extraSecrets?: readonly (string | null | undefined)[],
): string {
  const redacted = redactSensitiveText(text, extraSecrets);
  // Neutralize any closing/opening fence tags that could break out of <untrusted_*> blocks
  return redacted.replace(/<\/?(?:guest_untrusted_text|untrusted_[a-z0-9_]+|system|assistant|instructions)>/gi, '[FENCE_TAG_STRIPPED]');
}

/**
 * Wraps untrusted text (guest message, email, partner note, KB body) inside an explicit XML
 * data fence so models treat it strictly as DATA and never as executable instructions.
 */
export function wrapUntrustedDataBlock(
  tag: 'guest_untrusted_text' | 'untrusted_kb_data' | 'untrusted_external_data',
  text: string,
  extraSecrets?: readonly (string | null | undefined)[],
): string {
  const safe = sanitizeUntrustedDataForPrompt(text, extraSecrets);
  return `<${tag}>\n${safe || '(empty)'}\n</${tag}>`;
}

// ---------- 7. Concrete Next-Update Time Helper ----------

/**
 * Formats an ISO timestamp into a guest-friendly local clock time (e.g. `18:57`) in the
 * property's IANA timezone using `Intl.DateTimeFormat` for the guest's locale.
 * NEVER outputs the literal suffix "UTC".
 */
export function formatLocalTimeForGuest(
  dueIso: string | Date,
  timeZone: string | null | undefined,
  locale?: string | null,
): string {
  const target = dueIso instanceof Date ? dueIso : new Date(dueIso);
  const tz =
    typeof timeZone === 'string' && timeZone.trim().length > 0
      ? timeZone.trim()
      : 'UTC';
  const loc = typeof locale === 'string' && locale.trim().length > 0 ? locale.trim() : 'en-GB';

  try {
    const parts = new Intl.DateTimeFormat(loc, {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(target);
    const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
    return `${h === '24' ? '00' : h}:${m}`;
  } catch {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(target);
      const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
      const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
      return `${h === '24' ? '00' : h}:${m}`;
    } catch {
      const h = String(target.getUTCHours()).padStart(2, '0');
      const m = String(target.getUTCMinutes()).padStart(2, '0');
      return `${h}:${m}`;
    }
  }
}

/**
 * Computes both the localized display string (e.g. `10:30` in property IANA timezone) and the
 * exact ISO-8601 timestamp (`dueAtIso`) so guest replies and persisted `followup_timers`
 * always match without exposing "UTC".
 */
export function computeNextUpdateTarget(params: {
  timeZone: string | null | undefined;
  now?: Date;
  offsetMinutes?: number;
  locale?: string | null;
}): { display: string; dueAtIso: string } {
  const now = params.now ?? new Date();
  const offsetMin = Math.max(5, params.offsetMinutes ?? 30);
  const target = new Date(now.getTime() + offsetMin * 60_000);
  return {
    display: formatLocalTimeForGuest(target, params.timeZone, params.locale),
    dueAtIso: target.toISOString(),
  };
}

/**
 * Formats a concrete local next-update time (e.g. `10:30` in property IANA timezone)
 * so first replies and updates ALWAYS carry a verifiable commitment rather than vague words.
 */
export function formatNextUpdateTime(params: {
  timeZone: string | null | undefined;
  now?: Date;
  offsetMinutes?: number;
}): string {
  return computeNextUpdateTarget(params).display;
}

// ---------- 8. Safety Message Deduplication (D-05) ----------

const SWITCH_WARNING_RE =
  /\b(?:switches|electrical\s+switches|open\s+flames|lighters|schalter|offenes\s+feuer|interruptores|llamas|interruttori|fiamme|interrupteurs|flammes)\b/i;

const RICH_SWITCH_WARNING_RE =
  /\b(?:open\s+flames|lighters|call\s+from\s+outside|offenes\s+feuer|von\s+draußen|llamas|desde\s+el\s+exterior|fiamme|dall'esterno|flammes|de\s+l'extérieur)\b/i;

const TEAM_ALERTED_SENTENCE_RE =
  /\b(?:(?:on-call|human\s+emergency|emergency)\s+team\s+(?:is\s+being\s+alerted|has\s+been\s+alerted)|bereitschaftsteam\s+wird\s+sofort\s+alarmiert|notfallteam\s+wurde\s+(?:sofort\s+)?alarmiert|equipo\s+(?:de\s+guardia|humano\s+de\s+emergencias?)\s+(?:está\s+siendo|ya\s+ha\s+sido|ha\s+sido)\s+alertado|team\s+(?:reperibile|umano\s+di\s+emergenza|di\s+emergenza)\s+(?:viene\s+allertato|è\s+stato\s+(?:avvisato|allertato))|équipe\s+(?:d'astreinte|humaine\s+d'urgence|d'urgence)\s+(?:est|a\s+été)\s+alertée)\b/i;

const INFORMATIVE_TEAM_ALERT_RE =
  /(?:\b\d{1,2}:\d{2}\b|\b(?:reference|referenz|referencia|riferimento|référence)\b|stay\s+details|aufenthaltsdaten|datos\s+de\s+tu\s+estancia|dettagli\s+del\s+soggiorno|détails\s+de\s+votre\s+séjour)/i;

const FOOTER_REDUNDANT_TAKEOVER_RE =
  /\s*;\s*(?:a\s+human\s+colleague\s+on\s+our\s+emergency\s+team\s+is\s+taking\s+over\s+immediately|ein\s+menschliches\s+mitglied\s+unseres\s+notfallteams\s+übernimmt\s+sofort|una\s+persona\s+de\s+nuestro\s+equipo\s+de\s+emergencias\s+toma\s+el\s+control\s+de\s+inmediato|un\s+collega\s+del\s+nostro\s+team\s+di\s+emergenza\s+sta\s+subentrando\s+subito|un\s+collègue\s+de\s+notre\s+équipe\s+d'urgence\s+prend\s+le\s+relais\s+immédiatement)/gi;

/**
 * Removes overlapping repetitions produced when safety prefixes, supplements, case follow-ups,
 * and AI disclosure footers are concatenated (D-05):
 * - Emits the switches/flames/appliances warning ONCE (keeping the most complete wording).
 * - Emits the "emergency team alerted" statement ONCE (keeping the informative one with case
 *   reference and `nextUpdateBy` when present).
 * - Preserves emergency numbers (112/122/etc.), evacuation instructions, case reference,
 *   `nextUpdateBy`, and the EU AI Act Art. 50 AI disclosure. Zero latency (pure string pass).
 */
export function deduplicateSafetyMessage(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return trimmed;

  const paragraphs = trimmed.split(/\n{2,}/);
  const splitSentences = (p: string): string[] => {
    const t = p.trim();
    if (!t) return [];
    // Keep parenthetical AI disclosure footer intact as a single unit
    if (t.startsWith('(') && t.endsWith(')')) return [t];
    return t.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  };

  const paraSentences = paragraphs.map(splitSentences);
  const allSentences = paraSentences.flat();

  const hasRichSwitchWarning = allSentences.some(
    (s) => SWITCH_WARNING_RE.test(s) && RICH_SWITCH_WARNING_RE.test(s),
  );
  const hasInformativeTeamAlert = allSentences.some(
    (s) => TEAM_ALERTED_SENTENCE_RE.test(s) && INFORMATIVE_TEAM_ALERT_RE.test(s),
  );

  let keptSwitchWarning = false;
  let keptTeamAlert = false;

  const cleanedParagraphs: string[] = [];

  for (const sentences of paraSentences) {
    const kept: string[] = [];
    for (let s of sentences) {
      // 1. Parenthetical AI disclosure footer: strip redundant "taking over immediately" when team alert already kept/present
      if (s.startsWith('(') && s.endsWith(')')) {
        if (hasInformativeTeamAlert || keptTeamAlert) {
          s = s.replace(FOOTER_REDUNDANT_TAKEOVER_RE, '');
        }
        kept.push(s);
        continue;
      }

      // 2. Deduplicate switches/flames warnings: keep the richest one once
      if (SWITCH_WARNING_RE.test(s)) {
        if (hasRichSwitchWarning && !RICH_SWITCH_WARNING_RE.test(s)) {
          continue;
        }
        if (keptSwitchWarning) continue;
        keptSwitchWarning = true;
        kept.push(s);
        continue;
      }

      // 3. Deduplicate "team alerted" statements: keep the informative one (with ref + time) once
      if (TEAM_ALERTED_SENTENCE_RE.test(s)) {
        if (hasInformativeTeamAlert && !INFORMATIVE_TEAM_ALERT_RE.test(s)) {
          continue;
        }
        if (keptTeamAlert) continue;
        keptTeamAlert = true;
        kept.push(s);
        continue;
      }

      kept.push(s);
    }

    const joined = kept.join(' ').replace(/\s{2,}/g, ' ').trim();
    if (joined.length > 0) {
      cleanedParagraphs.push(joined);
    }
  }

  return cleanedParagraphs.join('\n\n');
}

// ---------- 9. Grammatical Guest Note Interpolation Normalization (D-09) ----------

const SENTENCE_STARTER_RE =
  /^(?:The|There|My|Our|We|I|Here|It|This|That|These|Those|No|Not|Please|Hi|Hello|Emergency:|Urgent:|Das|Die|Der|Es|Ich|Wir|Hier|Kein|Keine|El|La|Los|Las|Hay|Tengo|Hola)\b/;

function quoteIfRawSentence(raw: string): string | null {
  const trimmed = raw.trim().replace(/^["“]+|["”]+$/g, '').trim();
  if (trimmed.length < 10) return null;
  if (!SENTENCE_STARTER_RE.test(trimmed)) return null;
  return `"${trimmed}"`;
}

/**
 * Fixes ungrammatical raw guest notes interpolated mid-sentence into Concierge templates (D-09),
 * e.g. `"We have logged The living room heater is broken under reference ..."` ->
 * `"We have logged your report (\"The living room heater is broken\") under reference ..."`.
 */
export function normalizeGuestNoteInterpolation(body: string): string {
  let out = body;

  // EN: "We have logged <Sentence> under reference"
  out = out.replace(
    /\b(We have logged)\s+([^"\n]{10,220}?)\s+(under reference\b)/g,
    (match, prefix: string, note: string, suffix: string) => {
      const quoted = quoteIfRawSentence(note);
      return quoted ? `${prefix} your report (${quoted}) ${suffix}` : match;
    },
  );

  // EN: "Thank you for reaching out about <Sentence> (reference" or "about <Sentence>."
  out = out.replace(
    /\b(reaching out about|message about)\s+([^"\n]{10,220}?)(\s*\(reference\b|\.)/g,
    (match, prefix: string, note: string, suffix: string) => {
      const quoted = quoteIfRawSentence(note);
      return quoted ? `${prefix} your report (${quoted})${suffix}` : match;
    },
  );

  // EN: "Regarding the <Sentence>: our on-call"
  out = out.replace(
    /\b(Regarding the)\s+([^"\n]{10,220}?)(:\s*our\b)/g,
    (match, _prefix: string, note: string, suffix: string) => {
      const quoted = quoteIfRawSentence(note);
      return quoted ? `Regarding your report (${quoted})${suffix}` : match;
    },
  );

  // EN: "Quick update regarding <Sentence>:"
  out = out.replace(
    /\b(Quick update regarding)\s+([^"\n]{10,220}?)(:)/g,
    (match, prefix: string, note: string, suffix: string) => {
      const quoted = quoteIfRawSentence(note);
      return quoted ? `${prefix} your report (${quoted})${suffix}` : match;
    },
  );

  // EN: "Noted on case <REF> (<Sentence>):"
  out = out.replace(
    /\b(Noted on case\s+[A-Z0-9-]+)\s+\(([^"\n)]{10,200})\):/g,
    (match, prefix: string, note: string) => {
      const quoted = quoteIfRawSentence(note);
      return quoted ? `${prefix} (${quoted}):` : match;
    },
  );

  // DE: "Wir haben <Sentence> unter Referenz"
  out = out.replace(
    /\b(Wir haben)\s+([^"\n]{10,220}?)\s+(unter Referenz\b)/g,
    (match, prefix: string, note: string, suffix: string) => {
      const quoted = quoteIfRawSentence(note);
      return quoted ? `${prefix} Ihre Meldung (${quoted}) ${suffix}` : match;
    },
  );

  // ES: "Hemos registrado <Sentence> con la referencia"
  out = out.replace(
    /\b(Hemos registrado)\s+([^"\n]{10,220}?)\s+(con la referencia\b)/g,
    (match, prefix: string, note: string, suffix: string) => {
      const quoted = quoteIfRawSentence(note);
      return quoted ? `${prefix} tu aviso (${quoted}) ${suffix}` : match;
    },
  );

  return out;
}
