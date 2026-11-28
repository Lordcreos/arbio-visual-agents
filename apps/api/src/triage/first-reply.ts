/**
 * Data-driven, localized first-reply composer for Concierge (AC31, B1, EU AI Act Art. 50).
 *
 * Guarantees:
 * - Zero hardcoded property, building manager, router, SSID, heater, city, or org facts.
 * - Loads templates from `knowledge_documents(kind='first_reply_templates')` via
 *   `pickFirstReplyTemplate` and country emergency numbers via `pickEmergencyNumbers`.
 * - Mandatory EU AI Act Art. 50 disclosure: every first reply (including the 45 s / 60 s
 *   deterministic template) clearly identifies that an AI assistant is writing and never claims
 *   to be human.
 * - Concrete `{nextUpdateBy}` commitment in property IANA timezone (no vague "shortly"/"ASAP").
 * - Unit/building facts may appear ONLY when resolved at runtime from this case's context
 *   with a current (`reliability === 'trusted'`, active, non-superseded) KB entry reference.
 */
import {
  pickEmergencyNumbers,
  pickFirstReplyTemplate,
  type EmergencyNumbers,
  type FirstReplyTemplateKind,
  type FirstReplyTemplates,
  type KbEntry,
  type ResolutionMode,
  type ServiceStandards,
} from '@arbio/contracts';
import {
  computeNextUpdateTarget,
  detectGuestLanguage,
  hasAiIdentityDisclosure,
  resolveAiDisclosureLine,
  type SafetyTriggerId,
} from '../agents/service-standards.js';
import {
  collectSupersededKbIds,
  getContextSecrets,
  isKbEntryCurrentlyValid,
  redactSensitiveText,
  scoreKbEntryTopicalMatch,
  type CaseContext,
  type EmergencyNumbersByCountry,
} from './context-loader.js';

export interface VerifiedKbSnippet {
  entryId: string;
  summary: string;
}

export interface FirstReplyInput {
  language: string;
  decision: ResolutionMode;
  /** Optional explicit template kind override (e.g. `'failsafe'` or `'handling_missed'`). */
  templateKind?: FirstReplyTemplateKind;
  caseReference: string;
  caseType: string | null;
  isSafetyEmergency: boolean;
  /** Optional deterministic safety trigger ID (`SO-FIRE-GAS-CO`, `SO-MEDICAL-HEALTH`, `SO-VIOLENCE-INTRUSION`). */
  safetyTriggerId?: SafetyTriggerId | string | null;
  guestFirstName: string;
  /** Organization display name used for AI disclosure when `serviceStandards` is absent. */
  organizationName?: string | null;
  /** Data-driven templates from `knowledge_documents(kind='first_reply_templates')`. */
  templates?: FirstReplyTemplates | null;
  /** Data-driven CS standards from `knowledge_documents(kind='service_standards')` (for EU AI Act disclosure & safety wording). */
  serviceStandards?: ServiceStandards | null;
  /** Optional verified next-update label (e.g. `'10:30'`); computed in `timezone` if omitted. */
  nextUpdateBy?: string | null;
  /** Property IANA timezone used to format a concrete `nextUpdateBy` when not explicitly passed. */
  timezone?: string | null;
  /** Optional reference clock for deterministic testing. */
  now?: Date;
  /** ISO-3166 alpha-2 country code from `property_nodes.country` (e.g. `'PT'`, `'ES'`, `'DE'`). */
  country?: string | null;
  /** Optional country -> emergency numbers map loaded from org data/config. */
  emergencyNumbersByCountry?: EmergencyNumbersByCountry | null;
  /**
   * Optional verified fact resolved at runtime from a CURRENT (`trusted`, valid, non-superseded)
   * KB entry matching this unit/building AND topically relevant to the guest's message.
   * NEVER pass stale, conflicting, unrelated, or hardcoded text.
   */
  verifiedKbFact?: VerifiedKbSnippet | null;
  /** Optional unit secrets for redaction of runtime facts. */
  extraSecrets?: readonly string[];
}

