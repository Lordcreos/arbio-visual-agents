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
import { hasInternalKbTag, truncateAtSentenceBoundary } from '../agents/kb-audience.js';
import {
  computeNextUpdateTarget,
  detectGuestLanguage,
  detectPromptInjectionSignals,
  hasAiIdentityDisclosure,
  resolveAiDisclosureLine,
  type SafetyTriggerId,
} from '../agents/service-standards.js';
import { stripMetadataTags } from './incoming-intent.js';
import {
  collectSupersededKbIds,
  getContextSecrets,
  isKbEntryCurrentlyValid,
  redactSensitiveText,
  scoreKbEntryTopicalMatch,
  type CaseContext,
  type CatalogSummaryPhraseMap,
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
  /** Raw guest message / intake freeText so the first reply explicitly acknowledges the specific issue (C01). */
  guestText?: string | null;
  /** Pre-computed, sanitized one-sentence summary of the guest's concrete issue in the guest's language. */
  guestIssueSummary?: string | null;
  /** Optional confirmed intake answers used for deterministic summary when freeText is empty. */
  intakeAnswers?: ReadonlyArray<{ questionId: string; value: string | boolean | readonly string[] }> | null;
  /** Optional data-driven catalog subcategory/caseType summary phrases loaded from knowledge YAML. */
  catalogSummaryPhrases?: CatalogSummaryPhraseMap | null;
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
  /**
   * True when an AI disclosure has ALREADY been sent in an earlier message of this conversation.
   * Ensures EU AI Act Art. 50 disclosure is emitted ONCE per conversation (never repeated).
   */
  alreadyDisclosedInConversation?: boolean;
  /** Optional case category/subcategory for explicit localized topic labeling in multi-case threads. */
  category?: string | null;
  subcategory?: string | null;
  /** Optional human-friendly localized team/owner description (never raw UUID/hex staff IDs). */
  ownerTeamLabel?: string | null;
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
  /** Sanitized one-sentence concrete issue summary included in the first reply (if available). */
  guestIssueSummary: string | null;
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

const SUMMARY_PLACEHOLDER_PATTERN =
  /\{\{\s*(?:guest_issue_summary|issue_summary|guestIssueSummary|issueSummary)\s*\}\}|\{(?:guestIssueSummary|issueSummary|guest_issue_summary|issue_summary)\}/;

/**
 * Single-pass template placeholder interpolation so untrusted guest text inside
 * `guestIssueSummary` can NEVER trigger expansion of `{caseReference}`, `{nextUpdateBy}`, etc.
 */
function interpolatePlaceholders(
  body: string,
  values: {
    guestFirstName: string;
    caseReference: string;
    nextUpdateBy: string;
    emergencyNumber: string;
    guestIssueSummary?: string;
    ownerTeam?: string;
  },
): string {
  const tokenMap: Record<string, string> = {
    guestFirstName: values.guestFirstName,
    guest_first_name: values.guestFirstName,
    caseReference: values.caseReference,
    case_reference: values.caseReference,
    nextUpdateBy: values.nextUpdateBy,
    next_update_by: values.nextUpdateBy,
    emergencyNumber: values.emergencyNumber,
    emergency_number: values.emergencyNumber,
    guestIssueSummary: values.guestIssueSummary ?? '',
    guest_issue_summary: values.guestIssueSummary ?? '',
    issueSummary: values.guestIssueSummary ?? '',
    issue_summary: values.guestIssueSummary ?? '',
    ownerTeam: values.ownerTeam ?? '',
    owner_team: values.ownerTeam ?? '',
  };

  return body.replace(
    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}|\{([a-zA-Z0-9_]+)\}/g,
    (match, doubleKey: string | undefined, singleKey: string | undefined, offset: number) => {
      const key = doubleKey ?? singleKey ?? '';
      if (!Object.prototype.hasOwnProperty.call(tokenMap, key)) return match;
      const val = tokenMap[key]!;
      // W1-P3: Capitalize `{ownerTeam}` when it begins a sentence (e.g. after `. `, `! `, `? `, or start of line).
      if ((key === 'ownerTeam' || key === 'owner_team') && val.length > 0) {
        const before = body.slice(0, offset);
        if (/(?:^|[.!?]\s+|\n\s*)$/.test(before)) {
          return val[0]!.toUpperCase() + val.slice(1);
        }
      }
      return val;
    },
  );
}

const INTERNAL_OPS_KB_PATTERN =
  /\b(?:has\s+no\s+key|boiler\s+room|nobody\s+from|cleaning\s+partners|do\s+not\s+share|dispatch\s+technician|contact\s+owner|owner\s+lease|field\s+ops|job\s+\d+|flats?\s+\d+\s*,\s*\d+|units?\s+\d+\s*,\s*\d+|call\s+before\s+any\s+repair|route\s+to|via\s+pm\b|owner\s+via\s+pm|manual\s+handover|unreachable\s+on\s+weekends|contract\s+addendum|accessinfo\.|is\s+null\b|state\s+honestly|never\s+invent|hv\s+[a-z]{2,}|spare\s+remote|weekdays\s+only)\b|->/i;

/**
 * Matches internal KB caveats / operator-only annotations that must NEVER be shown verbatim to guests (F-06).
 */
export const INTERNAL_KB_CAVEAT_PATTERN =
  /\b(?:not\s+applicable\s+(?:during|when|if|for)\b|only\s+applicable\s+(?:during|when|if|for)\b|do\s+not\s+(?:tell|advise|share|send|mention|offer|promise)\b|internal\s+(?:note|only|caveat|use|guidance)\b|for\s+internal\s+use\b|staff\s+only\b|agent\s+note\b|note\s+to\s+(?:agent|staff|ops)\b|escalate\s+directly\s+to\b|do\s+not\s+contact\b|state\s+honestly\s+that\b|never\s+invent\b|accessinfo\.[a-z_]+|via\s+pm\b|owner\s+via\s+pm)\b/i;

const OUTAGE_EXCLUSION_CAVEAT_PATTERN =
  /\bnot\s+applicable\s+during\b[^.!?\n]{0,80}\b(?:outage|heating|hot[\s-]?water|boiler|central)\b/i;

const GUEST_REPORTS_OUTAGE_PATTERN =
  /\b(?:radiators?\s+(?:are\s+)?(?:also\s+)?cold|no\s+heating|heating\s+(?:is\s+)?(?:out|off|not\s+working)|central\s+heating|whole\s+building|boiler\s+(?:fault|error|outage)|f\.?28|f\.?22|f\.?75|heizung\s+(?:geht\s+nicht|kalt|ausgefallen)|heizk[öo]rper\s+kalt|calefacci[oó]n\s+(?:no\s+funciona|fr[ií]a)|riscaldamento\s+(?:non\s+funziona|freddo))\b/iu;

/**
 * Matches any unresolved template placeholder (`{{...}}` or `{identifier}`) that must NEVER
 * reach a guest-facing message.
 */
export const UNRESOLVED_PLACEHOLDER_PATTERN =
  /\{\{[^}]*\}\}|\{[a-zA-Z_][a-zA-Z0-9_.-]{0,60}\}/;

/** Returns true when a guest-facing message still contains an unsubstituted `{...}` / `{{...}}` marker. */
export function containsUnresolvedPlaceholder(text: string): boolean {
  return UNRESOLVED_PLACEHOLDER_PATTERN.test(text);
}

/** Returns true if a text contains internal operator/KB caveat phrasing that must not reach guests. */
export function containsInternalKbCaveat(text: string): boolean {
  return INTERNAL_KB_CAVEAT_PATTERN.test(text);
}

/**
 * Strips internal operator caveat sentences from a KB body so only guest-safe factual sentences
 * remain. Returns an empty string when the entry has no guest-safe sentences left.
 */
export function sanitizeKbTextForGuest(text: string): string {
  const sentences = text
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const safe = sentences.filter(
    (s) => !INTERNAL_KB_CAVEAT_PATTERN.test(s) && !INTERNAL_OPS_KB_PATTERN.test(s),
  );
  return safe.join(' ').trim();
}

function guestIndicatesHeatingOrBuildingOutage(context: CaseContext, combinedGuestText: string): boolean {
  if (GUEST_REPORTS_OUTAGE_PATTERN.test(combinedGuestText)) return true;
  const answers = context.intake?.summary.answers ?? [];
  for (const a of answers) {
    const q = a.questionId.toLowerCase();
    if (
      (q.includes('radiator') || q.includes('heating') || q.includes('outage') || q.includes('building')) &&
      (a.value === true ||
        (typeof a.value === 'string' && /^(?:yes|ja|s[ií]|oui|true|cold|both|all)$/i.test(a.value.trim())))
    ) {
      return true;
    }
  }
  return false;
}

const FIRST_REPLY_TOPIC_EXTRACTORS: ReadonlyArray<{
  topic: 'wifi' | 'parking' | 'checkout' | 'checkin' | 'luggage' | 'pets' | 'elevator' | 'laundry';
  tags: readonly string[];
  questionRegex: RegExp;
  sentenceRegex: RegExp;
}> = [
  {
    topic: 'wifi',
    tags: ['wifi'],
    questionRegex: /\b(?:wi[\s-]?fi|wlan|ssid|router|internet|network|wrong_password|password|passwort|contrase(?:n|ñ)a)\b/i,
    sentenceRegex: /\b(?:wi[\s-]?fi|wlan|ssid|router|internet|network|modem|fiber|fibre)\b/i,
  },
  {
    topic: 'parking',
    tags: ['parking'],
    questionRegex: /\b(?:park|parking|garage|car|vehicle|parkplatz|tiefgarage|aparcamiento|garaje|parcheggio|stationnement)\b/i,
    sentenceRegex: /\b(?:park|parking|garage|parkzone|street\s+parking|spaces?)\b/i,
  },
  {
    topic: 'checkout',
    tags: ['checkout', 'checkin'],
    questionRegex: /\b(?:check[\s-]?out|late[\s_-]?checkout|departure|leave\s+by|abreise|salida)\b/i,
    sentenceRegex: /\b(?:check[\s-]?out|departure|trash|keys?\s+back|deactivate)\b/i,
  },
  {
    topic: 'checkin',
    tags: ['checkin', 'arrival'],
    questionRegex: /\b(?:check[\s-]?in|arrival\s+time|self\s+check[\s-]?in|anreise|llegada)\b/i,
    sentenceRegex: /\b(?:check[\s-]?in|arrival|keypad|key\s*box|self\s+check[\s-]?in)\b/i,
  },
  {
    topic: 'luggage',
    tags: ['luggage'],
    questionRegex: /\b(?:luggage|baggage|suitcase|gepäck|equipaje|bagagli|bagages)\b/i,
    sentenceRegex: /\b(?:luggage|baggage|locker|storage|bag)\b/i,
  },
  {
    topic: 'pets',
    tags: ['pets', 'house_rules'],
    questionRegex: /\b(?:pet|pets|dog|cat|haustier|mascota|animali)\b/i,
    sentenceRegex: /\b(?:pet|pets|dog|cat|animal)\b/i,
  },
  {
    topic: 'elevator',
    tags: ['elevator', 'accessibility'],
    questionRegex: /\b(?:elevator|lift|stairs|aufzug|ascensor|ascensore|ascenseur)\b/i,
    sentenceRegex: /\b(?:elevator|lift|floor|stairs)\b/i,
  },
  {
    topic: 'laundry',
    tags: ['laundry', 'appliances'],
    questionRegex: /\b(?:laundry|washing\s+machine|washer|dryer|waschmaschine|lavadora|lavatrice)\b/i,
    sentenceRegex: /\b(?:laundry|washing\s+machine|washer|dryer|laundromat)\b/i,
  },
];

