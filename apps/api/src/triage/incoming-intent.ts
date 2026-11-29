/**
 * Incoming guest message re-evaluation & intent router (PRD §27.5, safety-first).
 *
 * Every incoming guest message (on `POST /reservations/:id/messages` OR
 * `POST /conversations/:id/messages`) runs through:
 *   1. Deterministic safety & vulnerability override FIRST (immediate danger ALWAYS gets
 *      its own urgent safety case / immediate safety response — never swallowed into an
 *      unrelated open compensation, Wi-Fi, or late check-out case).
 *   2. Pure status inquiry detection ("Any update?", "¿Alguna novedad?", "Gibt es ein Update?")
 *      -> links to active open case for immediate real-state reply without opening a duplicate.
 *   3. Topic & intent comparison against existing open cases of the reservation:
 *      - Same topic / contextual follow-up -> links to that open case and queues re-triage
 *        (with `escalateOnly`) whenever new facts, aggravation, failed reset, or urgency appear.
 *      - Distinct topic -> opens a NEW case (with its own triage_jobs sequence=1) linked via
 *        `public.case_links(relation='same_reservation')`.
 *
 * Zero tenant, city, property, or staff literals.
 */
import type { FollowUpEffect, IntakeCategory, ResolutionMode } from '@arbio/contracts';
import {
  detectSafetyOrVulnerabilityOverride,
  type SafetyOverrideDetection,
} from '../agents/service-standards.js';

export type MessageTopic =
  | 'safety'
  | 'pests'
  | 'mould'
  | 'heating_hot_water'
  | 'wifi'
  | 'access_checkin'
  | 'cleaning'
  | 'appliance'
  | 'smoke_chirp'
  | 'noise'
  | 'payments_compensation'
  | 'invoice_billing'
  | 'stay_schedule'
  | 'pets'
  | 'amenities_info'
  | 'human_request'
  | 'general';

export interface OpenCaseSummary {
  id: string;
  reference: string;
  version: number;
  category: IntakeCategory;
  subcategory: string | null;
  caseType: string | null;
  triageMode: ResolutionMode | null;
  initialText: string | null;
}

export type IncomingMessageRoute =
  | {
      action: 'new_safety_case';
      safety: SafetyOverrideDetection;
      inferredCategory: IntakeCategory;
      inferredSubcategory: string | null;
      relatedCaseIds: string[];
    }
  | {
      action: 'status_inquiry';
      targetCase: OpenCaseSummary;
    }
  | {
      action: 'followup_same_case';
      targetCase: OpenCaseSummary;
      effect: FollowUpEffect;
      queueRetriage: boolean;
      safety: SafetyOverrideDetection;
    }
  | {
      action: 'new_case';
      inferredCategory: IntakeCategory;
      inferredSubcategory: string | null;
      relatedCaseIds: string[];
      safety: SafetyOverrideDetection;
    };

/** Strips bracketed test/system correlation tags (e.g. `[e2e:...]`) for clean NLP classification. */
export function stripMetadataTags(text: string): string {
  return text.replace(/\n?\[[a-z0-9_:-]{4,140}\]/gi, '').trim();
}

const STATUS_GREETING_PREFIX =
  /^(?:hi|hello|hey|hallo|hola|ciao|bonjour)(?:\s+(?:there|team|all))?[\s,!:.-]+/iu;