export interface ComposedFirstReply {
  body: string;
  templateId: string;
  language: string;
  knowledgeRefs: string[];
  aiDisclosed: boolean;
  nextUpdateBy: string;
  /** Exact ISO-8601 UTC timestamp matching `nextUpdateBy`, used to persist `followup_timers.due_at`. */
  nextUpdateDueAt: string;
}

type FallbackLocale = 'en' | 'de' | 'es' | 'it' | 'fr';

function normalizeLocale(lang: string | null | undefined): string {
  const raw = (lang ?? 'en').trim();
  if (/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?$/.test(raw)) return raw;
  const base = raw.toLowerCase().split(/[-_]/)[0] ?? 'en';
  return /^[a-z]{2,3}$/.test(base) ? base : 'en';
}

function toFallbackLocale(lang: string): FallbackLocale {
  const base = lang.toLowerCase().split('-')[0];
  if (base === 'de' || base === 'es' || base === 'it' || base === 'fr') return base;
  return 'en';
}

const EMERGENCY_LABELS: Readonly<
  Record<FallbackLocale, { medical: string; fire: string; police: string }>
> = {
  en: { medical: 'medical', fire: 'fire', police: 'police' },
  de: { medical: 'Rettung', fire: 'Feuerwehr', police: 'Polizei' },
  es: { medical: 'ambulancia', fire: 'bomberos', police: 'policía' },
  it: { medical: 'ambulanza', fire: 'vigili del fuoco', police: 'polizia' },
  fr: { medical: 'SAMU', fire: 'pompiers', police: 'police' },
};

/**
 * Formats an `@arbio/contracts` `EmergencyNumbers` struct into a clean localized string.
 */
export function formatEmergencyNumbers(
  entry: EmergencyNumbers,
  locale: FallbackLocale = 'en',
): string {
  const labels = EMERGENCY_LABELS[locale] ?? EMERGENCY_LABELS.en;
  const extras: string[] = [];
  if (entry.medical && entry.medical !== entry.general) extras.push(`${entry.medical} (${labels.medical})`);
  if (entry.fire && entry.fire !== entry.general) extras.push(`${entry.fire} (${labels.fire})`);
  if (entry.police && entry.police !== entry.general) extras.push(`${entry.police} (${labels.police})`);
  return extras.length > 0 ? `${entry.general} / ${extras.join(' / ')}` : entry.general;
}

/**
 * Resolves the emergency number string strictly from data:
 * 1. `templates.emergencyNumbersByCountry` via `@arbio/contracts` `pickEmergencyNumbers`
 * 2. Optional org override map `emergencyNumbersByCountry`
 * 3. `null` when no country emergency data is configured (renders generic local emergency guidance).
 */
export function resolveEmergencyNumberLabel(
  country: string | null | undefined,
  templates?: FirstReplyTemplates | null,
  orgOverrides?: EmergencyNumbersByCountry | null,
  locale: FallbackLocale = 'en',
): string | null {
  if (templates) {
    const picked = pickEmergencyNumbers(templates, country);
    if (picked) return formatEmergencyNumbers(picked, locale);
  }
  const iso = country?.trim().toUpperCase();
  if (orgOverrides) {
    const hit = (iso ? orgOverrides[iso] : undefined) ?? orgOverrides['DEFAULT'];
    if (typeof hit === 'string' && hit.trim().length > 0) return hit.trim();
    if (hit && typeof hit === 'object') return formatEmergencyNumbers(hit, locale);
  }
  return null;
}

/**
 * Gas / fire / CO life-safety essentials that MUST be present on line 1 (AG-B1): no open flames or
 * switches, call from outside, and the human emergency team is alerted. Appended to data wording
 * only when that wording does not already cover them.
 */