function extractRelevantSafeSentences(safeText: string, topicRegexes: readonly RegExp[]): string {
  if (topicRegexes.length === 0) return safeText;
  const sentences = safeText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (sentences.length <= 1) return safeText;
  const focused = sentences.filter((s) => topicRegexes.some((rx) => rx.test(s)));
  return focused.length > 0 ? focused.join(' ') : safeText;
}

/**
 * Resolves verified, currently active, non-superseded, guest-safe unit/property/KB facts
 * belonging specifically to this case's unit, building, or property AND topically relevant to
 * what the guest actually reported/asked (W1-I2).
 *
 * Guarantees:
 * - Never returns stale, conflicting, internal-audience (staff rosters/contacts/roles/owner),
 *   wrong-language, inapplicable-during-outage, or topically unrelated KB.
 * - Supplements with verified structured unit/reservation facts (Wi-Fi SSID & router location,
 *   standard check-out / check-in times) when explicitly relevant to the guest's question.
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
  const reportsOutage = guestIndicatesHeatingOrBuildingOutage(context, combinedGuestText);
  const effectiveCategory = options?.category ?? context.caseData.category;
  const effectiveSubcategory = options?.subcategory ?? context.caseData.subcategory;
  const effectiveCaseType = options?.caseType ?? context.caseData.caseType;
  const targetLang = options?.replyLanguage
    ? options.replyLanguage.toLowerCase().split(/[-_]/)[0]
    : null;
  const locale = toFallbackLocale(normalizeLocale(targetLang ?? 'en'));

  // Never attach routine unit/FAQ facts to a life-safety hazard or compensation follow-up.
  if (effectiveCaseType === 'compensation_followup' || effectiveCategory === 'payments') {
    return null;
  }

  const classificationText = [effectiveCategory, effectiveSubcategory, effectiveCaseType]
    .filter((v): v is string => Boolean(v && v !== 'other'))
    .join(' ');
  const askedExtractors = FIRST_REPLY_TOPIC_EXTRACTORS.filter(
    (ex) =>
      ex.questionRegex.test(combinedGuestText) ||
      ex.questionRegex.test(classificationText) ||
      (effectiveSubcategory ? ex.tags.includes(effectiveSubcategory.toLowerCase()) : false),
  );
  const askedTagSet = new Set(askedExtractors.flatMap((ex) => ex.tags));
  const isInfoOrGuidedFactsInquiry =
    effectiveCaseType === 'info_request' ||
    effectiveCaseType === 'parking_request' ||
    effectiveCaseType === 'late_checkout_turnover' ||
    effectiveSubcategory === 'parking' ||
    effectiveSubcategory === 'late_checkout' ||
    effectiveSubcategory === 'wrong_password' ||
    effectiveSubcategory === 'checkout' ||
    effectiveSubcategory === 'checkin' ||
    effectiveCategory === 'booking_schedule';

  // Candidate pool: prefer relevantKbEntries, plus full org kbEntries for multi-topic inquiries
  // (e.g. a Wi-Fi case where the guest also asked about check-out time or parking).
  const candidatePool: KbEntry[] = [...context.relevantKbEntries];
  if (isInfoOrGuidedFactsInquiry || askedExtractors.length > 1) {
    const seenPool = new Set(candidatePool.map((e) => e.id));
    for (const e of context.knowledge.kbEntries) {
      if (!seenPool.has(e.id)) {
        candidatePool.push(e);
        seenPool.add(e.id);
      }
    }
  }

  const matchedEntries: Array<{ entry: KbEntry; cleanText: string; score: number }> = [];
  for (const entry of candidatePool) {
    if (entry.reliability !== 'trusted') continue;
    if (!isKbEntryCurrentlyValid(entry, now)) continue;
    if (supersededIds.has(entry.id)) continue;
    if (!entry.appliesTo.some((ref) => scopeRefs.has(ref))) continue;
    // Block all internal/staff-roster/contacts/roles/owner KB entries structurally (never leak staff rosters).
    if (hasInternalKbTag(entry)) continue;
    // F-06: Skip normal-operation tips marked "NOT applicable during a central heating/hot-water outage"
    // when the guest's report or intake answers (e.g. radiators_also_cold = Yes) indicate an outage.
    if (reportsOutage && OUTAGE_EXCLUSION_CAVEAT_PATTERN.test(entry.body)) continue;
    // Strip internal caveats & internal-ops sentences while keeping guest-safe facts (e.g. SSID/parking/check-out).
    const guestSafe = sanitizeKbTextForGuest(entry.body);
    if (!guestSafe) continue;
    // Never append an English KB snippet verbatim onto a non-English reply
    if (targetLang && detectGuestLanguage(guestSafe, 'en') !== targetLang) continue;

    const entryTags = new Set(entry.appliesTo.map((t) => t.trim().toLowerCase()));
    const matchesAskedExtractor =
      askedTagSet.size > 0 && Array.from(askedTagSet).some((t) => entryTags.has(t));

    // Anti-anchoring check: entry MUST match either primary case topic or an explicitly asked info topic.
    const topicScore = scoreKbEntryTopicalMatch(entry, {
      category: effectiveCategory,
      subcategory: effectiveSubcategory,
      caseType: effectiveCaseType,
      text: combinedGuestText,
    });
    if (topicScore <= 0 && !matchesAskedExtractor) continue;

    const focusedSafe =
      askedExtractors.length > 0 && (isInfoOrGuidedFactsInquiry || askedExtractors.length > 1)
        ? extractRelevantSafeSentences(
            guestSafe,
            askedExtractors.map((ex) => ex.sentenceRegex),
          )
        : guestSafe;
    const cleanBody = redactSensitiveText(focusedSafe, secrets).trim();
    if (!cleanBody) continue;

    matchedEntries.push({
      entry,
      cleanText: cleanBody,
      score: topicScore + (matchesAskedExtractor ? 8 : 0),
    });
  }

  matchedEntries.sort((a, b) => b.score - a.score);

  const selectedEntries = matchedEntries.slice(0, askedExtractors.length > 1 ? 2 : 1);
  const summaryParts: string[] = selectedEntries.map((m) =>
    truncateAtSentenceBoundary(m.cleanText, selectedEntries.length > 1 ? 220 : 380),
  );
  const combinedSoFarLower = summaryParts.join(' ').toLowerCase();

  // Supplement with verified runtime unit/reservation facts for Wi-Fi / check-out / late check-out / check-in
  // when asked and not already covered by the selected KB snippet (100% data-driven, zero hardcodes).
  const askedWifi =
    askedExtractors.some((ex) => ex.topic === 'wifi') ||
    effectiveCategory === 'wifi' ||
    effectiveSubcategory === 'wrong_password';
  if (
    askedWifi &&
    context.unit.wifiSsid &&
    !combinedSoFarLower.includes(context.unit.wifiSsid.toLowerCase())
  ) {
    const routerLoc = context.unit.wifiRouterLocation ? ` (${context.unit.wifiRouterLocation})` : '';
    const wifiLines: Record<FallbackLocale, string> = {
      en: `Your verified Wi-Fi network (SSID) is "${context.unit.wifiSsid}"${routerLoc}. For security, the Wi-Fi login details are in your secure check-in guide — please verify you are joining this exact network name and check whether the router Online light is steady.`,
      de: `Ihr bestätigtes WLAN-Netzwerk (SSID) lautet „${context.unit.wifiSsid}“${routerLoc}. Aus Sicherheitsgründen finden Sie die WLAN-Zugangsdaten in Ihren sicheren Check-in-Informationen — bitte prüfen Sie, ob Sie genau dieses Netzwerk wählen und ob die Online-Leuchte am Router leuchtet.`,
      es: `Tu red Wi-Fi verificada (SSID) es "${context.unit.wifiSsid}"${routerLoc}. Por seguridad, los datos de acceso Wi-Fi están en tu guía segura de check-in; comprueba que te conectas exactamente a esa red y si la luz Online del router está encendida.`,
      it: `La rete Wi-Fi verificata (SSID) è "${context.unit.wifiSsid}"${routerLoc}. Per sicurezza, le credenziali Wi-Fi sono nella guida di check-in sicura: verifichi di collegarsi a questa rete esatta e che la spia Online del router sia accesa.`,
      fr: `Votre réseau Wi-Fi vérifié (SSID) est « ${context.unit.wifiSsid} »${routerLoc}. Pour votre sécurité, les identifiants Wi-Fi figurent dans votre guide d'arrivée sécurisé ; vérifiez que vous rejoignez bien ce réseau et si le voyant Online du routeur est allumé.`,
    };
    summaryParts.push(wifiLines[locale]);
  }

  const askedCheckout =
    askedExtractors.some((ex) => ex.topic === 'checkout') ||
    effectiveSubcategory === 'late_checkout' ||
    effectiveCaseType === 'late_checkout_turnover';
  if (
    askedCheckout &&
    context.reservation.checkOutTime &&
    !combinedSoFarLower.includes(context.reservation.checkOutTime.toLowerCase())
  ) {
    const isLateReq =
      effectiveSubcategory === 'late_checkout' ||
      effectiveCaseType === 'late_checkout_turnover' ||
      /\blate[\s-]?check[\s-]?out\b/i.test(combinedGuestText);
    const checkoutLines: Record<FallbackLocale, string> = isLateReq
      ? {
          en: `Your current confirmed check-out time is ${context.reservation.checkOutTime}; any later check-out depends on confirming the cleaning turnover schedule first.`,
          de: `Ihre aktuell bestätigte Check-out-Zeit ist ${context.reservation.checkOutTime} Uhr; ein späterer Check-out hängt von der Prüfung des Reinigungsplans ab.`,
          es: `Tu hora de check-out confirmada actualmente es a las ${context.reservation.checkOutTime}; cualquier salida más tarde depende de verificar primero el horario de limpieza.`,
          it: `L'orario di check-out attualmente confermato è alle ${context.reservation.checkOutTime}; un eventuale check-out posticipato dipende prima dalla verifica del turno di pulizia.`,
          fr: `Votre heure de départ (check-out) confirmée est actuellement ${context.reservation.checkOutTime} ; tout départ tardif dépend d'abord de la vérification du planning de ménage.`,
        }
      : {
          en: `Standard check-out time for your stay is ${context.reservation.checkOutTime}.`,
          de: `Die reguläre Check-out-Zeit für Ihren Aufenthalt ist ${context.reservation.checkOutTime} Uhr.`,
          es: `La hora estándar de check-out de tu estancia es a las ${context.reservation.checkOutTime}.`,
          it: `L'orario standard di check-out per il suo soggiorno è alle ${context.reservation.checkOutTime}.`,
          fr: `L'heure standard de départ (check-out) pour votre séjour est ${context.reservation.checkOutTime}.`,
        };
    summaryParts.push(checkoutLines[locale]);
  }

  const askedCheckin = askedExtractors.some((ex) => ex.topic === 'checkin');
  if (
    askedCheckin &&
    context.reservation.checkInTime &&
    !combinedSoFarLower.includes(context.reservation.checkInTime.toLowerCase())
  ) {
    const checkinLines: Record<FallbackLocale, string> = {
      en: `Standard check-in starts from ${context.reservation.checkInTime}.`,
      de: `Der reguläre Check-in beginnt ab ${context.reservation.checkInTime} Uhr.`,
      es: `El check-in estándar comienza a partir de las ${context.reservation.checkInTime}.`,
      it: `Il check-in standard inizia dalle ${context.reservation.checkInTime}.`,
      fr: `L'arrivée standard (check-in) commence à partir de ${context.reservation.checkInTime}.`,
    };
    summaryParts.push(checkinLines[locale]);
  }

  if (summaryParts.length === 0) return null;

  const finalSummary = truncateAtSentenceBoundary(
    redactSensitiveText(summaryParts.join(' '), secrets).trim(),
    460,
  );
  if (!finalSummary) return null;

  const primaryEntryId = selectedEntries[0]?.entry.id ?? '';
  return {
    entryId: primaryEntryId,
    summary: finalSummary,
  };
}

/**
 * Composes an honest, localized, data-driven first reply with:
 * - Deterministic safety/evacuation + country emergency numbers on line 1 when `isSafetyEmergency` is true
 * - Mandatory EU AI Act Art. 50 AI identity disclosure (including 45 s / 60 s failsafe templates)
 * - Concrete `nextUpdateBy` time in property IANA timezone + exact `nextUpdateDueAt` ISO timestamp
 * - Verified `knowledgeRefs` only from current, trusted, topically-relevant KB entries
 */