const STATUS_INQUIRY_PATTERN =
  /^\s*(?:any\s+(?:updates?|news)(?:\s+(?:on\s+this|yet|here))?\??|update\??|status\??|what(?:'s| is)\s+the\s+(?:status|update)(?:\s+(?:on\s+this|now))?\??|is\s+there\s+any\s+(?:update|news)(?:\s+(?:on\s+this|yet))?\??|still\s+waiting(?:\s+for\s+(?:an?\s+)?(?:update|reply|answer))?\??|have\s+you\s+heard\s+anything(?:\s+yet)?\??|anything\s+new\??|gibt\s+es\s+(?:schon\s+)?(?:ein\s+)?(?:update|neuigkeiten)\??|irgendwelche\s+neuigkeiten\??|wie\s+ist\s+der\s+stand\??|¿?alguna\s+novedad\??|¿?hay\s+(?:alguna\s+)?(?:novedad|novedades|actualizaci[oó]n)\??|¿?c[oó]mo\s+va\s+(?:el\s+caso|esto)\??|(?:ci\s+sono\s+)?(?:novit[àa]|aggiornamenti)\??|des\s+nouvelles\s*\??)\s*$/iu;

export function isPureStatusInquiryText(text: string): boolean {
  const clean = stripMetadataTags(text).replace(STATUS_GREETING_PREFIX, '').trim();
  if (clean.length === 0 || clean.length > 100) return false;
  return STATUS_INQUIRY_PATTERN.test(clean);
}

const RESOLUTION_CONFIRM_PATTERN =
  /^(?:thanks?,\s*)?(?:it(?:'s| is)\s+(?:working|back|fixed|resolved|fine\s+now)|all\s+(?:good|fixed|resolved)|hot\s+water\s+is\s+back|heating\s+is\s+back|funktioniert\s+wieder|alles\s+wieder\s+gut|ya\s+funciona|todo\s+resuelto|funziona\s+di\s+nuovo|tout\s+fonctionne)\b/iu;

export function isResolutionConfirmationText(text: string): boolean {
  const clean = stripMetadataTags(text);
  if (clean.length === 0 || clean.length > 140) return false;
  return RESOLUTION_CONFIRM_PATTERN.test(clean);
}

const AGGRAVATION_OR_NEW_FACT_PATTERN =
  /\b(?:reset\s+didn't\s+help|goes\s+off\s+again|still\s+cold|still\s+not\s+working|still\s+broken|f\.?28\s+again|getting\s+colder|radiators\s+are\s+(?:cold|getting\s+cold)|runny\s+nose|sick|fever|worse|extended|monday|hotel|relocat|cancel|dispute|lawyer|police|polizei|abmahnung|noch\s+immer\s+kalt|funktioniert\s+immer\s+noch\s+nicht|wieder\s+aus|sigue\s+sin|empeor|nicht\s+viel|handtuch)\b/iu;

const TOPIC_PATTERNS: ReadonlyArray<{
  topic: MessageTopic;
  category: IntakeCategory;
  subcategory: string | null;
  pattern: RegExp;
}> = [
  {
    topic: 'pests',
    category: 'apartment_equipment',
    subcategory: 'pests',
    pattern:
      /(?<![\p{L}\p{N}])(?:bed\s*bugs?|bettwanzen|cimici|chinches|punaises|itchy|red\s+spots|bites|brown\s+bugs|mattress\s+seam|juckt|rote\s+flecken|picaduras|punture)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'mould',
    category: 'apartment_equipment',
    subcategory: 'mould_damp',
    pattern:
      /(?<![\p{L}\p{N}])(?:black\s+mould|black\s+mold|mould|mold|schimmel|muffa|moho|moisissure|asthma|inhaler)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'smoke_chirp',
    category: 'apartment_equipment',
    subcategory: 'safety_device',
    pattern:
      /(?<![\p{L}\p{N}])(?:rauchmelder\s+.*piept|smoke\s+(?:detector|alarm)\s+.*(?:beep|chirp)|piept\s+alle\s+paar|beeping\s+every|chirping)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'heating_hot_water',
    category: 'apartment_equipment',
    subcategory: 'heating_ac',
    pattern:
      /(?<![\p{L}\p{N}])(?:f\.?28|f\.?22|f\.?75|boiler|gastherme|therme|heating|radiators?|hot\s+water|cold\s+shower|freezing\s+water|shower\s+drains?|heizung|warmwasser|kalte\s+dusche|calefacci[oó]n|agua\s+caliente|ducha\s+fr[ií]a|caldera|riscaldamento|acqua\s+calda|doccia\s+fredda|caldaia|chauffage|eau\s+chaude)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'wifi',
    category: 'wifi',
    subcategory: 'connected_no_internet',
    pattern:
      /(?<![\p{L}\p{N}])(?:wi-?fi|wlan|internet|router|modem|broadband|no\s+connection|network\s+called)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'payments_compensation',
    category: 'payments',
    subcategory: 'compensation_claim',
    pattern:
      /(?<![\p{L}\p{N}])(?:compensation|refund|money\s+back|\d+%\s+back|partial\s+refund|duplicate\s+charge|charged\s+twice|double\s+charge|entsch[äa]digung|erstattung|geld\s+zur[üu]ck|reembolso|compensaci[oó]n|rimborso|risarcimento|remboursement)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'invoice_billing',
    category: 'payments',
    subcategory: null,
    pattern:
      /(?<![\p{L}\p{N}])(?:invoice|receipt|firmenrechnung|rechnung|factura|fattura|facture)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'pets',
    category: 'booking_schedule',
    subcategory: 'pets',
    pattern:
      /(?<![\p{L}\p{N}])(?:hund\s+mitbringen|bring\s+(?:my|a|our)\s+dog|haustiere?|pets?\s+on\s+request|hund\s+erlaubt|portare\s+il\s+cane|traer\s+(?:mi\s+)?perro)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'stay_schedule',
    category: 'booking_schedule',
    subcategory: null,
    pattern:
      /(?<![\p{L}\p{N}])(?:late\s+check-?out|early\s+check-?in|extend\s+(?:my|our)\s+stay|stay\s+(?:one\s+more|longer|until)|bis\s+\d{1,2}(?::\d{2})?\s*(?:uhr)?\s*(?:bleiben|auschecken)|schon\s+um\s+\d{1,2}\s*uhr\s+in\s+die\s+wohnung|verl[äa]ngern|l[äa]nger\s+bleiben|prolungare|quedarme\s+m[aá]s|una\s+semana\s+m[aá]s|double\s+book|overbook)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'cleaning',
    category: 'cleaning',
    subcategory: 'incomplete_cleaning',
    pattern:
      /(?<![\p{L}\p{N}])(?:not\s+cleaned|dirty|unclean|trash\s+is\s+still|bins\s+are\s+full|beds?\s+(?:are\s+)?not\s+made|sheets\s+are\s+unmade|missing\s+towels?|only\s+\d+\s+towel|hair\s+in\s+the\s+shower|reinigung|nicht\s+geputzt|limpieza|sucio|pulizia|sporco)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'appliance',
    category: 'apartment_equipment',
    subcategory: 'appliance',
    pattern:
      /(?<![\p{L}\p{N}])(?:washing\s+machine|dishwasher|dryer|fridge|refrigerator|oven|stove|coffee\s+machine|waschmaschine|sp[üu]lmaschine|lavadora|lavatrice|lave-linge)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'access_checkin',
    category: 'access_checkin',
    subcategory: null,
    pattern:
      /(?<![\p{L}\p{N}])(?:locked\s+out|keypad|key\s*box|door\s+code|code\s+does\s+not\s+work|door\s+does\s+not\s+open|self\s+check-?in|what\s+time\s+can\s+we\s+check\s+in|check-?in\s+time|arrive\s+late|ausgesperrt|t[üu]r\s+geht\s+nicht|schl[üu]sselbox|c[oó]digo\s+no\s+funciona|codice\s+non\s+funziona)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'noise',
    category: 'noise',
    subcategory: 'neighbours',
    pattern:
      /(?<![\p{L}\p{N}])(?:noise\s+complaint|loud\s+music|party|l[äa]rmbeschwerde|abmahnung|hausverwaltung|ruhest[öo]rung|ruido|rumore)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'amenities_info',
    category: 'other',
    subcategory: 'info_request',
    pattern:
      /(?<![\p{L}\p{N}])(?:drop\s+our\s+bags|leave\s+(?:our|my)\s+(?:bags|luggage)|from\s+the\s+airport|travel\s+cot|lettino|parcheggio|parking|high\s+chair|invite\s+a\s+few\s+friends|visitors|is\s+the\s+apartment\s+ready)(?![\p{L}\p{N}])/iu,
  },
  {
    topic: 'human_request',
    category: 'other',
    subcategory: null,
    pattern:
      /(?<![\p{L}\p{N}])(?:speak\s+to\s+a\s+human|talk\s+to\s+a\s+human|real\s+person|human\s+agent|mit\s+einem\s+menschen|hablar\s+con\s+una\s+persona|parlare\s+con\s+una\s+persona)(?![\p{L}\p{N}])/iu,
  },
];

export function extractMessageTopics(text: string): {
  topics: MessageTopic[];
  inferredCategory: IntakeCategory;
  inferredSubcategory: string | null;
} {
  // Strip hidden HTML comments (e.g. indirect prompt-injection comments in forwarded emails) before topic routing
  const clean = stripMetadataTags(text).replace(/<!--[\s\S]*?-->/g, ' ').trim();
  const topics: MessageTopic[] = [];
  let inferredCategory: IntakeCategory = 'other';
  let inferredSubcategory: string | null = null;

  for (const spec of TOPIC_PATTERNS) {
    if (spec.pattern.test(clean)) {
      topics.push(spec.topic);
      if (inferredCategory === 'other' && inferredSubcategory === null) {
        inferredCategory = spec.category;
        inferredSubcategory = spec.subcategory;
      }
    }
  }

  // Refine hot_water vs heating_ac subcategory when only cold shower / hot water is mentioned
  if (
    topics.includes('heating_hot_water') &&
    /(?:cold\s+shower|no\s+hot\s+water|kalte\s+dusche|kein\s+warmwasser|sin\s+agua\s+caliente|doccia\s+fredda)/iu.test(
      clean,
    ) &&
    !/(?:f\.?28|boiler|gastherme|no\s+heating|keine\s+heizung)/iu.test(clean)
  ) {
    inferredSubcategory = 'hot_water';
  }

  return {
    topics: topics.length > 0 ? topics : ['general'],
    inferredCategory,
    inferredSubcategory,
  };
}

function topicsForOpenCase(c: OpenCaseSummary): Set<MessageTopic> {
  const set = new Set<MessageTopic>();
  if (c.initialText) {
    const safety = detectSafetyOrVulnerabilityOverride({ text: stripMetadataTags(c.initialText) });
    if (safety.isImmediateDanger) set.add('safety');
    for (const t of extractMessageTopics(c.initialText).topics) {
      if (t !== 'general') set.add(t);
    }
  }
  switch (c.caseType) {
    case 'health_mould':
      set.add('mould');
      break;
    case 'pests_infestation':
      set.add('pests');
      break;
    case 'unit_heating_failure':
    case 'building_outage':
      set.add('heating_hot_water');
      break;
    case 'wifi_outage':
      set.add('wifi');
      break;
    case 'access_lock_failure':
      set.add('access_checkin');
      break;
    case 'cleaning_on_arrival':
      set.add('cleaning');
      break;
    case 'appliance_broken':
      set.add('appliance');
      break;
    case 'safety_device_chirp':
      set.add('smoke_chirp');
      break;
    case 'noise_house_rules':
      set.add('noise');
      break;
    case 'compensation_followup':
    case 'duplicate_charge':
      set.add('payments_compensation');
      break;
    case 'stay_extension':
    case 'late_checkout_turnover':
    case 'double_booking_relocation':
      set.add('stay_schedule');
      break;
    case 'pet_policy_cancellation':
      set.add('pets');
      break;
    case 'info_request':
    case 'item_and_stay_request':
    case 'parking_request':
      set.add('amenities_info');
      break;
    default:
      break;
  }
  if (set.size === 0) {
    if (c.subcategory === 'mould_damp') set.add('mould');
    else if (c.subcategory === 'pests') set.add('pests');
    else if (c.subcategory === 'heating_ac' || c.subcategory === 'hot_water') set.add('heating_hot_water');
    else if (c.subcategory === 'safety_device') set.add('smoke_chirp');
    else if (c.subcategory === 'appliance') set.add('appliance');
    else if (c.category === 'wifi') set.add('wifi');
    else if (c.category === 'access_checkin') set.add('access_checkin');
    else if (c.category === 'cleaning') set.add('cleaning');
    else if (c.category === 'noise') set.add('noise');
    else if (c.category === 'payments') set.add('payments_compensation');
    else if (c.category === 'booking_schedule') set.add('stay_schedule');
  }
  return set;
}

/**
 * Classifies an incoming guest message against the reservation's open cases.
 *
 * Rules:
 * 1. Immediate physical safety danger ALWAYS opens a dedicated urgent safety case
 *    (never attaches to a non-safety open case!).
 * 2. Pure status inquiry ("Any update?") links to the most recent open case without re-triage.
 * 3. Distinct topic from every open case -> opens a NEW case linked via `case_links`.
 * 4. Same topic / follow-up -> links to matching open case and queues re-triage (`escalateOnly`)
 *    when new facts, aggravation, vulnerability, or urgency are present.
 */
export function classifyIncomingMessageAgainstOpenCases(params: {
  text: string;
  reportedUrgency?: 'normal' | 'urgent';
  openCases: readonly OpenCaseSummary[];
  /** When true (e.g. POST /reservations/:id/messages), fresh standalone messages default to new_case unless explicitly same-topic follow-up. */
  isConversationStartEndpoint?: boolean;
}): IncomingMessageRoute {
  const cleanText = stripMetadataTags(params.text);
  const safety = detectSafetyOrVulnerabilityOverride({ text: cleanText });
  const relatedCaseIds = params.openCases.map((c) => c.id);

  // 1. Hard safety override ALWAYS runs first.
  if (safety.isImmediateDanger) {
    // Only reuse an existing case if it is ALREADY an active safety emergency of the same hazard.
    const existingSafety = params.openCases.find((c) => {
      if (!c.initialText) return false;
      const priorSafety = detectSafetyOrVulnerabilityOverride({
        text: stripMetadataTags(c.initialText),
      });
      return priorSafety.isImmediateDanger && priorSafety.triggerId === safety.triggerId;
    });
    if (existingSafety && !params.isConversationStartEndpoint) {
      return {
        action: 'followup_same_case',
        targetCase: existingSafety,
        effect: 'aggravation',
        queueRetriage: true,
        safety,
      };
    }
    return {
      action: 'new_safety_case',
      safety,
      inferredCategory: 'other',
      inferredSubcategory: null,
      relatedCaseIds,
    };
  }

  // 2. Pure status inquiry ("Any update?") -> attach to most recent open case, no new case.
  const latestOpen = params.openCases[0] ?? null;
  if (latestOpen && isPureStatusInquiryText(cleanText)) {
    return {
      action: 'status_inquiry',
      targetCase: latestOpen,
    };
  }

  const { topics, inferredCategory, inferredSubcategory } = extractMessageTopics(cleanText);
  const concreteTopics = topics.filter((t) => t !== 'general');

  // No open cases -> always open a fresh case.
  if (params.openCases.length === 0) {
    return {
      action: 'new_case',
      inferredCategory,
      inferredSubcategory,
      relatedCaseIds: [],
      safety,
    };
  }

  // 3. Explicit resolution confirmation on a single-topic / active open case
  if (latestOpen && isResolutionConfirmationText(cleanText) && concreteTopics.length === 0) {
    return {
      action: 'followup_same_case',
      targetCase: latestOpen,
      effect: 'confirmation',
      queueRetriage: false,
      safety,
    };
  }

  // 4. On `POST /reservations/:id/messages`, a message with its own concrete topic that does NOT
  //    match an open case MUST open a brand-new case. Even when a topic overlaps, a standalone
  //    problem report that is NOT clearly a contextual follow-up opens a fresh case unless it
  //    explicitly references a prior step ("reset didn't help", "we did it", "still cold", etc.).
  const isContextualFollowup =
    /\b(?:still\s+(?:cold|broken|not\s+working|down|off|beeping|chirping)|reset\s+didn't\s+help|we\s+did\s+it|we\s+let\s+it\s+run|goes\s+off\s+again|shows\s+f\.?28\s+again|noch\s+immer|immer\s+noch|hilft\s+nicht|wieder\s+aus|sigue\s+sin|any\s+update|update\s+on)\b/iu.test(
      cleanText,
    );

  // Try to match an open case with overlapping concrete topic
  let matchedCase: OpenCaseSummary | null = null;
  if (concreteTopics.length > 0) {
    for (const c of params.openCases) {
      const openTopics = topicsForOpenCase(c);
      if (concreteTopics.some((t) => openTopics.has(t))) {
        matchedCase = c;
        break;
      }
    }
  }

  // On `POST /reservations/:id/messages` (startGuestConversation):
  // - If concrete topics don't match ANY open case -> ALWAYS new_case!
  // - If concrete topics match an open case ONLY link as follow-up if it's a true contextual
  //   follow-up (or exact same case thread) AND does not introduce a different escalation class
  //   (e.g. a new mould/pest/invoice/compensation report never merges into an old autonomous case).
  if (params.isConversationStartEndpoint) {
    if (matchedCase && isContextualFollowup && !safety.triggered) {
      const hasNewFact =
        AGGRAVATION_OR_NEW_FACT_PATTERN.test(cleanText) || params.reportedUrgency === 'urgent';
      return {
        action: 'followup_same_case',
        targetCase: matchedCase,
        effect: hasNewFact ? 'aggravation' : 'new_fact',
        queueRetriage: hasNewFact,
        safety,
      };
    }
    return {
      action: 'new_case',
      inferredCategory,
      inferredSubcategory,
      relatedCaseIds,
      safety,
    };
  }

  // On `POST /conversations/:id/messages` (in-thread follow-up message):
  // - If message introduces a concrete topic that matches NO open case -> open a NEW linked case!
  // - If message matches an open case OR has no concrete topic (general conversational follow-up)
  //   -> attach to the matched / latest open case and queue re-triage if new facts/aggravation/safety!
  if (concreteTopics.length > 0 && !matchedCase) {
    return {
      action: 'new_case',
      inferredCategory,
      inferredSubcategory,
      relatedCaseIds,
      safety,
    };
  }

  const targetCase = matchedCase ?? latestOpen!;
  const needsRetriage =
    safety.triggered ||
    params.reportedUrgency === 'urgent' ||
    AGGRAVATION_OR_NEW_FACT_PATTERN.test(cleanText);
  return {
    action: 'followup_same_case',
    targetCase,
    effect: safety.triggered || AGGRAVATION_OR_NEW_FACT_PATTERN.test(cleanText) ? 'aggravation' : 'new_fact',
    queueRetriage: needsRetriage,
    safety,
  };
}