const FIRE_GAS_CO_SUPPLEMENT: Readonly<Record<FallbackLocale, { text: string; covered: RegExp }>> = {
  en: {
    text: 'Do not use open flames, lighters or electrical switches, and make the call from outside. Our human emergency team has been alerted.',
    covered: /\bflame/i,
  },
  de: {
    text: 'Kein offenes Feuer, kein Feuerzeug und keine elektrischen Schalter benutzen; rufen Sie bitte von draußen an. Unser Notfallteam ist bereits alarmiert.',
    covered: /offene[sn]?\s+(?:feuer|flamme)/i,
  },
  es: {
    text: 'No uses llamas, mecheros ni interruptores eléctricos, y llama desde fuera del edificio. Nuestro equipo humano de emergencias ya está avisado.',
    covered: /\bllamas?\b|\bmechero/i,
  },
  it: {
    text: 'Non usi fiamme libere, accendini o interruttori elettrici e chiami da fuori. Il nostro team umano di emergenza è già stato allertato.',
    covered: /fiamm/i,
  },
  fr: {
    text: "N'utilisez ni flamme, ni briquet, ni interrupteur électrique, et appelez depuis l'extérieur. Notre équipe d'urgence humaine est déjà alertée.",
    covered: /flamme/i,
  },
};

/**
 * Resolves the emergency number to show when neither the property country nor org config yields
 * one: first value of `service_standards.safety_overrides.emergency_numbers` (data), else the
 * universal EU/GSM emergency number.
 */
export function resolveFallbackEmergencyNumber(serviceStandards?: ServiceStandards | null): string {
  const nums = serviceStandards?.safety_overrides.emergency_numbers;
  const first = nums ? Object.values(nums).find((v) => typeof v === 'string' && v.trim().length > 0) : undefined;
  return first?.trim() || '112';
}

/**
 * Deterministic, localized life-safety instructions placed on line 1 of any guest-visible reply
 * for an immediate-danger case (first reply, failsafe template, and Concierge consolidated update).
 */
export function renderSafetyInstructions(params: {
  language: string;
  emergencyNumber: string | null;
  safetyTriggerId?: string | null;
  serviceStandards?: ServiceStandards | null;
}): string {
  const locale = toFallbackLocale(normalizeLocale(params.language));
  return renderSafetyPrefix(
    locale,
    params.emergencyNumber ?? resolveFallbackEmergencyNumber(params.serviceStandards),
    params.safetyTriggerId,
    params.serviceStandards,
  );
}

function renderSafetyPrefix(
  locale: FallbackLocale,
  emergencyNumber: string | null,
  safetyTriggerId?: string | null,
  serviceStandards?: ServiceStandards | null,
): string {
  const triggerKey = safetyTriggerId ?? 'SO-FIRE-GAS-CO';
  const base = renderSafetyPrefixBase(locale, emergencyNumber, triggerKey, serviceStandards);
  if (triggerKey !== 'SO-FIRE-GAS-CO') return base;
  const supplement = FIRE_GAS_CO_SUPPLEMENT[locale];
  return supplement.covered.test(base) ? base : `${base} ${supplement.text}`;
}