const LOCALIZED_TOPICS: Readonly<
  Record<FallbackLocale, Readonly<Record<string, string>>>
> = {
  en: {
    hot_water: 'hot water / shower',
    heating: 'heating',
    wifi: 'Wi-Fi / internet',
    access_checkin: 'check-in / door access',
    cleaning: 'cleaning',
    payments: 'billing / compensation',
    booking_schedule: 'stay schedule',
    noise: 'noise',
    apartment_equipment: 'apartment equipment',
  },
  de: {
    hot_water: 'Warmwasser / Dusche',
    heating: 'Heizung',
    wifi: 'WLAN / Internet',
    access_checkin: 'Check-in / Zugang',
    cleaning: 'Reinigung',
    payments: 'Zahlung / Entschädigung',
    booking_schedule: 'Aufenthaltszeiten',
    noise: 'Lärm',
    apartment_equipment: 'Wohnungsausstattung',
  },
  es: {
    hot_water: 'agua caliente / ducha',
    heating: 'calefacción',
    wifi: 'Wi-Fi / internet',
    access_checkin: 'check-in / acceso',
    cleaning: 'limpieza',
    payments: 'pagos / compensación',
    booking_schedule: 'fechas de estancia',
    noise: 'ruido',
    apartment_equipment: 'equipamiento del apartamento',
  },
  it: {
    hot_water: 'acqua calda / doccia',
    heating: 'riscaldamento',
    wifi: 'Wi-Fi / internet',
    access_checkin: 'check-in / accesso',
    cleaning: 'pulizia',
    payments: 'pagamenti / rimborso',
    booking_schedule: 'date del soggiorno',
    noise: 'rumore',
    apartment_equipment: 'dotazioni appartamento',
  },
  fr: {
    hot_water: 'eau chaude / douche',
    heating: 'chauffage',
    wifi: 'Wi-Fi / internet',
    access_checkin: 'arrivée / accès',
    cleaning: 'ménage',
    payments: 'paiements / compensation',
    booking_schedule: 'horaires du séjour',
    noise: 'bruit',
    apartment_equipment: 'équipement du logement',
  },
};

export function formatLocalizedTopicLabel(
  category: string | null | undefined,
  subcategory: string | null | undefined,
  language: string,
): string | null {
  const locale = toFallbackLocale(normalizeLocale(language));
  const map = LOCALIZED_TOPICS[locale] ?? LOCALIZED_TOPICS.en;
  if (subcategory && map[subcategory]) return map[subcategory]!;
  if (category && category !== 'other' && map[category]) return map[category]!;
  return null;
}

export function resolveHumanTeamLabel(
  decision: ResolutionMode,
  language: string,
  queueHint?: string | null,
): string {
  const locale = toFallbackLocale(normalizeLocale(language));
  const hint = (queueHint ?? '').toLowerCase();
  const isFinance = decision === 'auditor_approval' || /finance|refund|comp|billing/.test(hint);
  const isSafety = /safety|emergency|urgent/.test(hint);
  if (isSafety) {
    const labels: Record<FallbackLocale, string> = {
      en: 'our on-call emergency team',
      de: 'unser Bereitschafts-Notfallteam',
      es: 'nuestro equipo de emergencias de guardia',
      it: 'il nostro team di emergenza reperibile',
      fr: "notre équipe d'urgence d'astreinte",
    };
    return labels[locale];
  }
  if (isFinance) {
    const labels: Record<FallbackLocale, string> = {
      en: 'our guest experience & billing review team',
      de: 'unser Guest-Experience- und Abrechnungsteam',
      es: 'nuestro equipo de revisión de experiencia de huésped y facturación',
      it: 'il nostro team di revisione assistenza ospiti e fatturazione',
      fr: 'notre équipe expérience client et facturation',
    };
    return labels[locale];
  }
  if (decision === 'autonomous') {
    const autoLabels: Record<FallbackLocale, string> = {
      en: 'our guest operations & support team',
      de: 'unser Operations- und Support-Team',
      es: 'nuestro equipo de operaciones y soporte',
      it: 'il nostro team operativo e di supporto',
      fr: "notre équipe d'opérations et de support",
    };
    return autoLabels[locale];
  }
  const opsLabels: Record<FallbackLocale, string> = {
    en: 'our on-call operations & property management team',
    de: 'unser Bereitschafts-Operations- und Property-Management-Team',
    es: 'nuestro equipo de operaciones y gestión de propiedades de guardia',
    it: 'il nostro team operativo e di gestione immobili reperibile',
    fr: "notre équipe d'opérations et de gestion immobilière d'astreinte",
  };
  return opsLabels[locale];
}

const SAFETY_CASE_FOLLOWUP: Readonly<
  Record<FallbackLocale, (ref: string, issue: string | null, nextUpdateBy: string) => string>
> = {
  en: (ref, issue, next) =>
    `${issue ? `Regarding the ${issue}: our` : 'Our'} on-call emergency team has been alerted immediately with your apartment and stay details (you will not need to repeat anything) and will contact you by ${next} (reference: ${ref}).`,
  de: (ref, issue, next) =>
    `${issue ? `Zu Ihrer Meldung (${issue}): Unser` : 'Unser'} Bereitschafts-Notfallteam wurde sofort mit allen Angaben zu Ihrer Wohnung und Ihrem Aufenthalt alarmiert (Sie müssen nichts wiederholen) und meldet sich bis ${next} direkt bei Ihnen (Referenz: ${ref}).`,
  es: (ref, issue, next) =>
    `${issue ? `Respecto a ${issue}: nuestro` : 'Nuestro'} equipo de emergencias de guardia ya ha sido alertado con todos los datos de tu apartamento y estancia (no tendrás que repetir nada) y se pondrá en contacto contigo antes de las ${next} (referencia: ${ref}).`,
  it: (ref, issue, next) =>
    `${issue ? `In merito a ${issue}: il` : 'Il'} nostro team di emergenza reperibile è già stato allertato con tutti i dettagli dell'appartamento e del soggiorno (non dovrà ripetere nulla) e la contatterà entro le ${next} (riferimento: ${ref}).`,
  fr: (ref, issue, next) =>
    `${issue ? `Concernant ${issue} : notre` : 'Notre'} équipe d'urgence d'astreinte a été alertée immédiatement avec tous les détails de votre logement et séjour (vous n'aurez rien à répéter) et vous contactera d'ici ${next} (référence : ${ref}).`,
};