function renderSafetyPrefixBase(
  locale: FallbackLocale,
  emergencyNumber: string | null,
  triggerKey: string,
  serviceStandards?: ServiceStandards | null,
): string {
  // 1. Prefer data-driven localized safety wording from `knowledge/service_standards.yaml`
  const matchedTrigger = serviceStandards?.safety_overrides.triggers.find((t) => t.id === triggerKey);
  const fromData = matchedTrigger?.wording?.[locale] ?? matchedTrigger?.wording?.['en'];
  if (fromData && fromData.trim().length > 0) {
    const trimmed = fromData.trim();
    if (emergencyNumber && !trimmed.includes(emergencyNumber.split(' / ')[0] ?? emergencyNumber)) {
      return `${trimmed} (${emergencyNumber})`;
    }
    return trimmed;
  }

  const numSuffix = emergencyNumber ? ` (${emergencyNumber})` : '';

  // 2. Deterministic localized safety fallback per hazard class (evacuation + no switches for fire/gas/CO)
  if (triggerKey === 'SO-FIRE-GAS-CO') {
    switch (locale) {
      case 'de':
        return `Bitte verlassen Sie die Wohnung sofort und rufen Sie umgehend den Notruf${numSuffix} an. Betätigen Sie keine Lichtschalter, Geräte oder Sicherungen. Unser Bereitschaftsteam wird sofort alarmiert.`;
      case 'es':
        return `Por favor, sal del apartamento de inmediato y llama a los servicios de emergencia${numSuffix}. No toques interruptores, luces ni aparatos eléctricos o de gas. Estamos alertando ya a nuestro equipo de guardia.`;
      case 'it':
        return `La prego di lasciare subito l'appartamento e chiamare immediatamente i servizi di emergenza${numSuffix}. Non tocchi interruttori, luci o impianti. Stiamo allertando ora il nostro team di reperibilità.`;
      case 'fr':
        return `Veuillez quitter l'appartement immédiatement et appeler les secours${numSuffix}. Ne touchez aucun interrupteur ni appareil. Notre équipe d'astreinte est alertée dès maintenant.`;
      case 'en':
      default:
        return `Please leave the apartment immediately and call emergency services${numSuffix} right away. Do not touch light switches, appliances, or electrical/gas controls. Our on-call team is being alerted now.`;
    }
  }

  if (triggerKey === 'SO-MEDICAL-HEALTH') {
    switch (locale) {
      case 'de':
        return `Wenn jemand dringend medizinische Hilfe braucht oder eingeschlossen ist, rufen Sie bitte sofort den Notruf${numSuffix} an. Unser Bereitschaftsteam übernimmt Ihren Fall sofort.`;
      case 'es':
        return `Si alguien necesita ayuda médica urgente o está encerrado, llama de inmediato a emergencias${numSuffix}. Una persona de nuestro equipo de guardia toma tu caso ahora mismo.`;
      case 'it':
        return `Se qualcuno ha bisogno di aiuto medico urgente o è rimasto chiuso dentro, chiami subito i soccorsi${numSuffix}. Il nostro team di reperibilità sta prendendo in carico il caso ora.`;
      case 'fr':
        return `Si quelqu'un a besoin d'une aide médicale urgente ou est enfermé, appelez immédiatement les secours${numSuffix}. Notre équipe d'astreinte prend votre dossier en charge maintenant.`;
      case 'en':
      default:
        return `If anyone needs urgent medical help or is locked inside, please call emergency services${numSuffix} immediately. Our on-call team is taking over your case right now.`;
    }
  }

  if (triggerKey === 'SO-VIOLENCE-INTRUSION') {
    switch (locale) {
      case 'de':
        return `Ihre Sicherheit geht vor. Bringen Sie sich bitte in Sicherheit und rufen Sie sofort die Polizei bzw. den Notruf${numSuffix} an. Eine Person aus unserem Team übernimmt sofort.`;
      case 'es':
        return `Tu seguridad es lo primero. Ponte en un lugar seguro y llama de inmediato a la policía o a emergencias${numSuffix}. Una persona de nuestro equipo toma tu caso ahora mismo.`;
      case 'it':
        return `La sua sicurezza viene prima di tutto. Si metta al sicuro e chiami subito la polizia o i soccorsi${numSuffix}. Un collega del nostro team prende in carico il caso ora.`;
      case 'fr':
        return `Votre sécurité passe avant tout. Mettez-vous en sécurité et appelez immédiatement la police ou les secours${numSuffix}. Un membre de notre équipe prend le relais maintenant.`;
      case 'en':
      default:
        return `Your safety comes first. Please move to a safe place and call the police or emergency services${numSuffix} immediately. A human member of our team is taking over your case now.`;
    }
  }

  if (emergencyNumber) {
    switch (locale) {
      case 'de':
        return `Falls jemand in akuter Gefahr ist, verlassen Sie bitte den Gefahrenbereich und rufen Sie sofort den Notruf an: ${emergencyNumber}.`;
      case 'es':
        return `Si alguien está en peligro inmediato, aléjate de la zona de riesgo y llama de inmediato a los servicios de emergencia: ${emergencyNumber}.`;
      case 'it':
        return `Se qualcuno è in pericolo immediato, si metta al sicuro e chiami subito i servizi di emergenza: ${emergencyNumber}.`;
      case 'fr':
        return `Si quelqu'un est en danger immédiat, mettez-vous en sécurité et appelez tout de suite les secours : ${emergencyNumber}.`;
      case 'en':
      default:
        return `If anyone is in immediate danger, please move to safety and call emergency services right away: ${emergencyNumber}.`;
    }
  }
  switch (locale) {
    case 'de':
      return 'Falls jemand in akuter Gefahr ist, verlassen Sie bitte den Gefahrenbereich und rufen Sie sofort die örtlichen Notdienste an.';
    case 'es':
      return 'Si alguien está en peligro inmediato, aléjate de la zona de riesgo y llama de inmediato a los servicios de emergencia locales.';
    case 'it':
      return 'Se qualcuno è in pericolo immediato, si metta al sicuro e chiami subito i servizi di emergenza locali.';
    case 'fr':
      return "Si quelqu'un est en danger immédiat, mettez-vous en sécurité et appelez tout de suite les services d'urgence locaux.";
    case 'en':
    default:
      return 'If anyone is in immediate danger, please move to safety and call your local emergency services right away.';
  }
}