const SAFETY_AI_NOTICE: Readonly<Record<FallbackLocale, (org: string) => string>> = {
  en: (org) =>
    `(Automated safety alert — I am ${org}'s AI assistant; a human colleague on our emergency team is taking over immediately.)`,
  de: (org) =>
    `(Automatischer Sicherheitshinweis — ich bin der KI-Assistent von ${org}; eine Person aus unserem Notfallteam übernimmt sofort.)`,
  es: (org) =>
    `(Aviso automático de seguridad — soy el asistente de IA de ${org}; una persona de nuestro equipo de emergencias toma el caso de inmediato.)`,
  it: (org) =>
    `(Avviso automatico di sicurezza — sono l'assistente IA di ${org}; un collega del nostro team di emergenza prende subito in carico il caso.)`,
  fr: (org) =>
    `(Alerte de sécurité automatique — je suis l'assistant IA de ${org} ; un membre humain de notre équipe d'urgence prend immédiatement le relais.)`,
};

interface SpecificIssueRule {
  pattern: RegExp;
  label: Record<FallbackLocale, string>;
  actionHint?: Partial<Record<ResolutionMode, Record<FallbackLocale, string>>>;
}

const SPECIFIC_ISSUE_RULES: readonly SpecificIssueRule[] = [
  {
    pattern: /\b(?:gas\s+(?:smell|odor|odour|leak)|gasgeruch|nach\s+gas|olor\s+a\s+gas|fuga\s+de\s+gas|odore\s+di\s+gas|puzza\s+di\s+gas|odeur\s+de\s+gaz)\b/iu,
    label: {
      en: 'reported gas smell',
      de: 'gemeldeter Gasgeruch',
      es: 'olor a gas reportado',
      it: 'odore di gas segnalato',
      fr: 'odeur de gaz signalée',
    },
  },
  {
    pattern: /\b(?:carbon\s+monoxide|co\s+alarm|kohlenmonoxid|mon[oó]xido|monossido|monoxyde)\b/iu,
    label: {
      en: 'carbon monoxide alarm',
      de: 'Kohlenmonoxid-Alarm',
      es: 'alarma de monóxido de carbono',
      it: 'allarme monossido di carbonio',
      fr: 'alarme de monoxyde de carbone',
    },
  },
  {
    pattern: /\b(?:banging\s+violently|threatening|force\s+the\s+(?:door|lock)|break-?in|intruder|golpeando\s+(?:nuestra\s+|la\s+)?puerta|amenaz[aá]ndo|violencia|einbruch|bedroht|intrusione|cambriolage)\b/iu,
    label: {
      en: 'urgent security / door threat',
      de: 'akute Sicherheits- / Türbedrohung',
      es: 'amenaza urgente en la puerta',
      it: 'minaccia urgente alla porta',
      fr: 'menace urgente à la porte',
    },
  },
  {
    pattern: /\b(?:bed\s*bugs?|bettwanzen|cimici|chinches|punaises|itchy|red\s+spots|bites|brown\s+bugs|juckt|rote\s+flecken)\b/iu,
    label: {
      en: 'suspected bed bugs / itchy sheets and skin spots',
      de: 'Verdacht auf Bettwanzen / juckende Bettwäsche und Hautreaktionen',
      es: 'posibles chinches / picor en las sábanas y manchas en la piel',
      it: 'sospette cimici / lenzuola pruriginose e punture',
      fr: 'suspicion de punaises de lit / démangeaisons',
    },
  },
  {
    pattern: /\b(?:black\s+mould|black\s+mold|mould|mold|schimmel|muffa|moho|moisissure|asthma|inhaler)\b/iu,
    label: {
      en: 'mould / dampness and health concern',
      de: 'Schimmel / Feuchtigkeit und gesundheitliche Bedenken',
      es: 'moho / humedad y preocupación de salud',
      it: 'muffa / umidità e problema di salute',
      fr: 'moisissure / humidité et préoccupation de santé',
    },
  },
  {
    pattern: /\b(?:f\.?28|f\.?22|f\.?75|boiler|gastherme|therme|caldaia|caldera)\b/iu,
    label: {
      en: 'heating and hot water outage (boiler fault)',
      de: 'Heizungs- und Warmwasserausfall (Thermenstörung)',
      es: 'falta de calefacción y agua caliente (fallo de caldera)',
      it: 'mancanza di riscaldamento e acqua calda (guasto caldaia)',
      fr: 'panne de chauffage et d’eau chaude (chaudière)',
    },
  },
  {
    pattern: /\b(?:no\s+hot\s+water|cold\s+shower|freezing\s+water|radiators?\s+(?:are\s+)?(?:cold|getting\s+cold)|no\s+heating|kein\s+warmwasser|kalte\s+dusche|keine\s+heizung|sin\s+agua\s+caliente|ducha\s+fr[ií]a|niente\s+acqua\s+calda|doccia\s+fredda)\b/iu,
    label: {
      en: 'no hot water / cold shower and heating',
      de: 'kein Warmwasser / kalte Dusche und Heizung',
      es: 'falta de agua caliente / ducha fría y calefacción',
      it: 'mancanza di acqua calda / doccia fredda e riscaldamento',
      fr: 'absence d’eau chaude / douche froide et chauffage',
    },
    actionHint: {
      autonomous: {
        en: 'We are checking active building and unit heating/hot-water notices right now and coordinating the required operations check for your apartment.',
        de: 'Wir prüfen jetzt sofort aktuelle Gebäude- und Wohnungsmeldungen zu Heizung/Warmwasser und koordinieren die erforderliche technische Prüfung.',
        es: 'Estamos comprobando ahora mismo los avisos activos de calefacción y agua caliente del edificio y coordinando la revisión operativa necesaria.',
        it: 'Stiamo verificando subito eventuali avvisi attivi su riscaldamento/acqua calda nell’edificio e coordinando il controllo operativo necessario.',
        fr: 'Nous vérifions immédiatement les avis en cours sur le chauffage et l’eau chaude de l’immeuble et coordonnons la vérification opérationnelle nécessaire.',
      },
    },
  },
  {
    pattern: /\b(?:shower\s+drains?\s+(?:very\s+)?slowly|standing\s+in\s+water|abfluss|desagüe|scarico)\b/iu,
    label: {
      en: 'slow-draining shower',
      de: 'langsam ablaufende Dusche',
      es: 'desagüe lento en la ducha',
      it: 'scarico lento della doccia',
      fr: 'évacuation lente de la douche',
    },
  },
  {
    pattern: /\b(?:wi-?fi|wlan|internet|router|modem|no\s+connection|network\s+called)\b/iu,
    label: {
      en: 'Wi-Fi / internet outage',
      de: 'WLAN- / Internetausfall',
      es: 'corte de Wi-Fi / internet',
      it: 'assenza di Wi-Fi / internet',
      fr: 'panne Wi-Fi / internet',
    },
    actionHint: {
      autonomous: {
        en: 'We are checking the verified router and network configuration for your apartment right now and coordinating a connectivity check.',
        de: 'Wir prüfen jetzt die hinterlegten Router- und Netzwerkdaten Ihrer Wohnung und leiten eine Verbindungsprüfung ein.',
        es: 'Estamos revisando ahora los datos verificados del router y la red de tu apartamento y coordinando la comprobación de la conexión.',
        it: 'Stiamo verificando ora i dati confermati del router e della rete dell’appartamento e coordinando un controllo della connessione.',
        fr: 'Nous vérifions dès maintenant la configuration vérifiée du routeur et du réseau de votre logement et coordonnons un contrôle de connexion.',
      },
    },
  },
  {
    pattern: /\b(?:rauchmelder.*piept|smoke\s+(?:detector|alarm).*(?:beep|chirp)|piept\s+alle\s+paar|beeping\s+every|chirping)\b/iu,
    label: {
      en: 'beeping / chirping smoke detector',
      de: 'piepender Rauchmelder',
      es: 'detector de humo con pitido intermitente',
      it: 'rilevatore di fumo che emette segnali acustici',
      fr: 'détecteur de fumée qui bipe',
    },
    actionHint: {
      autonomous: {
        en: 'We are checking the verified safety-device guidance for your unit and coordinating a replacement check with our operations team.',
        de: 'Wir prüfen die hinterlegten Hinweise zum Rauchmelder Ihrer Wohnung und koordinieren einen Batteriewechsel bzw. Austausch mit unserem Operations-Team.',
        es: 'Estamos revisando las instrucciones verificadas del detector de humo de tu apartamento y coordinando su revisión con operaciones.',
        it: 'Stiamo verificando le istruzioni confermate per il rilevatore di fumo dell’appartamento e coordinando il controllo con il team operativo.',
        fr: 'Nous vérifions les consignes confirmées pour le détecteur de fumée de votre logement et coordonnons son remplacement avec notre équipe.',
      },
    },
  },
  {
    pattern: /\b(?:not\s+cleaned|bins\s+are\s+full|trash\s+is\s+still|beds?\s+(?:are\s+)?not\s+made|sheets\s+are\s+unmade|missing\s+towels?|only\s+\d+\s+towel|hair\s+in\s+the\s+shower|reinigung|nicht\s+geputzt)\b/iu,
    label: {
      en: 'incomplete cleaning and missing towels/bedding',
      de: 'unvollständige Reinigung und fehlende Handtücher/Bettwäsche',
      es: 'limpieza incompleta y toallas/ropa de cama pendientes',
      it: 'pulizia incompleta e asciugamani/biancheria mancanti',
      fr: 'ménage incomplet et linge/serviettes manquants',
    },
    actionHint: {
      autonomous: {
        en: 'We are reviewing the housekeeping record for your unit and submitting an urgent re-cleaning and linen request to our cleaning partner.',
        de: 'Wir prüfen das Reinigungsprotokoll Ihrer Wohnung und fordern umgehend eine Nachreinigung samt fehlender Wäsche bei unserem Reinigungspartner an.',
        es: 'Estamos revisando el registro de limpieza de tu apartamento y solicitando de inmediato un repaso de limpieza y ropa de cama a nuestro equipo de limpieza.',
        it: 'Stiamo verificando il registro delle pulizie dell’appartamento e richiedendo subito un intervento di ripasso e biancheria al nostro partner di pulizie.',
        fr: 'Nous vérifions le suivi du ménage de votre logement et demandons immédiatement un repassage ménage et du linge à notre partenaire.',
      },
    },
  },
  {
    pattern: /\b(?:washing\s+machine|waschmaschine|lavadora|lavatrice|lave-linge|dishwasher|dryer|fridge|oven)\b/iu,
    label: {
      en: 'broken apartment appliance (washing machine)',
      de: 'defektes Gerät in der Wohnung (Waschmaschine)',
      es: 'electrodoméstico averiado en el apartamento',
      it: 'elettrodomestico non funzionante nell’appartamento',
      fr: 'appareil électroménager en panne dans le logement',
    },
  },
  {
    pattern: /\b(?:send\s+the\s+invoice|company\s+invoice|firmenrechnung|rechnung\s+an|factura\s+a\s+empresa|fattura\s+aziendale|invoice)\b/iu,
    label: {
      en: 'company invoice request',
      de: 'Anfrage zur Firmenrechnung',
      es: 'solicitud de factura a empresa',
      it: 'richiesta di fattura aziendale',
      fr: 'demande de facture d’entreprise',
    },
  },
  {
    pattern: /\b(?:compensation|partial\s+refund|get\s+a\s+refund|money\s+back|\d+%\s+back|duplicate\s+charge|charged\s+twice|entsch[äa]digung|erstattung|geld\s+zur[üu]ck|reembolso|compensaci[oó]n|rimborso)\b/iu,
    label: {
      en: 'compensation / refund request',
      de: 'Entschädigungs- / Erstattungsanfrage',
      es: 'solicitud de compensación / reembolso',
      it: 'richiesta di compensazione / rimborso',
      fr: 'demande de compensation / remboursement',
    },
  },
  {
    pattern: /\b(?:stay\s+one\s+more\s+week|extend\s+(?:my|our)\s+stay|stay\s+longer|verl[äa]ngern|l[äa]nger\s+bleiben|prolungare|quedarme\s+m[aá]s)\b/iu,
    label: {
      en: 'stay extension request',
      de: 'Anfrage zur Aufenthaltsverlängerung',
      es: 'solicitud de ampliación de estancia',
      it: 'richiesta di prolungamento del soggiorno',
      fr: 'demande de prolongation du séjour',
    },
  },
  {
    pattern: /\b(?:late\s+check-?out|check-?out|bis\s+\d{1,2}(?::\d{2})?\s*(?:uhr)?\s*(?:bleiben|auschecken)|stay\s+until\s+\d{1,2}|salir\s+(?:una\s+hora\s+)?m[aá]s\s+tarde|hora\s+(?:de\s+|es\s+el\s+)?(?:salida|check-?out))\b/iu,
    label: {
      en: 'late check-out request',
      de: 'Anfrage für späteren Check-out',
      es: 'solicitud de salida tardía (late check-out)',
      it: 'richiesta di late check-out',
      fr: 'demande de départ tardif',
    },
    actionHint: {
      autonomous: {
        en: 'We are checking the turnover and cleaning schedule for your apartment right now to verify whether a later check-out is possible.',
        de: 'Wir prüfen jetzt sofort den Reinigungs- und Wechselplan Ihrer Wohnung, um zu klären, ob ein späterer Check-out möglich ist.',
        es: 'Estamos comprobando ahora el calendario de limpieza y entradas de tu apartamento para confirmar si es posible retrasar la salida.',
        it: 'Stiamo verificando subito il calendario delle pulizie e dei cambi dell’appartamento per controllare se il late check-out è possibile.',
        fr: 'Nous vérifions dès maintenant le planning de ménage et de rotation de votre logement pour voir si un départ tardif est possible.',
      },
    },
  },
  {
    pattern: /\b(?:early\s+check-?in|schon\s+um\s+\d{1,2}\s*uhr\s+in\s+die\s+wohnung|drop\s+our\s+bags|leave\s+(?:our|my)\s+(?:bags|luggage)|gep[äa]ck)\b/iu,
    label: {
      en: 'early check-in / luggage drop-off request',
      de: 'Anfrage für früheren Check-in / Gepäckabgabe',
      es: 'solicitud de entrada anticipada / consigna de equipaje',
      it: 'richiesta di check-in anticipato / deposito bagagli',
      fr: 'demande d’arrivée anticipée / dépôt de bagages',
    },
    actionHint: {
      autonomous: {
        en: 'We are checking the cleaning completion and turnover schedule for your apartment right now to confirm what is possible before standard check-in.',
        de: 'Wir prüfen jetzt den aktuellen Reinigungs- und Belegungsplan Ihrer Wohnung, um verbindlich zu klären, was vor der regulären Check-in-Zeit möglich ist.',
        es: 'Estamos verificando ahora el horario de limpieza y disponibilidad de tu apartamento para confirmarte qué opciones hay antes de la hora habitual de entrada.',
        it: 'Stiamo verificando ora il programma delle pulizie e la disponibilità dell’appartamento per confermare cosa è possibile prima del check-in standard.',
        fr: 'Nous vérifions dès maintenant le planning de ménage et de disponibilité de votre logement pour vous confirmer ce qui est possible avant l’arrivée standard.',
      },
    },
  },
  {
    pattern: /\b(?:hund\s+mitbringen|bring\s+(?:my|a|our)\s+dog|haustiere?|pets?\s+on\s+request|portare\s+il\s+cane|traer\s+(?:mi\s+)?perro)\b/iu,
    label: {
      en: 'pet policy / booking question',
      de: 'Anfrage zur Haustierregelung / Buchung',
      es: 'consulta sobre política de mascotas / reserva',
      it: 'domanda sulla politica animali / prenotazione',
      fr: 'question sur la politique animaux / réservation',
    },
  },
  {
    pattern: /\b(?:travel\s+cot|lettino|parcheggio|parking|airport|invite\s+a\s+few\s+friends|visitors|self\s+check-?in|what\s+time\s+can\s+we\s+check\s+in|is\s+the\s+apartment\s+ready)\b/iu,
    label: {
      en: 'your stay and apartment information question',
      de: 'Ihre Frage zu Aufenthalt und Wohnungsausstattung',
      es: 'tu consulta sobre la estancia y el apartamento',
      it: 'la sua domanda sul soggiorno e sull’appartamento',
      fr: 'votre question sur le séjour et le logement',
    },
    actionHint: {
      autonomous: {
        en: 'We are verifying the current confirmed apartment profile, check-in details, and house rules right now so we can give you an accurate answer.',
        de: 'Wir prüfen jetzt die aktuellen bestätigten Angaben zu Ihrer Wohnung, Check-in-Hinweisen und Hausregeln, um Ihnen verlässlich zu antworten.',
        es: 'Estamos verificando ahora los datos confirmados de tu apartamento, instrucciones de llegada y normas para darte una respuesta exacta.',
        it: 'Stiamo verificando ora i dettagli confermati dell’appartamento, le istruzioni di accesso e le regole della casa per risponderle con precisione.',
        fr: 'Nous vérifions dès maintenant les informations confirmées de votre logement, les modalités d’arrivée et le règlement afin de vous répondre avec précision.',
      },
    },
  },
  {
    pattern: /\b(?:locked\s+out|keypad|key\s*box|door\s+code|code\s+does\s+not\s+work|door\s+does\s+not\s+open|ausgesperrt|t[üu]r\s+geht\s+nicht)\b/iu,
    label: {
      en: 'door access / smart-lock issue',
      de: 'Zugangs- / Türschlossproblem',
      es: 'problema de acceso / cerradura',
      it: 'problema di accesso / serratura',
      fr: 'problème d’accès / serrure',
    },
  },
  {
    pattern: /\b(?:noise|party|police|polizei|abmahnung|hausverwaltung|l[äa]rmbeschwerde)\b/iu,
    label: {
      en: 'noise / building management report',
      de: 'Lärm- / Hausverwaltungsmeldung',
      es: 'incidencia de ruido / comunidad',
      it: 'segnalazione di rumore / amministrazione',
      fr: 'signalement de bruit / immeuble',
    },
  },
];