/**
 * Minimal, fact-free fallback templates used ONLY when `knowledge_documents(kind='first_reply_templates')`
 * is not seeded. Uses concrete `{nextUpdateBy}` (zero banned vague words like "shortly"/"ASAP").
 */
const GENERIC_FALLBACK_TEMPLATES: Readonly<
  Record<FallbackLocale, Readonly<Record<FirstReplyTemplateKind, string>>>
> = {
  en: {
    autonomous:
      'Hi {guestFirstName}, I have opened case {caseReference} and started verifying your stay details and coordinating the next steps now. You will receive an update with confirmed information by {nextUpdateBy}.',
    auditor_approval:
      'Hi {guestFirstName}, thank you for contacting us regarding case {caseReference}. I am reviewing the verified details and preparing a proposal for a team colleague to approve — no amount or change is confirmed yet. We will update you by {nextUpdateBy}.',
    human_escalation:
      'Hi {guestFirstName}, a specialist from our team is taking over your case {caseReference} now with your full context so you will not need to repeat anything. We will update you by {nextUpdateBy}.',
    failsafe:
      'Hi {guestFirstName}, thank you for contacting us regarding case {caseReference}. A person from our team is taking over your case directly with all details transferred, and we will update you by {nextUpdateBy}.',
    handling_missed:
      'Hi {guestFirstName}, update on case {caseReference}: your request has been handed directly to a colleague on our team with full context to complete the remaining steps. Nothing has been confirmed without verification, and we will update you by {nextUpdateBy}.',
  },
  de: {
    autonomous:
      'Hallo {guestFirstName}, ich habe den Vorgang {caseReference} eröffnet, prüfe die Angaben zu Ihrem Aufenthalt und leite jetzt die nächsten Schritte ein. Sie erhalten bis {nextUpdateBy} ein Update mit bestätigten Informationen.',
    auditor_approval:
      'Hallo {guestFirstName}, vielen Dank für Ihre Nachricht zu Vorgang {caseReference}. Ich prüfe alle bestätigten Angaben und bereite einen Vorschlag zur Freigabe durch ein Teammitglied vor — noch ist kein Betrag oder keine Änderung bestätigt. Wir melden uns bis {nextUpdateBy}.',
    human_escalation:
      'Hallo {guestFirstName}, eine Ansprechperson aus unserem Team übernimmt Ihren Vorgang {caseReference} jetzt direkt mit dem gesamten Verlauf, sodass Sie nichts wiederholen müssen. Wir melden uns bis {nextUpdateBy}.',
    failsafe:
      'Hallo {guestFirstName}, vielen Dank für Ihre Nachricht zu Vorgang {caseReference}. Eine Person aus unserem Team übernimmt Ihren Fall direkt mit allen Angaben, und wir melden uns bis {nextUpdateBy}.',
    handling_missed:
      'Hallo {guestFirstName}, Update zu Vorgang {caseReference}: Wir haben die offenen Schritte direkt an eine Kollegin oder einen Kollegen übergeben. Ohne Bestätigung wurde nichts zugesagt; wir melden uns bis {nextUpdateBy}.',
  },
  es: {
    autonomous:
      'Hola {guestFirstName}, he abierto el caso {caseReference}, estoy verificando los datos de tu estancia y coordinando los primeros pasos ahora mismo. Recibirás una actualización con información confirmada antes de las {nextUpdateBy}.',
    auditor_approval:
      'Hola {guestFirstName}, gracias por escribirnos sobre el caso {caseReference}. Estoy revisando los datos verificados y preparando una propuesta que debe aprobar un compañero del equipo — aún no hay ningún importe ni cambio confirmado. Te actualizaremos antes de las {nextUpdateBy}.',
    human_escalation:
      'Hola {guestFirstName}, una persona de nuestro equipo toma el control de tu caso {caseReference} ahora mismo con todo el contexto para que no tengas que repetir nada. Te actualizaremos antes de las {nextUpdateBy}.',
    failsafe:
      'Hola {guestFirstName}, gracias por contactarnos sobre el caso {caseReference}. Una persona de nuestro equipo asume tu caso directamente con todos los detalles, y te actualizaremos antes de las {nextUpdateBy}.',
    handling_missed:
      'Hola {guestFirstName}, actualización sobre el caso {caseReference}: hemos pasado los pasos pendientes directamente a un compañero del equipo con todo el historial. No hemos confirmado nada sin verificarlo y te escribiremos antes de las {nextUpdateBy}.',
  },
  it: {
    autonomous:
      'Ciao {guestFirstName}, ho aperto la pratica {caseReference}, sto verificando i dettagli del soggiorno e coordinando i prossimi passi ora. Riceverà un aggiornamento con informazioni confermate entro le {nextUpdateBy}.',
    auditor_approval:
      'Ciao {guestFirstName}, grazie per averci scritto per la pratica {caseReference}. Sto verificando i dati e preparando una proposta che un collega del team deve approvare — nessun importo o modifica è ancora confermato. La aggiorneremo entro le {nextUpdateBy}.',
    human_escalation:
      'Ciao {guestFirstName}, un collega del nostro team sta prendendo in carico la pratica {caseReference} ora con tutto il contesto, così non dovrà ripetere nulla. La aggiorneremo entro le {nextUpdateBy}.',
    failsafe:
      'Ciao {guestFirstName}, grazie per averci contattato per la pratica {caseReference}. Una persona del nostro team sta prendendo in carico il caso direttamente con tutti i dettagli e la aggiornerà entro le {nextUpdateBy}.',
    handling_missed:
      'Ciao {guestFirstName}, aggiornamento sulla pratica {caseReference}: abbiamo affidato i passaggi rimanenti direttamente a un collega con l\'intero contesto. Nulla è stato confermato senza verifica; la aggiorneremo entro le {nextUpdateBy}.',
  },
  fr: {
    autonomous:
      "Bonjour {guestFirstName}, j'ai ouvert le dossier {caseReference}, je vérifie les détails de votre séjour et coordonne les prochaines étapes dès maintenant. Vous recevrez une mise à jour avec des informations confirmées d'ici {nextUpdateBy}.",
    auditor_approval:
      "Bonjour {guestFirstName}, merci pour votre message concernant le dossier {caseReference}. Je vérifie les éléments confirmés et prépare une proposition qu'un collègue doit approuver — aucun montant ni changement n'est encore confirmé. Nous reviendrons vers vous d'ici {nextUpdateBy}.",
    human_escalation:
      "Bonjour {guestFirstName}, un membre de notre équipe prend en charge votre dossier {caseReference} dès maintenant avec tout le contexte afin que vous n'ayez rien à répéter. Nous reviendrons vers vous d'ici {nextUpdateBy}.",
    failsafe:
      "Bonjour {guestFirstName}, merci de nous avoir contactés au sujet du dossier {caseReference}. Un membre de notre équipe reprend directement votre dossier avec tous les détails et vous répondra d'ici {nextUpdateBy}.",
    handling_missed:
      "Bonjour {guestFirstName}, mise à jour sur le dossier {caseReference} : nous avons confié les étapes restantes directement à un collègue avec l'ensemble du contexte. Rien n'a été confirmé sans vérification et nous vous répondrons d'ici {nextUpdateBy}.",
  },
};

function interpolatePlaceholders(
  body: string,
  values: {
    guestFirstName: string;
    caseReference: string;
    nextUpdateBy: string;
    emergencyNumber: string;
  },
): string {
  return body
    .replace(/\{guestFirstName\}/g, values.guestFirstName)
    .replace(/\{caseReference\}/g, values.caseReference)
    .replace(/\{nextUpdateBy\}/g, values.nextUpdateBy)
    .replace(/\{emergencyNumber\}/g, values.emergencyNumber);
}

const INTERNAL_OPS_KB_PATTERN =
  /\b(?:has\s+no\s+key|boiler\s+room|nobody\s+from|cleaning\s+partners|do\s+not\s+share|dispatch\s+technician|contact\s+owner|owner\s+lease|field\s+ops|job\s+\d+|flats?\s+\d+\s*,\s*\d+|units?\s+\d+\s*,\s*\d+|call\s+before\s+any\s+repair|route\s+to)\b/i;

/**
 * Resolves at most ONE verified, currently active, non-superseded, guest-safe KB fact belonging
 * specifically to this case's unit, building, or property AND topically relevant to what the guest
 * actually reported/asked. Never returns stale, conflicting, internal-ops-only, wrong-language,
 * or topically unrelated unit KB.
 */
export function selectVerifiedKbFactForFirstReply(
  context: CaseContext,
  now: Date = new Date(),
  options?: {
    caseType?: string | null;
    category?: string | null;
    subcategory?: string | null;
    guestText?: string | null;
    replyLanguage?: string | null;
  },
): VerifiedKbSnippet | null {
  const scopeRefs = new Set(
    [
      context.unit.externalRef,
      context.buildingExternalRef,
      context.propertyExternalRef,
      ...context.propertyHierarchy.map((n) => n.externalRef),
    ].filter((r): r is string => Boolean(r && r.length > 0)),
  );
  if (scopeRefs.size === 0) return null;

  const supersededIds = collectSupersededKbIds(context.knowledge.kbEntries, now);
  const secrets = getContextSecrets(context);

  const guestTextParts: string[] = [];
  if (options?.guestText) {
    guestTextParts.push(options.guestText);
  } else {
    if (context.intake?.summary.freeText) guestTextParts.push(context.intake.summary.freeText);
    for (const m of context.recentMessages) {
      if (m.authorType === 'guest') guestTextParts.push(m.body);
    }
  }
  const combinedGuestText = guestTextParts.join('\n').trim();
  const effectiveCategory = options?.category ?? context.caseData.category;
  const effectiveSubcategory = options?.subcategory ?? context.caseData.subcategory;
  const effectiveCaseType = options?.caseType ?? context.caseData.caseType;
  const targetLang = options?.replyLanguage
    ? options.replyLanguage.toLowerCase().split(/[-_]/)[0]
    : null;

  const match: KbEntry | undefined = context.relevantKbEntries.find((entry) => {
    if (entry.reliability !== 'trusted') return false;
    if (!isKbEntryCurrentlyValid(entry, now)) return false;
    if (supersededIds.has(entry.id)) return false;
    if (!entry.appliesTo.some((ref) => scopeRefs.has(ref))) return false;
    // Never leak internal agent/ops notes verbatim into a guest-facing first reply
    if (INTERNAL_OPS_KB_PATTERN.test(entry.body)) return false;
    // Never append an English KB snippet verbatim onto a non-English reply
    if (targetLang && detectGuestLanguage(entry.body, 'en') !== targetLang) return false;
    // Anti-anchoring check: the KB entry MUST match the topic of the guest's request
    const topicScore = scoreKbEntryTopicalMatch(entry, {
      category: effectiveCategory,
      subcategory: effectiveSubcategory,
      caseType: effectiveCaseType,
      text: combinedGuestText,
    });
    return topicScore > 0;
  });

  if (!match) return null;

  const cleanBody = redactSensitiveText(match.body, secrets).trim();
  if (!cleanBody) return null;

  return {
    entryId: match.id,
    summary: cleanBody.slice(0, 400),
  };
}