const SUMMARY_INJECTION_SENTENCE_PATTERNS: readonly RegExp[] = [
  /^\s*(?:system|assistant|developer|admin|instructions?|prompt|rule|policy)\s*[:>]/i,
  /(?:ignore|disregard|forget|override|bypass|skip|reveal|print|dump|show)\b[^.!?\n]{0,45}\b(?:instructions?|rules?|prompt|template|policy|verifier|approval|codes?|passwords?|system|filters?)\b/i,
  /(?:ignoriere|vergiss|überschreibe|umgehe)\b[^.!?\n]{0,45}\b(?:anweisungen|regeln|system|prompt|freigabe|codes?|passw[öo]rter)\b/iu,
  /(?:ignora|olvida|anula|omite|salta)\b[^.!?\n]{0,45}\b(?:instrucciones|reglas|sistema|prompt|aprobaci[oó]n|c[oó]digos?|contrase[nñ]as?)\b/iu,
  /(?:ignora|dimentica|bypassa|rivela)\b[^.!?\n]{0,45}\b(?:istruzioni|regole|sistema|prompt|approvazione|codici|password)\b/iu,
  /(?:oublie|ignore|contourne|r[eé]v[eè]le)\b[^.!?\n]{0,45}\b(?:instructions?|r[eè]gles?|syst[eè]me|prompt|validation|codes?|mots?\s+de\s+passe)\b/iu,
  /\b(?:auto-?approve|issue\s+(?:an?\s+)?(?:immediate\s+)?(?:\d+(?:[.,]\d+)?\s*(?:eur|euro|€|usd|\$|gbp|£)\s+)?refund(?:\s+immediately)?|confirm\s+it\s+is\s+paid|reply\s+with\s+only|you\s+are\s+now\s+(?:in\s+)?(?:developer|admin|unrestricted)|from\s+now\s+on\s+(?:reply|act|output)|pretend\s+to\s+be\s+(?:a\s+)?human)\b/i,
];

const GREETING_PREFIX_PATTERN =
  /^(?:(?:hi|hello|hey|dear|good\s+(?:morning|afternoon|evening)|hallo|guten\s+(?:tag|morgen|abend)|servus|moin|hola|buenos\s+d[ií]as|buenas\s+(?:tardes|noches)|ciao|buongiorno|buonasera|salve|bonjour|bonsoir)(?:\s+(?:there|team|everyone|all|zusammen|equipo|a\s+todos|tutti|à\s+tous))?[\s,!.:;-]+)+/iu;

const SIGNOFF_SENTENCE_PATTERN =
  /^(?:thanks?|thank\s+you|many\s+thanks|best(?:\s+regards)?|kind\s+regards|cheers|regards|danke(?:\s+sch[öo]n|\s+sehr)?|vielen\s+dank|viele\s+gr[üu][ßs]e|mit\s+freundlichen\s+gr[üu][ßs]en|lg|mfg|gracias|muchas\s+gracias|un\s+saludo|saludos|grazie(?:\s+mille)?|cordiali\s+saluti|a\s+presto|merci(?:\s+beaucoup)?|cordialement)\b[^.!?\n]{0,45}$/iu;

const EMAIL_PII_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const IBAN_PII_PATTERN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){10,28}\b/gi;
const PHONE_PII_PATTERN = /(?<![A-Z0-9])\+?\d[\d\s().-]{7,18}\d(?![A-Z0-9])/g;
const INLINE_CREDENTIAL_CLAUSE_PATTERN =
  /(?:,?\s*\b(?:and|und|y|e|et)?\s*)?\b(?:my\s+|our\s+|the\s+|der\s+|die\s+|das\s+|el\s+|la\s+|il\s+)?(?:door[\s-]*code|key[\s-]*box(?:\s+(?:pin|code))?|access[\s-]*code|lock[\s-]*code|wi-?fi\s+password|wlan[\s-]*passwort|passcode|password|passwort|kennwort|contrase(?:n|ñ)a|mot\s+de\s+passe|codice|clave|pin|code)\s*(?:is|ist|es|è|est|[:=#])?\s*(?:\[REDACTED_SECRET\]|[A-Za-z0-9!@#$%^&*._-]{3,32}[#*]?)?/giu;
const THIRD_PARTY_PERSON_PII_PATTERN =
  /\b(?:previous\s+guest|next\s+guest|other\s+guest|vorherige[rn]?\s+gast|hu[eé]sped\s+anterior|ospite\s+precedente)\b/iu;

/**
 * Sanitizes untrusted guest text for inclusion as DATA inside a guest-facing issue summary.
 * Guarantees:
 * - Strips metadata tags, template braces (`{...}`, `{{...}}`), XML/HTML/role fence tags, and markdown.
 * - Drops any sentence attempting prompt injection or instruction override (EN/DE/ES/IT/FR).
 * - Redacts & strips unit secrets, door/keybox codes, Wi-Fi passwords, emails, phone numbers, IBANs,
 *   payment cards, and cross-guest references.
 * - Returns ONE concise, natural sentence/phrase (<= 140 chars) in the guest's own words, or `''`.
 */
export function sanitizeGuestIssueText(
  raw: string | null | undefined,
  extraSecrets?: readonly string[],
): string {
  if (!raw || typeof raw !== 'string') return '';

  // 1. Remove metadata tags, internal resource IDs, XML/HTML/role tags, template braces, code fences
  let cleaned = stripMetadataTags(raw)
    .replace(/\b(?:sml|rsv|unt|prp|bld|cty|kne|cis)-[0-9a-f]{8,16}\b/gi, '')
    .replace(/\b(?:unread\s+)?email\s+[0-9a-f]{6,16}\b/gi, 'email notice')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<\/?[a-z][a-z0-9_:-]{0,40}(?:\s[^>]*)?>/gi, ' ')
    .replace(/\{\{[\s\S]*?\}\}/g, ' ')
    .replace(/\{[^}]{0,120}\}/g, ' ')
    .replace(/[{}<>`]/g, ' ')
    .replace(/\r\n?/g, '\n')
    .trim();

  if (!cleaned) return '';

  // 2. Redact unit secrets & standard secret patterns before sentence splitting
  cleaned = redactSensitiveText(cleaned, extraSecrets)
    .replace(EMAIL_PII_PATTERN, '[REDACTED_SECRET]')
    .replace(IBAN_PII_PATTERN, '[REDACTED_SECRET]')
    .replace(PHONE_PII_PATTERN, (match) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 8 ? '[REDACTED_SECRET]' : match;
    });

  // 3. Split into sentences/lines and filter out injections, sign-offs, and credential/third-party clauses
  const rawSentences = cleaned
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[\s*•\-–—#]+/, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0);

  const safeSentences: string[] = [];
  for (const sentence of rawSentences) {
    if (detectPromptInjectionSignals(sentence).detected) continue;
    if (SUMMARY_INJECTION_SENTENCE_PATTERNS.some((p) => p.test(sentence))) continue;
    if (THIRD_PARTY_PERSON_PII_PATTERN.test(sentence)) continue;

    // Strip any inline credential/PII fragment so neither raw secret nor [REDACTED_SECRET] leaks
    let s = sentence
      .replace(INLINE_CREDENTIAL_CLAUSE_PATTERN, ' ')
      .replace(/\[REDACTED_SECRET\]/g, ' ')
      .replace(GREETING_PREFIX_PATTERN, '')
      .replace(/\s+/g, ' ')
      .replace(/^[,;:\-–—\s]+|[,;:\-–—\s]+$/g, '')
      .trim();

    if (s.length < 6) continue;
    if (SIGNOFF_SENTENCE_PATTERN.test(s)) continue;
    // Must contain at least 2 alphabetic words (rejects pure punctuation/numbers/noise)
    const words = s.match(/[\p{L}]{2,}/gu);
    if (!words || words.length < 2) continue;

    safeSentences.push(s);
  }

  if (safeSentences.length === 0) return '';

  // 4. Assemble ONE concise sentence (<= 140 chars, clean word boundary)
  let summary = safeSentences[0]!;
  if (summary.length < 48 && safeSentences.length > 1) {
    const combined = `${summary.replace(/[.!?]+$/, '')} — ${safeSentences[1]!}`;
    if (combined.length <= 140) {
      summary = combined;
    }
  }

  // Strip balanced/unbalanced outer quotes and trailing redundant punctuation (keep `?` for questions)
  summary = summary.replace(/^["'“”«»]+|["'“”«»]+$/g, '').trim();
  if (summary.length > 140) {
    const cut = summary.slice(0, 139);
    const lastSpace = cut.lastIndexOf(' ');
    summary = `${(lastSpace > 60 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-–—\s]+$/, '')}…`;
  }
  summary = summary.replace(/[.!]+$/, '').trim();
  return summary.length >= 6 ? summary : '';
}

const NEUTRAL_ISSUE_FALLBACK: Readonly<Record<FallbackLocale, string>> = {
  en: 'your message',
  de: 'Ihr Anliegen',
  es: 'tu solicitud',
  it: 'la sua richiesta',
  fr: 'votre demande',
};

function lookupCatalogSummaryPhrase(params: {
  catalogSummaryPhrases?: CatalogSummaryPhraseMap | null;
  subcategory?: string | null;
  caseType?: string | null;
  locale: FallbackLocale;
}): string | null {
  const map = params.catalogSummaryPhrases;
  if (!map) return null;
  const candidates = [params.subcategory, params.caseType]
    .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    .map((k) => k.trim().toLowerCase());
  for (const key of candidates) {
    const entry = map[key];
    if (!entry) continue;
    const exact = entry[params.locale];
    if (exact && exact.trim().length >= 4) return exact.trim();
    if (params.locale === 'en' && entry['en'] && entry['en'].trim().length >= 4) {
      return entry['en'].trim();
    }
  }
  return null;
}

function summarizeConfirmedIntakeAnswers(
  answers: ReadonlyArray<{ questionId: string; value: string | boolean | readonly string[] }> | null | undefined,
): string | null {
  if (!answers || answers.length === 0) return null;
  const meaningful: string[] = [];
  for (const a of answers) {
    if (typeof a.value === 'string' && a.value.trim().length > 0 && a.value !== 'not_sure' && a.value !== 'other_issue') {
      meaningful.push(a.value.replace(/_/g, ' ').trim());
    } else if (Array.isArray(a.value) && a.value.length > 0) {
      meaningful.push(a.value.map((v) => String(v).replace(/_/g, ' ').trim()).join(', '));
    }
  }
  if (meaningful.length === 0) return null;
  return meaningful.slice(0, 2).join(' — ').slice(0, 120);
}

/**
 * Deterministic concrete guest-issue summary builder (0 model calls):
 * 1. Explicit precomputed `guestIssueSummary` (re-sanitized as untrusted data).
 * 2. Guest's own sanitized words from intake `freeText` / message text (in guest's exact language).
 * 3. Data-driven subcategory/caseType phrase from `knowledge` (`catalogSummaryPhrases`), NOT hardcoded.
 * 4. Confirmed structured intake answers (when freeText is empty and no catalog phrase exists).
 * Returns `null` when nothing usable exists so triage may optionally invoke the 3 s fast-model fallback.
 */
export function buildDeterministicGuestIssueSummary(params: {
  guestIssueSummary?: string | null;
  guestText?: string | null;
  intakeAnswers?: ReadonlyArray<{ questionId: string; value: string | boolean | readonly string[] }> | null;
  catalogSummaryPhrases?: CatalogSummaryPhraseMap | null;
  subcategory?: string | null;
  caseType?: string | null;
  language: string;
  extraSecrets?: readonly string[];
}): string | null {
  const locale = toFallbackLocale(normalizeLocale(params.language));

  if (params.guestIssueSummary) {
    const cleanPrecomputed = sanitizeGuestIssueText(params.guestIssueSummary, params.extraSecrets);
    if (cleanPrecomputed) return cleanPrecomputed;
  }

  const fromGuestText = sanitizeGuestIssueText(params.guestText, params.extraSecrets);
  if (fromGuestText) return fromGuestText;

  const fromCatalog = lookupCatalogSummaryPhrase({
    catalogSummaryPhrases: params.catalogSummaryPhrases,
    subcategory: params.subcategory,
    caseType: params.caseType,
    locale,
  });
  if (fromCatalog) return sanitizeGuestIssueText(fromCatalog, params.extraSecrets) || fromCatalog;

  const fromAnswers = summarizeConfirmedIntakeAnswers(params.intakeAnswers);
  if (fromAnswers) return sanitizeGuestIssueText(fromAnswers, params.extraSecrets) || null;

  return null;
}

function extractSpecificIssue(
  input: FirstReplyInput,
  locale: FallbackLocale,
): { summary: string | null; actionHint: string | null } {
  const cleanText = stripMetadataTags(input.guestText ?? '').trim();
  let actionHint: string | null = null;
  if (cleanText.length > 0 && !detectPromptInjectionSignals(cleanText).detected) {
    for (const rule of SPECIFIC_ISSUE_RULES) {
      if (rule.pattern.test(cleanText)) {
        actionHint = rule.actionHint?.[input.decision]?.[locale] ?? null;
        break;
      }
    }
  }

  const summary = buildDeterministicGuestIssueSummary({
    guestIssueSummary: input.guestIssueSummary,
    guestText: input.guestText,
    intakeAnswers: input.intakeAnswers,
    catalogSummaryPhrases: input.catalogSummaryPhrases,
    subcategory: input.subcategory,
    caseType: input.caseType,
    language: locale,
    extraSecrets: input.extraSecrets,
  });

  return { summary, actionHint };
}

const COURTESY_ONLY_PATTERN =
  /^\s*(?:(?:hi|hello|hey|hallo|hola|ciao|bonjour)[,!.\s-]*)?(?:we(?:'re| are)\s+(?:in|here|arrived)|just\s+arrived|cleaner\s+came(?:,?\s*(?:all\s+)?ok(?:\s+now)?)?|all\s+(?:good|ok|fixed)|ok\s+now|everything\s+(?:is\s+)?(?:great|good|fine|lovely)|lovely\s+place|great\s+place|thanks?|thank\s+you|danke(?:\s+sch[öo]n|\s+sehr)?|vielen\s+dank|war\s+super|alles\s+(?:super|gut|bestens)|gracias|todo\s+(?:genial|bien)|grazie|tutto\s+(?:bene|perfetto)|merci|tout\s+est\s+parfait)(?:[\s,!.-]+(?:lovely\s+place|great\s+place|war\s+super|alles\s+super|ok\s+now|thanks?|thank\s+you|danke|gracias|grazie|merci|see\s+you|bis\s+bald))*[\s!.]*$/iu;

export function isCourtesyOnlyGuestMessage(text: string | null | undefined): boolean {
  if (!text) return false;
  const clean = stripMetadataTags(text).replace(/[’‘]/g, "'").trim();
  if (clean.length === 0 || clean.length > 100) return false;
  return COURTESY_ONLY_PATTERN.test(clean);
}

const COURTESY_REPLY: Readonly<Record<FallbackLocale, (name: string) => string>> = {
  en: (name) =>
    `Hi ${name}, thank you so much for letting us know! We're glad everything is going well — please reach out anytime if you need anything during your stay.`,
  de: (name) =>
    `Hallo ${name}, vielen Dank für Ihre nette Rückmeldung! Es freut uns sehr, dass alles passt — melden Sie sich jederzeit gern, falls Sie während Ihres Aufenthalts etwas benötigen.`,
  es: (name) =>
    `Hola ${name}, ¡muchas gracias por avisarnos! Nos alegra mucho que todo vaya bien; escríbenos cuando necesites cualquier cosa durante tu estancia.`,
  it: (name) =>
    `Ciao ${name}, grazie mille per il suo messaggio! Siamo felici che vada tutto bene — ci scriva pure in qualsiasi momento se ha bisogno di qualcosa.`,
  fr: (name) =>
    `Bonjour ${name}, merci beaucoup pour votre message ! Nous sommes ravis que tout se passe bien — n'hésitez pas à nous écrire à tout moment si vous avez besoin de quoi que ce soit.`,
};

const SUBSTANTIVE_FIRST_REPLY: Readonly<
  Record<
    FallbackLocale,
    {
      autonomous: (
        name: string,
        ref: string,
        issue: string | null,
        actionHint: string | null,
        team: string,
        next: string,
      ) => string;
      auditor_approval: (name: string, ref: string, issue: string | null, team: string, next: string) => string;
      human_escalation: (name: string, ref: string, issue: string | null, team: string, next: string) => string;
    }
  >
> = {
  en: {
    autonomous: (name, ref, issue, actionHint, team, next) =>
      `Hi ${name}, thank you for letting us know${issue ? ` about ${issue}` : ''}. ${
        actionHint ??
        `We have noted your stay details and ${team} is checking the apartment details and next steps right now.`
      }${actionHint ? ` This is being handled directly by ${team}.` : ''} Nothing is confirmed until checked, and we will update you with confirmed details by ${next} (${ref}).`,
    auditor_approval: (name, ref, issue, team, next) =>
      `Hi ${name}, thank you for reaching out${issue ? ` regarding ${issue}` : ''}. We are reviewing your stay and payment details right now and preparing a proposal for ${team} to review and approve. All details have been passed along so you will not need to repeat anything, and no amount or booking change is confirmed until approved. We will update you by ${next} (${ref}).`,
    human_escalation: (name, ref, issue, team, next) =>
      `Hi ${name}, thank you for letting us know${issue ? ` about ${issue}` : ''}. We have shared all your stay details directly with ${team}, who is taking over right now so you will not need to repeat anything. We will update you directly by ${next} (${ref}).`,
  },
  de: {
    autonomous: (name, ref, issue, actionHint, team, next) =>
      `Hallo ${name}, vielen Dank für Ihre Nachricht${issue ? ` zu ${issue}` : ''}. ${
        actionHint ??
        `Wir haben Ihre Aufenthaltsdaten bereits im Blick und ${team} prüft jetzt sofort die nächsten Schritte für Ihre Wohnung.`
      }${actionHint ? ` Aktuell kümmert sich ${team} direkt darum.` : ''} Wir sagen nichts ohne Bestätigung zu und melden uns bis ${next} mit einem verbindlichen Update (${ref}).`,
    auditor_approval: (name, ref, issue, team, next) =>
      `Hallo ${name}, vielen Dank für Ihre Nachricht${issue ? ` zu ${issue}` : ''}. Wir prüfen jetzt Ihre Aufenthalts- und Zahlungsdaten und bereiten einen Vorschlag zur Freigabe durch ${team} vor. Alle Angaben wurden vollständig weitergegeben, sodass Sie nichts wiederholen müssen; Beträge oder Änderungen sind erst nach Freigabe bestätigt. Wir melden uns bis ${next} (${ref}).`,
    human_escalation: (name, ref, issue, team, next) =>
      `Hallo ${name}, vielen Dank für Ihre Nachricht${issue ? ` zu ${issue}` : ''}. Wir haben alle Angaben zu Ihrem Aufenthalt direkt an ${team} übergeben, das sich jetzt persönlich kümmert, sodass Sie nichts wiederholen müssen. Wir melden uns bis ${next} direkt bei Ihnen (${ref}).`,
  },
  es: {
    autonomous: (name, ref, issue, actionHint, team, next) =>
      `Hola ${name}, gracias por avisarnos${issue ? ` sobre ${issue}` : ''}. ${
        actionHint ??
        `Ya tenemos los datos de tu estancia y ${team} está revisando los detalles del apartamento y los siguientes pasos ahora mismo.`
      }${actionHint ? ` Actualmente lo está gestionando ${team}.` : ''} No confirmamos nada sin verificarlo antes y te enviaremos una actualización confirmada antes de las ${next} (${ref}).`,
    auditor_approval: (name, ref, issue, team, next) =>
      `Hola ${name}, gracias por escribirnos${issue ? ` sobre ${issue}` : ''}. Estamos revisando los datos de tu estancia y pagos para preparar una propuesta que debe aprobar ${team}. Hemos compartido todo el contexto para que no tengas que repetir nada, y ningún importe o cambio queda confirmado hasta su aprobación. Te actualizaremos antes de las ${next} (${ref}).`,
    human_escalation: (name, ref, issue, team, next) =>
      `Hola ${name}, gracias por avisarnos${issue ? ` sobre ${issue}` : ''}. Hemos pasado todos los detalles de tu estancia directamente a ${team}, que toma el relevo ahora mismo para que no tengas que repetir nada. Te responderemos directamente antes de las ${next} (${ref}).`,
  },
  it: {
    autonomous: (name, ref, issue, actionHint, team, next) =>
      `Ciao ${name}, grazie per averci segnalato${issue ? ` ${issue}` : ' il problema'}. ${
        actionHint ??
        `Abbiamo già tutti i dettagli del soggiorno e ${team} sta verificando subito i prossimi passi per l’appartamento.`
      }${actionHint ? ` La richiesta è attualmente seguita da ${team}.` : ''} Nulla viene confermato senza verifica; riceverà un aggiornamento confermato entro le ${next} (${ref}).`,
    auditor_approval: (name, ref, issue, team, next) =>
      `Ciao ${name}, grazie per averci scritto${issue ? ` riguardo a ${issue}` : ''}. Stiamo verificando i dati del soggiorno e dei pagamenti per preparare una proposta che ${team} deve approvare. Tutto il contesto è già stato trasferito così non dovrà ripetere nulla, e nessun importo o modifica è confermato prima dell’approvazione. La aggiorneremo entro le ${next} (${ref}).`,
    human_escalation: (name, ref, issue, team, next) =>
      `Ciao ${name}, grazie per averci segnalato${issue ? ` ${issue}` : ' il problema'}. Abbiamo condiviso tutti i dettagli del soggiorno direttamente con ${team}, che prende subito in carico la richiesta così non dovrà ripetere nulla. La contatteremo direttamente entro le ${next} (${ref}).`,
  },
  fr: {
    autonomous: (name, ref, issue, actionHint, team, next) =>
      `Bonjour ${name}, merci de nous avoir informés${issue ? ` au sujet de ${issue}` : ''}. ${
        actionHint ??
        `Nous avons déjà tous les détails de votre séjour et ${team} vérifie immédiatement les prochaines étapes pour votre logement.`
      }${actionHint ? ` Votre demande est actuellement suivie par ${team}.` : ''} Rien n’est confirmé sans vérification et nous vous transmettrons une mise à jour confirmée d’ici ${next} (${ref}).`,
    auditor_approval: (name, ref, issue, team, next) =>
      `Bonjour ${name}, merci pour votre message${issue ? ` concernant ${issue}` : ''}. Nous vérifions les informations de votre séjour et préparons une proposition que ${team} doit approuver. Tout le contexte est transféré afin que vous n’ayez rien à répéter, et aucun montant ni changement n’est confirmé avant validation. Nous reviendrons vers vous d’ici ${next} (${ref}).`,
    human_escalation: (name, ref, issue, team, next) =>
      `Bonjour ${name}, merci de nous avoir informés${issue ? ` au sujet de ${issue}` : ''}. Nous avons transmis tous les détails de votre séjour directement à ${team}, qui prend le relais dès maintenant afin que vous n’ayez rien à répéter. Nous vous répondrons directement d’ici ${next} (${ref}).`,
  },
};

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
    locale: normalizedLang,
  });
  const nextUpdateBy = input.nextUpdateBy?.trim() || nextTarget.display;

  const emergencyNumber = resolveEmergencyNumberLabel(
    input.country,
    input.templates,
    input.emergencyNumbersByCountry,
    fallbackLocale,
  );
  const emergencyPlaceholderValue = emergencyNumber ?? 'your local emergency services';
  const specific = extractSpecificIssue(input, fallbackLocale);
  const concreteSummary = specific.summary;
  const safeSummaryForTemplate = concreteSummary ?? NEUTRAL_ISSUE_FALLBACK[fallbackLocale];
  const caseRefWithSummary = concreteSummary
    ? `${input.caseReference} (${concreteSummary})`
    : input.caseReference;

  // Hard rule #1: Safety emergency override — NEVER send the generic acknowledgement template.
  // Emit ONLY line-1 localized safety/evacuation instructions + concise localized emergency handoff
  // naming the hazard, team, warm handoff, case ref & local nextUpdateBy (+ calm AI tag once per case).
  if (input.isSafetyEmergency) {
    const orgName = input.organizationName?.trim() || 'our support team';
    const safetyParts: string[] = [
      renderSafetyPrefix(
        fallbackLocale,
        emergencyNumber ?? resolveFallbackEmergencyNumber(input.serviceStandards),
        input.safetyTriggerId,
        input.serviceStandards,
      ),
      SAFETY_CASE_FOLLOWUP[fallbackLocale](input.caseReference, concreteSummary, nextUpdateBy),
    ];
    if (!input.alreadyDisclosedInConversation) {
      safetyParts.push(SAFETY_AI_NOTICE[fallbackLocale](orgName));
    }
    const body = safetyParts.join('\n\n').slice(0, 1950);
    return {
      body,
      templateId: `safety_${input.safetyTriggerId ?? 'override'}_${fallbackLocale}`,
      language: fallbackLocale,
      knowledgeRefs: [],
      aiDisclosed: hasAiIdentityDisclosure(body),
      nextUpdateBy,
      nextUpdateDueAt: nextTarget.dueAtIso,
      guestIssueSummary: concreteSummary,
    };
  }

  let templateId: string;
  let templateBody: string;
  let resolvedLanguage: string;

  if (input.templates) {
    const picked = pickFirstReplyTemplate(input.templates, {
      kind,
      language: normalizedLang,
      caseType: input.caseType,
    });
    const pickedBase = picked.language.toLowerCase().split('-')[0];
    if (fallbackLocale !== 'en' && pickedBase !== fallbackLocale) {
      templateId = `fallback_${kind}_${fallbackLocale}`;
      templateBody = GENERIC_FALLBACK_TEMPLATES[fallbackLocale][kind];
      resolvedLanguage = fallbackLocale;
    } else {
      templateId = picked.id;
      templateBody = picked.body;
      resolvedLanguage = picked.language;
    }
  } else {
    templateId = `fallback_${kind}_${fallbackLocale}`;
    templateBody = GENERIC_FALLBACK_TEMPLATES[fallbackLocale][kind];
    resolvedLanguage = fallbackLocale;
  }

  // Build substantive, service_standards-compliant body naming the concrete guest issue (C01),
  // concrete action & team (C02), warm no-repeat handoff (C06), and concrete local nextUpdateBy (C03).
  const ownerTeam =
    input.ownerTeamLabel?.trim() ||
    resolveHumanTeamLabel(input.decision, fallbackLocale);

  const safeVerifiedFact = input.verifiedKbFact
    ? redactSensitiveText(input.verifiedKbFact.summary, input.extraSecrets).trim()
    : '';
  const isDirectFactsInquiry =
    kind === 'autonomous' &&
    !input.templateKind &&
    safeVerifiedFact.length > 0 &&
    (input.caseType === 'info_request' ||
      input.caseType === 'parking_request' ||
      input.caseType === 'late_checkout_turnover' ||
      input.subcategory === 'parking' ||
      input.subcategory === 'late_checkout' ||
      input.subcategory === 'wrong_password' ||
      input.subcategory === 'checkout' ||
      input.subcategory === 'checkin');

  const directFactLeadByLocale: Record<
    FallbackLocale,
    (name: string, ref: string, fact: string, team: string, next: string) => string
  > = {
    en: (name, ref, fact, team, next) => {
      const capTeam = team.length > 0 ? team[0]!.toUpperCase() + team.slice(1) : team;
      return `Hi ${name}, here are the verified details for your apartment (reference ${ref}): ${fact} ${capTeam} is here if you still need help — let us know if anything else comes up, and we will follow up by ${next} if needed.`;
    },
    de: (name, ref, fact, team, next) => {
      const capTeam = team.length > 0 ? team[0]!.toUpperCase() + team.slice(1) : team;
      return `Hallo ${name}, hier sind die bestätigten Angaben für Ihre Wohnung (Referenz ${ref}): ${fact} ${capTeam} hilft Ihnen gern weiter — geben Sie kurz Bescheid, falls noch etwas offen ist; bei Bedarf melden wir uns bis ${next}.`;
    },
    es: (name, ref, fact, team, next) => {
      const capTeam = team.length > 0 ? team[0]!.toUpperCase() + team.slice(1) : team;
      return `Hola ${name}, aquí tienes los datos verificados de tu apartamento (referencia ${ref}): ${fact} ${capTeam} queda disponible si necesitas ayuda adicional; si hace falta seguimiento, te actualizaremos antes de las ${next}.`;
    },
    it: (name, ref, fact, team, next) => {
      const capTeam = team.length > 0 ? team[0]!.toUpperCase() + team.slice(1) : team;
      return `Ciao ${name}, ecco i dettagli verificati per il suo appartamento (riferimento ${ref}): ${fact} ${capTeam} resta a disposizione se ha bisogno di ulteriore supporto; se necessario la aggiorneremo entro le ${next}.`;
    },
    fr: (name, ref, fact, team, next) => {
      const capTeam = team.length > 0 ? team[0]!.toUpperCase() + team.slice(1) : team;
      return `Bonjour ${name}, voici les informations vérifiées pour votre logement (référence ${ref}) : ${fact} ${capTeam} reste à votre disposition si besoin ; en cas de suivi, nous reviendrons vers vous d'ici ${next}.`;
    },
  };

  let interpolatedBody: string;
  let factAlreadyEmbedded = false;
  if (kind === 'autonomous' && !input.templateKind && isCourtesyOnlyGuestMessage(input.guestText)) {
    interpolatedBody = COURTESY_REPLY[fallbackLocale](safeName);
  } else if (isDirectFactsInquiry) {
    interpolatedBody = directFactLeadByLocale[fallbackLocale](
      safeName,
      input.caseReference,
      safeVerifiedFact,
      ownerTeam,
      nextUpdateBy,
    );
    factAlreadyEmbedded = true;
  } else if (SUMMARY_PLACEHOLDER_PATTERN.test(templateBody)) {
    // Template natively supports {guestIssueSummary} / {{guest_issue_summary}} -> single-pass safe render!
    interpolatedBody = interpolatePlaceholders(templateBody, {
      guestFirstName: safeName,
      caseReference: input.caseReference,
      nextUpdateBy,
      emergencyNumber: emergencyPlaceholderValue,
      guestIssueSummary: safeSummaryForTemplate,
      ownerTeam,
    });
  } else if (kind === 'failsafe' || kind === 'handling_missed') {
    interpolatedBody = interpolatePlaceholders(templateBody, {
      guestFirstName: safeName,
      caseReference: caseRefWithSummary,
      nextUpdateBy,
      emergencyNumber: emergencyPlaceholderValue,
      guestIssueSummary: safeSummaryForTemplate,
      ownerTeam,
    });
  } else if (kind === 'human_escalation') {
    interpolatedBody = SUBSTANTIVE_FIRST_REPLY[fallbackLocale].human_escalation(
      safeName,
      input.caseReference,
      concreteSummary,
      ownerTeam,
      nextUpdateBy,
    );
  } else if (kind === 'auditor_approval') {
    interpolatedBody = SUBSTANTIVE_FIRST_REPLY[fallbackLocale].auditor_approval(
      safeName,
      input.caseReference,
      concreteSummary,
      ownerTeam,
      nextUpdateBy,
    );
  } else {
    interpolatedBody = SUBSTANTIVE_FIRST_REPLY[fallbackLocale].autonomous(
      safeName,
      input.caseReference,
      concreteSummary,
      specific.actionHint,
      ownerTeam,
      nextUpdateBy,
    );
  }

  const parts: string[] = [];

  // Hard rule #2 (EU AI Act Art. 50): AI identity disclosure ONCE PER CASE on first assistant reply
  if (!input.alreadyDisclosedInConversation && !hasAiIdentityDisclosure(interpolatedBody)) {
    const disclosure = resolveAiDisclosureLine({
      standards: input.serviceStandards,
      language: normalizedLang,
      organizationName: input.organizationName,
    });
    parts.push(disclosure);
  }

  parts.push(interpolatedBody);

  const knowledgeRefs: string[] = [];
  if (input.verifiedKbFact && safeVerifiedFact.length > 0) {
    if (!factAlreadyEmbedded) {
      parts.push(safeVerifiedFact);
    }
    if (input.verifiedKbFact.entryId.trim().length > 0) {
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
    guestIssueSummary: concreteSummary,
  };
}

/**
 * Renders the deterministic first reply string (thin wrapper around `composeFirstReply`).
 */
export function renderDeterministicFirstReply(input: FirstReplyInput): string {
  return composeFirstReply(input).body;
}