/**
 * Composes an honest, localized, data-driven first reply with:
 * - Deterministic safety/evacuation + country emergency numbers on line 1 when `isSafetyEmergency` is true
 * - Mandatory EU AI Act Art. 50 AI identity disclosure (including 45 s / 60 s failsafe templates)
 * - Concrete `nextUpdateBy` time in property IANA timezone + exact `nextUpdateDueAt` ISO timestamp
 * - Verified `knowledgeRefs` only from current, trusted, topically-relevant KB entries
 */
export function composeFirstReply(input: FirstReplyInput): ComposedFirstReply {
  const normalizedLang = normalizeLocale(input.language);
  const fallbackLocale = toFallbackLocale(normalizedLang);
  const kind: FirstReplyTemplateKind = input.isSafetyEmergency
    ? 'human_escalation'
    : (input.templateKind ?? input.decision);
  const safeName = input.guestFirstName.trim() || 'Guest';
  const nextTarget = computeNextUpdateTarget({
    timeZone: input.timezone,
    now: input.now,
    offsetMinutes: input.isSafetyEmergency ? 15 : 30,
  });
  const nextUpdateBy = input.nextUpdateBy?.trim() || nextTarget.display;

  const emergencyNumber = resolveEmergencyNumberLabel(
    input.country,
    input.templates,
    input.emergencyNumbersByCountry,
    fallbackLocale,
  );
  const emergencyPlaceholderValue = emergencyNumber ?? 'your local emergency services';

  let templateId: string;
  let templateBody: string;
  let resolvedLanguage: string;

  if (input.templates) {
    const picked = pickFirstReplyTemplate(input.templates, {
      kind,
      language: normalizedLang,
      caseType: input.isSafetyEmergency ? null : input.caseType,
    });
    templateId = input.isSafetyEmergency ? `safety_${input.safetyTriggerId ?? 'override'}_${picked.id}` : picked.id;
    templateBody = picked.body;
    resolvedLanguage = picked.language;
  } else {
    templateId = input.isSafetyEmergency
      ? `safety_${input.safetyTriggerId ?? 'override'}_${fallbackLocale}`
      : `fallback_${kind}_${fallbackLocale}`;
    templateBody = GENERIC_FALLBACK_TEMPLATES[fallbackLocale][kind];
    resolvedLanguage = fallbackLocale;
  }

  const interpolatedBody = interpolatePlaceholders(templateBody, {
    guestFirstName: safeName,
    caseReference: input.caseReference,
    nextUpdateBy,
    emergencyNumber: emergencyPlaceholderValue,
  });

  const parts: string[] = [];

  // Hard rule #1: Deterministic safety/evacuation instructions + emergency number ALWAYS on line 1
  if (input.isSafetyEmergency) {
    parts.push(
      renderSafetyPrefix(
        fallbackLocale,
        emergencyNumber ?? resolveFallbackEmergencyNumber(input.serviceStandards),
        input.safetyTriggerId,
        input.serviceStandards,
      ),
    );
  }

  // Hard rule #2 (EU AI Act Art. 50): Mandatory AI identity disclosure on first contact & failsafe template
  if (!hasAiIdentityDisclosure(interpolatedBody)) {
    const disclosure = resolveAiDisclosureLine({
      standards: input.serviceStandards,
      language: normalizedLang,
      organizationName: input.organizationName,
    });
    parts.push(disclosure);
  }

  parts.push(interpolatedBody);

  const knowledgeRefs: string[] = [];
  if (input.verifiedKbFact && !input.isSafetyEmergency) {
    const safeFact = redactSensitiveText(input.verifiedKbFact.summary, input.extraSecrets).trim();
    if (safeFact.length > 0) {
      parts.push(safeFact);
      knowledgeRefs.push(input.verifiedKbFact.entryId);
    }
  }

  const body = parts.join('\n\n').slice(0, 1950);

  return {
    body,
    templateId,
    language: resolvedLanguage,
    knowledgeRefs,
    aiDisclosed: hasAiIdentityDisclosure(body),
    nextUpdateBy,
    nextUpdateDueAt: nextTarget.dueAtIso,
  };
}

/**
 * Renders the deterministic first reply string (thin wrapper around `composeFirstReply`).
 */
export function renderDeterministicFirstReply(input: FirstReplyInput): string {
  return composeFirstReply(input).body;
}
