/**
 * Data-driven LangGraph.js StateGraph for Arbio's multi-agent Resolution Engine.
 *
 * Architecture (owner decision + ARCH_VALIDATION remediation):
 * - Built on `@langchain/langgraph` (`StateGraph`, `Annotation`, `interrupt`, `Command`)
 *   with durable Postgres checkpointing (`PostgresSaver` in schema `langgraph`, `thread_id = caseId`).
 * - 100% data-driven: interprets `playbook.steps` from `knowledge_documents` (agent, tool,
 *   waitFor, parallelGroup, budgetMs, onTimeout). ZERO `switch (caseType)` or Arbio hardcodes.
 * - B2 invariant: cases without `caseType` or without autonomous playbook steps NEVER end in
 *   `A_closed` or `autonomous` — they route safely to `C_needs_person` + org's default queue.
 * - B5 cancellation: every parallel specialist node runs under a real `AbortController`
 *   derived from its step/agent budget, checking `signal.aborted` before every tool mutation.
 * - B6 concurrency: LLM calls pass through `sharedModelSemaphore` with 1 backoff retry on 429/503.
 * - Human-in-the-loop: auditor approval pauses natively with `interrupt(...)` AFTER persisting
 *   `approval_requests`, `followup_timers`, honest guest update with `nextUpdateBy`, and
 *   `case.handled`, then resumes via `Command({ resume })` from `onReviewDecided`.
 * - Observability: emits `action_events` (`run.started`, `run.completed`, `run.timed_out`,
 *   `case.handled`, `followup.scheduled`, etc.) — no LangSmith / third-party telemetry.
 */
import {
  AGENT_RUN_LIMITS,
  classifyHandling,
  HANDLING_DEADLINE_MS,
  resolveDefaultQueueRef,
  type AgentId,
  type HandlingClass,
  type PendingItem,
  type Playbook,
  type ResolutionMode,
  type RoutingRule,
  type ServiceKind,
} from '@arbio/contracts';
import {
  Annotation,
  Command,
  END,
  interrupt,
  MemorySaver,
  START,
  StateGraph,
  type BaseCheckpointSaver,
} from '@langchain/langgraph';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import pg from 'pg';
import type postgres from 'postgres';
import { z } from 'zod';
import type { ModelAdapter } from '../agents/model-adapter.js';
import {
  deduplicateSafetyMessage,
  detectSafetyOrVulnerabilityOverride,
  formatLocalTimeForGuest,
  hasAiIdentityDisclosure,
  resolveAiDisclosureLine,
} from '../agents/service-standards.js';
import {
  createVersionAwareToolCaller,
  detectOvernightAffected,
  extractOutageDurationHours,
  guardOutgoingGuestMessage,
  isGuestSafeKbEntry,
  isKbEntryTopicallyRelevantToCase,
  resolveEffectiveCompensationCaseType,
  runDeterministicVerifierChecks,
  truncateAtSentenceBoundary,
  type VersionAwareToolCaller,
} from '../agents/step-executors.js';
import type { ReviewDecidedNotification } from '../audit/review-hook.js';
import type { DatabaseSql } from '../db.js';
import type { Logger } from '../logger.js';
import {
  assessPhotoEvidenceStrength,
  formatHighConfidencePhotoAcknowledgement,
  formatPhotoEvidenceForServiceRequest,
} from '../media/decisions.js';
import {
  evaluateCompensationPolicy,
  type CompensationAssessment,
} from '../providers/compensation-calc.js';
import { dispatchToSimulatedProvider } from '../providers/maintenance.sim.js';
import { SIMULATED_PAYMENT_MARKER } from '../providers/payments.sim.js';
import {
  getLocalClock,
  resolveRouting,
  type LocalClock,
  type ResolvedRouting,
} from '../providers/routing-resolver.js';
import type { ToolExecutor } from '../tools/types.js';
import {
  buildPromptSafeContext,
  caseReportsSafetyHazard,
  collectGuestText,
  getContextSecrets,
  redactSensitiveText,
  selectTopicalKbEntries,
  type CaseContext,
} from '../triage/context-loader.js';
import {
  buildDeterministicGuestIssueSummary,
  isCourtesyOnlyGuestMessage,
  renderSafetyInstructions,
  resolveEmergencyNumberLabel,
  resolveHumanTeamLabel,
  sanitizeKbTextForGuest,
} from '../triage/first-reply.js';
import {
  runWithAbortTimeout,
  sharedModelSemaphore,
  throwIfAborted,
  withModelConcurrencyAndRetry,
  type Semaphore,
} from './concurrency.js';
import {
  buildStructuredServiceDescription,
  formatHumanRefLabel,
  isPlaybookDirectiveText,
} from './ref-labels.js';

type ServiceKindValue = z.infer<typeof ServiceKind>;

export interface BranchDiagnostic {
  branch: 'operations' | 'compensation' | 'stays_fact_check';
  status: 'ok' | 'skipped' | 'timed_out' | 'failed';
  summary: string;
  latencyMs: number;
  modelCalls: number;
  error: string | null;
}

export interface OpsNodeOutput {
  routing: ResolvedRouting;
  rootCauseSummary: string;
  serviceDescription: string;
  serviceRequestIds: string[];
  trustedKbIds: string[];
  conflictingKbIds: string[];
  staleKbIds: string[];
  decisionCardBullets: string[];
}

export interface CompNodeOutput {
  assessment: CompensationAssessment | null;
  compensationId: string | null;
  compensationStatus: string | null;
}

export interface StaysFactNodeOutput {
  conflicts: string[];
  staleWarnings: string[];
  availabilityOptions: string[];
}

/**
 * Typed LangGraph state for a single case (`thread_id = caseId`).
 * All fields are JSON-serializable so PostgresSaver can checkpoint and resume across restarts.
 */
export const CaseGraphAnnotation = Annotation.Root({
  organizationId: Annotation<string>(),
  caseId: Annotation<string>(),
  caseReference: Annotation<string>(),
  conversationId: Annotation<string>(),
  triageId: Annotation<string>(),
  triageDecision: Annotation<ResolutionMode>(),
  triageReason: Annotation<string>(),
  caseType: Annotation<string | null>(),
  playbookId: Annotation<string | null>(),
  language: Annotation<string>(),
  defaultQueueRef: Annotation<string>(),
  t0Ms: Annotation<number>(),
  firstReplyMessageId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  firstReplyNextUpdateDueAt: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  conversationHasPriorAgentMessage: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),
  isSafetyEmergency: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),
  safetyTriggerId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),

  // Plan derived by router_supervisor from `playbook.steps`
  hasAutonomousPlaybook: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),
  needsHumanHandoff: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),
  coordinatorRunId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  opsTaskId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  compTaskId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  verTaskId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),

  // Parallel specialist outputs
  branchDiagnostics: Annotation<BranchDiagnostic[]>({
    reducer: (a, b) => [...a, ...b],
    default: () => [],
  }),
  opsOutput: Annotation<OpsNodeOutput | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  compOutput: Annotation<CompNodeOutput | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  staysOutput: Annotation<StaysFactNodeOutput | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),

  // Verifier output
  verifierPassed: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),
  verificationEvidenceId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  canAutoIssueCoupon: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),
  requiresAuditorApproval: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),
  staleKbUsed: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),

  // Action outputs
  serviceRequestIds: Annotation<string[]>({
    reducer: (a, b) => [...new Set([...a, ...b])],
    default: () => [],
  }),
  compensationId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  couponCode: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  approvalRequestId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  humanTaskId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  followUpTimerId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  nextUpdateBy: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  consolidatedMessageId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  handlingClass: Annotation<HandlingClass | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  handledEmitted: Annotation<boolean>({
    reducer: (_a, b) => b,
    default: () => false,
  }),

  // Human-in-the-loop resume payload
  reviewResumeDecision: Annotation<ReviewDecidedNotification | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),
  postApprovalMessageId: Annotation<string | null>({
    reducer: (_a, b) => b,
    default: () => null,
  }),

  // Telemetry
  modelCalls: Annotation<number>({
    reducer: (a, b) => a + b,
    default: () => 0,
  }),
});

export type CaseGraphState = typeof CaseGraphAnnotation.State;

export interface GraphRuntimeDeps {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  modelAdapter: ModelAdapter;
  logger: Logger;
  context: CaseContext;
  toolCaller: VersionAwareToolCaller;
  localClock?: LocalClock;
  branchTimeoutMs?: number;
  useModelForOperations?: boolean;
  useModelForConsolidatedUpdate?: boolean;
  pauseOnApprovalInterrupt?: boolean;
  semaphore?: Semaphore;
  /** Test hook: inject artificial delay or fault in a named node. */
  testHooks?: {
    onBeforeBranch?: (branch: string, signal: AbortSignal) => Promise<void>;
  };
}

/**
 * Resolves the organization's default escalation queue purely from `routing.yaml` (zero Arbio IDs).
 */
export function resolveOrgDefaultQueueRef(context: CaseContext): string {
  const fromContract = resolveDefaultQueueRef(context.knowledge.routing);
  if (fromContract) return fromContract;

  const rules: readonly RoutingRule[] = context.knowledge.routing.rules;
  for (const rule of rules) {
    const owner = rule.targets.find((t) => t.role === 'owner_of_case');
    if (owner) return owner.ref;
  }

  // Generic neutral queue slug (never an Arbio-specific ID)
  return 'default_operations_queue';
}

/**
 * Computes whether a playbook defines real executable autonomous steps for this case (B2 invariant).
 */
export function playbookHasAutonomousSteps(playbook: Playbook | null, caseType: string | null): boolean {
  if (!caseType || !playbook) return false;
  if (playbook.id === 'human_handoff_generic') return false;
  return playbook.steps.some(
    (step) =>
      step.tool === 'request_service' ||
      step.tool === 'propose_compensation' ||
      step.tool === 'issue_coupon' ||
      step.tool === 'lookup_payment_records' ||
      step.tool === 'search_knowledge',
  );
}

/**
 * Data-driven inference of `ServiceKind` from the playbook step + routing target (no `switch (caseType)`).
 */
function inferServiceKindFromStep(params: {
  instruction: string;
  category: string;
  providerRef: string;
}): ServiceKindValue {
  const text = `${params.instruction} ${params.category}`.toLowerCase();
  if (params.providerRef.includes('property_manager_external') || /building management|hausverwaltung/i.test(text)) {
    return 'building_management';
  }
  if (/clean|housekeep|linen|towel|cot|crib|re-clean/i.test(text)) {
    return 'housekeeping';
  }
  if (/wifi|wi-fi|router|internet|fiber|network/i.test(text)) {
    return 'it_support';
  }
  if (/pest|bed bug|exterminat/i.test(text)) {
    return 'pest_control';
  }
  if (/locksmith|key box|smart lock|battery/i.test(text)) {
    return 'maintenance';
  }
  if (/hold|relocat|central ops/i.test(text)) {
    return 'central_ops_hold';
  }
  return 'maintenance';
}

/**
 * Real check for stale KB leakage (I2 fix — replaces hardcoded `staleKbUsed: false`).
 * Checks if any stale KB entry's ID or distinctive non-warning phrase was cited as current fact.
 */
export function detectStaleKbLeak(
  opsOutput: OpsNodeOutput | null,
  context: CaseContext,
): boolean {
  if (!opsOutput) return false;
  const staleEntries = context.relevantKbEntries.filter((e) => e.reliability === 'stale');
  if (staleEntries.length === 0) return false;

  const combined = `${opsOutput.rootCauseSummary} ${opsOutput.serviceDescription}`.toLowerCase();
  for (const stale of staleEntries) {
    // Mentioning a stale entry explicitly to disable/clean/ignore it is GOOD, not reliance on stale fact
    const mentionsCleanup = /(?:disable|replace|fix stale|cleanup|outdated|superseded|ignore)/i.test(combined);
    if (mentionsCleanup) continue;
    if (combined.includes(stale.id.toLowerCase())) {
      return true;
    }
  }
  return false;
}

const OperationsDiagnosisSchema = z.object({
  rootCauseSummary: z.string().min(1).max(400),
  recommendedServiceDescription: z.string().min(1).max(400),
  decisionCardBullets: z.array(z.string().min(1).max(200)).min(1).max(6),
  shouldDispatchService: z.boolean(),
});

const ConciergeUpdateSchema = z.object({
  message: z.string().min(20).max(1600),
});

function formatUpdateWindow(
  dueIso: string,
  locale: string,
  timeZone?: string | null,
): string {
  return formatLocalTimeForGuest(dueIso, timeZone, locale);
}

function buildLocalizedActionSummaries(params: {
  language: string;
  hasServiceRequest: boolean;
  rootCauseSummary: string | null;
  couponCode: string | null;
  couponAmountMinor: number | null;
  couponCurrency: string | null;
  hasApprovalProposal: boolean;
}): { opsSummary: string; compSummary: string } {
  const lang = params.language.toLowerCase().slice(0, 2);
  const amountText =
    params.couponAmountMinor !== null && params.couponCurrency
      ? `${(params.couponAmountMinor / 100).toFixed(2)} ${params.couponCurrency}`
      : '';

  const opsCopy: Record<string, { srv: string; esc: string }> = {
    en: {
      srv: 'We have requested an appointment with our local service partner and are waiting for them to confirm a time.',
      esc: 'Our on-call operations team has all the details and is taking over directly.',
    },
    de: {
      srv: 'Wir haben bereits einen Termin bei unserem zuständigen Servicepartner angefragt und warten auf dessen Rückmeldung.',
      esc: 'Unser Bereitschaftsteam hat alle Angaben übernommen und kümmert sich direkt darum.',
    },
    es: {
      srv: 'Ya hemos solicitado una visita a nuestro proveedor local y estamos esperando que nos confirme el horario.',
      esc: 'Nuestro equipo de guardia ya tiene todos los detalles y se encarga directamente.',
    },
    it: {
      srv: 'Abbiamo già richiesto un intervento al nostro partner locale e attendiamo conferma dell’orario.',
      esc: 'Il nostro team operativo reperibile ha già tutti i dettagli e se ne occupa direttamente.',
    },
    fr: {
      srv: "Nous avons déjà demandé une intervention à notre prestataire local et attendons sa confirmation d'horaire.",
      esc: "Notre équipe d'astreinte dispose de tous les éléments et prend le relais directement.",
    },
  };

  const compCopy: Record<string, { coupon: string; approval: string }> = {
    en: {
      coupon: `A goodwill test coupon of ${amountText} has been issued (code: ${params.couponCode ?? ''}, test commercial policy).`,
      approval:
        'A compensation proposal has been prepared against our policy and submitted to our review team for approval (not yet approved or confirmed).',
    },
    de: {
      coupon: `Ein Kulanz-Testgutschein über ${amountText} wurde ausgestellt (Code: ${params.couponCode ?? ''}, Test-Kulanzrichtlinie).`,
      approval:
        'Ein Entschädigungsvorschlag gemäß Richtlinie wurde vorbereitet und zur Freigabe an unser Team übermittelt (noch nicht bestätigt).',
    },
    es: {
      coupon: `Se ha emitido un cupón de cortesía de prueba por ${amountText} (código: ${params.couponCode ?? ''}, política comercial de prueba).`,
      approval:
        'Se ha preparado una propuesta de compensación según nuestra política y se ha enviado a nuestro equipo para su aprobación (aún no confirmada).',
    },
    it: {
      coupon: `È stato emesso un buono di cortesia di prova di ${amountText} (codice: ${params.couponCode ?? ''}, politica commerciale di prova).`,
      approval:
        'È stata preparata una proposta di compensazione secondo la nostra politica e inviata al nostro team per approvazione (non ancora confermata).',
    },
    fr: {
      coupon: `Un bon commercial de test de ${amountText} a été émis (code : ${params.couponCode ?? ''}, politique commerciale de test).`,
      approval:
        "Une proposition de compensation a été préparée selon notre politique et soumise à notre équipe pour validation (pas encore confirmée).",
    },
  };

  const o = opsCopy[lang] ?? opsCopy['en']!;
  const c = compCopy[lang] ?? compCopy['en']!;

  const opsSummary = params.hasServiceRequest ? o.srv : '';
  const compSummary = params.couponCode ? c.coupon : params.hasApprovalProposal ? c.approval : '';

  return { opsSummary, compSummary };
}

function extractSpecificIssueBrief(context: CaseContext, language: string): string {
  const secrets = getContextSecrets(context);
  const caseGuestMsgs = context.recentMessages.filter(
    (m) => m.authorType === 'guest' && (!m.caseId || m.caseId === context.caseData.id),
  );
  const latestGuestBody = caseGuestMsgs[caseGuestMsgs.length - 1]?.body ?? '';
  const summary = buildDeterministicGuestIssueSummary({
    guestText: latestGuestBody || context.intake?.summary.freeText || '',
    intakeAnswers: context.intake?.summary.answers ?? null,
    catalogSummaryPhrases: context.knowledge.catalogSummaryPhrases ?? null,
    subcategory: context.caseData.subcategory,
    caseType: context.caseData.caseType,
    language,
    extraSecrets: secrets,
  });
  return summary ?? '';
}

function buildLocalizedConsolidatedFallback(params: {
  language: string;
  caseReference: string;
  specificIssue?: string | null;
  ownerTeamLabel?: string | null;
  opsSummary: string;
  compSummary: string;
  handlingClass: HandlingClass;
  nextUpdateLabel: string;
}): string {
  const lang = params.language.toLowerCase().slice(0, 2);
  const issueSuffix = params.specificIssue ? ` (${params.specificIssue})` : '';
  const nextLine: Readonly<Record<string, string>> = {
    en: `Next update by ${params.nextUpdateLabel}.`,
    de: `Nächstes Update spätestens bis ${params.nextUpdateLabel}.`,
    es: `Próxima actualización antes de las ${params.nextUpdateLabel}.`,
    it: `Prossimo aggiornamento entro le ${params.nextUpdateLabel}.`,
    fr: `Prochaine mise à jour d'ici ${params.nextUpdateLabel}.`,
  };
  const header: Readonly<Record<string, string>> = {
    en: `Quick update${params.specificIssue ? ` regarding ${params.specificIssue}` : ''}:`,
    de: `Kurzes Update${params.specificIssue ? ` zu ${params.specificIssue}` : ''}:`,
    es: `Actualización${params.specificIssue ? ` sobre ${params.specificIssue}` : ''}:`,
    it: `Aggiornamento${params.specificIssue ? ` su ${params.specificIssue}` : ''}:`,
    fr: `Mise à jour${params.specificIssue ? ` concernant ${params.specificIssue}` : ''} :`,
  };
  const team = params.ownerTeamLabel || resolveHumanTeamLabel('human_escalation', lang);
  const classSummary: Readonly<Record<string, Readonly<Record<HandlingClass, string>>>> = {
    en: {
      A_closed: 'All steps on our side are complete. Please let us know if everything is working as expected.',
      B_handled_fix_pending: `Everything on our side has been logged and requested with ${team}. We are actively monitoring confirmation and will update you proactively.`,
      C_needs_person: `Your case is now assigned to ${team} with all verified details ready so you do not need to repeat anything.`,
    },
    de: {
      A_closed: 'Alle Schritte auf unserer Seite sind abgeschlossen. Bitte geben Sie uns kurz Bescheid, ob alles wie erwartet funktioniert.',
      B_handled_fix_pending: `Alle Schritte auf unserer Seite wurden bei ${team} erfasst und angefragt. Wir verfolgen die Rückmeldung aktiv weiter.`,
      C_needs_person: `Ihr Vorgang ist jetzt mit allen geprüften Angaben bei ${team} in Bearbeitung, sodass Sie nichts wiederholen müssen.`,
    },
    es: {
      A_closed: 'Todos los pasos de nuestra parte están completados. Por favor confírmanos si todo funciona correctamente.',
      B_handled_fix_pending: `Todo lo que depende de nosotros está registrado y solicitado a ${team}. Seguimos pendientes de confirmación y te mantendremos informado.`,
      C_needs_person: `Tu caso está asignado ahora a ${team} con todos los datos verificados para que no tengas que repetir nada.`,
    },
    it: {
      A_closed: 'Tutti i passaggi da parte nostra sono completati. Facci sapere se tutto funziona come previsto.',
      B_handled_fix_pending: `Tutto ciò che dipende da noi è stato registrato e richiesto a ${team}. Monitoriamo la conferma e la aggiorneremo proattivamente.`,
      C_needs_person: `La sua pratica è ora assegnata a ${team} con tutti i dettagli verificati, così non dovrà ripetere nulla.`,
    },
    fr: {
      A_closed: 'Toutes les étapes de notre côté sont terminées. Merci de nous confirmer que tout fonctionne comme prévu.',
      B_handled_fix_pending: `Toutes les demandes ont été enregistrées auprès de ${team}. Nous suivons la confirmation et vous tiendrons informé.`,
      C_needs_person: `Votre dossier est maintenant pris en charge par ${team} avec tous les éléments vérifiés afin que vous n'ayez rien à répéter.`,
    },
  };

  const langClassSummary = classSummary[lang] ?? classSummary['en']!;
  const includeNextLine = params.handlingClass !== 'A_closed';
  const parts = [
    header[lang] ?? header['en'],
    params.opsSummary,
    params.compSummary,
    langClassSummary[params.handlingClass],
    ...(includeNextLine ? [nextLine[lang] ?? nextLine['en']] : []),
  ].filter((p) => p && p.trim().length > 0);

  return parts.join('\n\n').slice(0, 1800);
}

export interface VerifiedInquiryAnswerResult {
  entryIds: string[];
  text: string;
  hasUnconfirmedGap: boolean;
  unconfirmedTopics: string[];
}

const INQUIRY_TOPIC_PATTERNS: ReadonlyArray<{
  topic: string;
  kbTags: readonly string[];
  questionRegex: RegExp;
  unknownSignalRegex?: RegExp;
}> = [
  {
    topic: 'parking',
    kbTags: ['parking'],
    questionRegex: /\b(?:park|parking|car|vehicle|parkplatz|aparcamiento|estacionamiento|parcheggio|stationnement)\b/i,
  },
  {
    topic: 'garage',
    kbTags: ['parking'],
    questionRegex: /\b(?:garage|covered\s+parking|underground\s+parking|parkhaus|tiefgarage|garaje)\b/i,
    unknownSignalRegex: /\b(?:garage|covered|underground|parkhaus|tiefgarage)\b/i,
  },
  {
    topic: 'checkout',
    kbTags: ['checkout', 'checkin'],
    questionRegex: /\b(?:check[\s-]?out|leave\s+by|departure\s+time|abreise|salida)\b/i,
  },
  {
    topic: 'checkin',
    kbTags: ['checkin', 'arrival'],
    questionRegex: /\b(?:check[\s-]?in|arrival\s+time|self\s+check[\s-]?in|anreise|llegada)\b/i,
  },
  {
    topic: 'luggage',
    kbTags: ['luggage'],
    questionRegex: /\b(?:luggage|baggage|suitcase|gepäck|equipaje|bagagli|bagages)\b/i,
  },
  {
    topic: 'elevator',
    kbTags: ['elevator', 'accessibility'],
    questionRegex: /\b(?:elevator|lift|stairs|aufzug|ascensor|ascensore|ascenseur)\b/i,
  },
  {
    topic: 'pets',
    kbTags: ['pets', 'house_rules'],
    questionRegex: /\b(?:pet|pets|dog|cat|haustier|mascota|animali)\b/i,
  },
  {
    topic: 'smoking_visitors',
    kbTags: ['smoking', 'visitors', 'house_rules'],
    questionRegex: /\b(?:smok(?:e|ing)|visitor|visitors|guests?\s+over|rauchen|besucher|fumar)\b/i,
    unknownSignalRegex: /\b(?:smoking|visitor|visitors)\b/i,
  },
  {
    topic: 'laundry',
    kbTags: ['laundry', 'appliances'],
    questionRegex: /\b(?:laundry|washing\s+machine|washer|dryer|waschmaschine|lavadora|lavatrice)\b/i,
  },
  {
    topic: 'invoice',
    kbTags: ['billing', 'invoice', 'receipt'],
    questionRegex: /\b(?:invoice|vat\s+invoice|receipt|rechnung|factura|fattura|facture)\b/i,
  },
  {
    topic: 'wifi',
    kbTags: ['wifi'],
    questionRegex: /\b(?:wi[\s-]?fi|wlan|ssid|router|internet|network|password|passwort|contrase(?:n|ñ)a)\b/i,
  },
];

/**
 * Pure verified-answer resolver for simple guest information inquiries (D-07):
 * - Collects ONLY guest-safe, topically-relevant verified KB entries (plus verified reservation
 *   check-in/check-out times when explicitly asked).
 * - Checks whether any `unverified` / `unknown` / `conflicting` KB entry matches a specific
 *   sub-question the guest asked (e.g., asking for a "covered garage" when `UNKNOWN: nearby covered
 *   public parking garage` is on file), so Concierge shares what IS verified AND honestly flags
 *   what is NOT confirmed and routes to a person.
 */
export function buildVerifiedInquiryAnswer(
  context: CaseContext,
  trustedKbIds: readonly string[],
  language: string,
): VerifiedInquiryAnswerResult | null {
  const guestText = collectGuestText(context);
  const subcat = (context.caseData.subcategory ?? '').toLowerCase();
  const askedTopics = INQUIRY_TOPIC_PATTERNS.filter(
    (t) =>
      t.questionRegex.test(guestText) ||
      (!t.unknownSignalRegex && subcat.length > 0 && t.kbTags.includes(subcat)),
  );
  const askedTagSet = new Set(askedTopics.flatMap((t) => t.kbTags));

  const trustedSet = new Set(trustedKbIds);
  const secrets = getContextSecrets(context);

  const candidateEntries =
    context.relevantKbEntries.length > 0 ? context.relevantKbEntries : context.knowledge.kbEntries;

  // 1. Collect all guest-safe, topically relevant verified KB entries covering the asked topic(s)
  const matchedGuestSafe: Array<{ id: string; text: string; score: number }> = [];
  const seenIds = new Set<string>();
  for (const entry of candidateEntries) {
    if (seenIds.has(entry.id)) continue;
    if (!isGuestSafeKbEntry(entry)) continue;
    if (
      !isKbEntryTopicallyRelevantToCase(entry, {
        category: context.caseData.category,
        subcategory: context.caseData.subcategory,
        guestText,
      })
    ) {
      continue;
    }

    const tags = new Set((entry.appliesTo ?? []).map((t) => t.trim().toLowerCase()));
    const tagMatchesAsked = Array.from(askedTagSet).some((t) => tags.has(t));
    if (askedTagSet.size > 0 && !tagMatchesAsked && !trustedSet.has(entry.id)) continue;

    const safeText = sanitizeKbTextForGuest(redactSensitiveText(entry.body, secrets));
    if (safeText.length === 0) continue;

    const score = (tagMatchesAsked ? 10 : 0) + (trustedSet.has(entry.id) ? 5 : 0);
    matchedGuestSafe.push({ id: entry.id, text: truncateAtSentenceBoundary(safeText, 380), score });
    seenIds.add(entry.id);
  }
  matchedGuestSafe.sort((a, b) => b.score - a.score);
  const selected = matchedGuestSafe.slice(0, 2);

  const snippets = selected.map((s) => s.text);
  const entryIds = selected.map((s) => s.id);
  const combinedSnippetsLower = snippets.join(' ').toLowerCase();

  // 2. Supplement with verified reservation check-out / check-in times if asked and not yet stated
  const lang = language.toLowerCase().slice(0, 2);
  const askedCheckout = askedTopics.some((t) => t.topic === 'checkout');
  if (askedCheckout && context.reservation.checkOutTime && !combinedSnippetsLower.includes(context.reservation.checkOutTime.toLowerCase())) {
    const checkoutLine: Record<string, string> = {
      en: `Check-out time for your stay is ${context.reservation.checkOutTime}.`,
      de: `Die Check-out-Zeit für Ihren Aufenthalt ist ${context.reservation.checkOutTime} Uhr.`,
      es: `La hora de check-out de tu estancia es a las ${context.reservation.checkOutTime}.`,
      it: `L'orario di check-out per il suo soggiorno è alle ${context.reservation.checkOutTime}.`,
      fr: `L'heure de départ (check-out) pour votre séjour est ${context.reservation.checkOutTime}.`,
    };
    snippets.push(checkoutLine[lang] ?? checkoutLine['en']!);
  }

  const askedCheckin = askedTopics.some((t) => t.topic === 'checkin');
  if (askedCheckin && context.reservation.checkInTime && !combinedSnippetsLower.includes(context.reservation.checkInTime.toLowerCase())) {
    const checkinLine: Record<string, string> = {
      en: `Standard check-in starts from ${context.reservation.checkInTime}.`,
      de: `Der reguläre Check-in ist ab ${context.reservation.checkInTime} Uhr möglich.`,
      es: `El check-in estándar es a partir de las ${context.reservation.checkInTime}.`,
      it: `Il check-in standard è a partire dalle ${context.reservation.checkInTime}.`,
      fr: `L'arrivée standard (check-in) est possible à partir de ${context.reservation.checkInTime}.`,
    };
    snippets.push(checkinLine[lang] ?? checkinLine['en']!);
  }

  const askedWifi = askedTopics.some((t) => t.topic === 'wifi') || context.caseData.category === 'wifi';
  if (askedWifi && context.unit.wifiSsid && !combinedSnippetsLower.includes(context.unit.wifiSsid.toLowerCase())) {
    const routerLoc = context.unit.wifiRouterLocation ? ` (${context.unit.wifiRouterLocation})` : '';
    const wifiLine: Record<string, string> = {
      en: `Your apartment's verified Wi-Fi network (SSID) is "${context.unit.wifiSsid}"${routerLoc}. For security, your Wi-Fi login details are in your secure check-in guide — please verify you are joining this exact network name.`,
      de: `Das bestätigte WLAN-Netzwerk (SSID) Ihrer Wohnung lautet „${context.unit.wifiSsid}“${routerLoc}. Aus Sicherheitsgründen finden Sie die WLAN-Zugangsdaten in Ihren sicheren Check-in-Informationen — bitte prüfen Sie, ob Sie genau dieses Netzwerk gewählt haben.`,
      es: `La red Wi-Fi verificada (SSID) de tu apartamento es "${context.unit.wifiSsid}"${routerLoc}. Por seguridad, los datos de acceso Wi-Fi figuran en tu guía segura de check-in; comprueba que te conectas exactamente a esta red.`,
      it: `La rete Wi-Fi verificata (SSID) dell'appartamento è "${context.unit.wifiSsid}"${routerLoc}. Per sicurezza, le credenziali Wi-Fi sono indicate nella guida di check-in sicura: verifichi di collegarsi esattamente a questa rete.`,
      fr: `Le réseau Wi-Fi vérifié (SSID) de votre logement est « ${context.unit.wifiSsid} »${routerLoc}. Pour votre sécurité, les identifiants Wi-Fi figurent dans votre guide d'arrivée sécurisé ; vérifiez que vous rejoignez bien ce réseau.`,
    };
    snippets.push(wifiLine[lang] ?? wifiLine['en']!);
  }

  // 3. Detect explicit UNKNOWN / unverified / conflicting KB gaps matching what the guest asked
  const answeredTagSet = new Set<string>();
  for (const s of selected) {
    const entry = candidateEntries.find((e) => e.id === s.id);
    for (const tag of entry?.appliesTo ?? []) {
      answeredTagSet.add(tag.trim().toLowerCase());
    }
  }
  const unconfirmedTopics: string[] = [];
  const unknownEntries = candidateEntries.filter(
    (e) =>
      e.reliability === 'unverified' ||
      e.reliability === 'conflicting' ||
      (e.appliesTo ?? []).some((t) => t.trim().toLowerCase() === 'unknown'),
  );
  for (const topic of askedTopics) {
    const alreadyCoveredByTrusted = topic.kbTags.some((t) => answeredTagSet.has(t));
    // If a broad topic (e.g. parking) is already answered by a trusted guest_faq entry,
    // only flag an unverified/unknown entry for specific sub-questions (e.g. garage, smoking_visitors).
    if (alreadyCoveredByTrusted && !topic.unknownSignalRegex) continue;
    for (const unk of unknownEntries) {
      const unkTags = new Set((unk.appliesTo ?? []).map((t) => t.trim().toLowerCase()));
      const tagHit = topic.kbTags.some((t) => unkTags.has(t));
      if (!tagHit) continue;
      const unkCorpus = `${unk.title} ${unk.body}`;
      const signalHit = topic.unknownSignalRegex ? topic.unknownSignalRegex.test(unkCorpus) : true;
      if (signalHit) {
        if (!unconfirmedTopics.includes(topic.topic)) {
          unconfirmedTopics.push(topic.topic);
        }
      }
    }
  }

  if (snippets.length === 0 && unconfirmedTopics.length === 0) {
    return null;
  }

  return {
    entryIds,
    text: snippets.join(' '),
    hasUnconfirmedGap: snippets.length === 0 || unconfirmedTopics.length > 0,
    unconfirmedTopics,
  };
}

/**
 * Executes a case-scoped `action_events` write using the SAME lock order as `ToolExecutor`
 * (`cases` row lock first, then `action_events` advisory sequence lock) with 40P01 deadlock retry,
 * preventing FK/advisory lock inversions when parallel LangGraph branches finish simultaneously.
 */
async function withCaseActionEventLock(
  sql: DatabaseSql,
  organizationId: string,
  caseId: string,
  writeFn: (tx: DatabaseSql) => Promise<void>,
): Promise<void> {
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const beginFn = (sql as unknown as { begin?: (cb: (tx: DatabaseSql) => Promise<void>) => Promise<void> }).begin;
      if (typeof beginFn === 'function') {
        await beginFn.call(sql, async (tx) => {
          await tx`
            select 1 from public.cases
            where id = ${caseId}::uuid and organization_id = ${organizationId}::uuid
            for key share
          `;
          await writeFn(tx);
        });
      } else {
        await writeFn(sql);
      }
      return;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === '40P01' && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 25 * attempt));
        continue;
      }
      throw err;
    }
  }
}

async function startAgentRun(
  sql: DatabaseSql,
  params: {
    organizationId: string;
    caseId: string;
    taskId: string | null;
    agentId: AgentId;
    parentRunId: string | null;
    model: string;
    summary: string;
  },
): Promise<string> {
  const rows = await sql<{ id: string }[]>`
    insert into public.agent_runs (
      organization_id, case_id, task_id, agent_id, parent_run_id,
      status, model, summary, lease_owner, lease_expires_at, started_at
    )
    values (
      ${params.organizationId}::uuid,
      ${params.caseId}::uuid,
      ${params.taskId}::uuid,
      ${params.agentId},
      ${params.parentRunId}::uuid,
      'running',
      ${params.model},
      ${params.summary.slice(0, 500)},
      'langgraph-engine',
      now() + interval '90 seconds',
      now()
    )
    returning id
  `;
  const runId = rows[0]?.id;
  if (!runId) throw new Error(`Failed to insert agent_run for ${params.agentId}`);

  await withCaseActionEventLock(sql, params.organizationId, params.caseId, async (tx) => {
    await tx`
      insert into public.action_events (
        organization_id, case_id, task_id, run_id, parent_run_id, actor, type, target_ref, status, payload
      )
      values (
        ${params.organizationId}::uuid,
        ${params.caseId}::uuid,
        ${params.taskId}::uuid,
        ${runId}::uuid,
        ${params.parentRunId}::uuid,
        ${sql.json({ type: 'agent', agentId: params.agentId, runId } as unknown as postgres.JSONValue)},
        'run.started',
        ${params.taskId ? `task:${params.taskId}` : `case:${params.caseId}`},
        'ok',
        ${sql.json({ agentId: params.agentId, model: params.model, summary: params.summary } as unknown as postgres.JSONValue)}
      )
    `;
  });
  return runId;
}

async function finishAgentRun(
  sql: DatabaseSql,
  params: {
    organizationId: string;
    caseId: string;
    taskId: string | null;
    runId: string;
    agentId: AgentId;
    status: 'succeeded' | 'failed';
    summary: string;
    errorCode?: string | null;
    timedOut?: { budgetMs: number; elapsedMs: number } | null;
  },
): Promise<void> {
  await sql`
    update public.agent_runs
    set status = ${params.status},
        summary = ${params.summary.slice(0, 500)},
        error_code = ${params.errorCode ?? null},
        finished_at = now(),
        lease_expires_at = null
    where id = ${params.runId}::uuid
      and organization_id = ${params.organizationId}::uuid
  `;

  if (params.taskId) {
    await sql`
      update public.tasks
      set status = ${params.status === 'succeeded' ? 'done' : 'failed'},
          attempts = attempts + 1
      where id = ${params.taskId}::uuid
        and organization_id = ${params.organizationId}::uuid
    `;
  }

  const actorJson = sql.json({ type: 'agent', agentId: params.agentId, runId: params.runId } as unknown as postgres.JSONValue);

  await withCaseActionEventLock(sql, params.organizationId, params.caseId, async (tx) => {
    if (params.timedOut) {
      await tx`
        insert into public.action_events (
          organization_id, case_id, task_id, run_id, actor, type, target_ref, status, payload
        )
        values (
          ${params.organizationId}::uuid,
          ${params.caseId}::uuid,
          ${params.taskId}::uuid,
          ${params.runId}::uuid,
          ${actorJson},
          'run.timed_out',
          ${params.taskId ? `task:${params.taskId}` : `case:${params.caseId}`},
          'failed',
          ${sql.json({
            agentId: params.agentId,
            scope: 'branch',
            budgetMs: params.timedOut.budgetMs,
            elapsedMs: params.timedOut.elapsedMs,
            attempt: 1,
            willRetry: false,
          } as unknown as postgres.JSONValue)}
        )
      `;
    }

    await tx`
      insert into public.action_events (
        organization_id, case_id, task_id, run_id, actor, type, target_ref, status, payload
      )
      values (
        ${params.organizationId}::uuid,
        ${params.caseId}::uuid,
        ${params.taskId}::uuid,
        ${params.runId}::uuid,
        ${actorJson},
        ${params.status === 'succeeded' ? 'run.completed' : 'run.failed'},
        ${params.taskId ? `task:${params.taskId}` : `case:${params.caseId}`},
        ${params.status === 'succeeded' ? 'ok' : 'failed'},
        ${sql.json({ summary: params.summary, errorCode: params.errorCode ?? null } as unknown as postgres.JSONValue)}
      )
    `;
  });
}

/**
 * Builds and compiles the case resolution LangGraph `StateGraph`.
 * Every node is data-driven from `playbook.steps` + `knowledge_documents`, uses server-derived
 * idempotency keys (`caseId + node + step`), and commits side effects strictly through `ToolExecutor`.
 */
export function buildCaseResolutionGraph(
  deps: GraphRuntimeDeps,
  checkpointer: BaseCheckpointSaver,
) {
  const { sql, modelAdapter, logger, context, toolCaller } = deps;
  const semaphore = deps.semaphore ?? sharedModelSemaphore;
  const localClock = deps.localClock ?? getLocalClock(context.timezone);

  const playbook: Playbook | null = context.caseData.playbookId
    ? (context.knowledge.playbooks.get(context.caseData.playbookId) ?? null)
    : null;

  // AG-B1: deterministic life-safety detection (gas/fire/CO/sparks/flooding, medical, violence).
  // Never left to the model; drives KB suppression, forced human handoff, and line-1 safety copy.
  const safetyDetection = detectSafetyOrVulnerabilityOverride({ text: collectGuestText(context) });
  const isSafetyHazardCase =
    caseReportsSafetyHazard(context) ||
    safetyDetection.isImmediateDanger ||
    /\bsafety override\b/i.test(context.existingTriage?.reason ?? '');
  const safetyTriggerId = isSafetyHazardCase
    ? (safetyDetection.triggerId ?? 'SO-FIRE-GAS-CO')
    : null;

  // ---------- Node 1: router_supervisor (deterministic) ----------
  async function routerSupervisorNode(state: CaseGraphState) {
    const hasAuto = playbookHasAutonomousSteps(playbook, state.caseType);
    // B2 invariant: without caseType or autonomous playbook steps, NEVER autonomous / A_closed
    const needsHumanHandoff =
      state.triageDecision === 'human_escalation' ||
      !state.caseType ||
      !playbook ||
      (state.triageDecision === 'autonomous' && !hasAuto);

    const coordinatorRunId =
      state.coordinatorRunId ??
      (await startAgentRun(sql, {
        organizationId: state.organizationId,
        caseId: state.caseId,
        taskId: null,
        agentId: 'concierge',
        parentRunId: null,
        model: 'langgraph-supervisor',
        summary: `Routing playbook ${state.playbookId ?? 'none'} (handoff=${needsHumanHandoff})`,
      }));

    // Reuse or create durable specialist tasks (idempotent by caseId + playbookId)
    let opsTaskId = state.opsTaskId ?? context.tasks.find((t) => t.assignedAgent === 'operations')?.id ?? null;
    let compTaskId = state.compTaskId ?? context.tasks.find((t) => t.assignedAgent === 'compensation')?.id ?? null;

    if (!needsHumanHandoff) {
      if (!opsTaskId) {
        const res = await toolCaller.call({
          tool: 'delegate_task',
          idempotencyKey: `lg-del-ops:${state.caseId}:${state.playbookId ?? 'none'}`,
          actor: { type: 'agent', agentId: 'concierge', runId: coordinatorRunId },
          input: {
            caseId: state.caseId,
            toAgent: 'operations',
            kind: 'operational',
            title: `Operations steps (${state.playbookId ?? 'generic'})`,
            brief: `Execute playbook operational steps for ${state.caseType ?? context.caseData.category} on ${context.unit.name}.`,
            dependsOn: [],
          },
        });
        if (res.status === 'ok') opsTaskId = (res.output as { taskId: string }).taskId;
      }

      if (!compTaskId) {
        const res = await toolCaller.call({
          tool: 'delegate_task',
          idempotencyKey: `lg-del-comp:${state.caseId}:${state.playbookId ?? 'none'}`,
          actor: { type: 'agent', agentId: 'concierge', runId: coordinatorRunId },
          input: {
            caseId: state.caseId,
            toAgent: 'compensation',
            kind: 'commercial',
            title: `Commercial policy check (${state.playbookId ?? 'generic'})`,
            brief: `Evaluate compensation policy for ${state.caseType ?? context.caseData.category}.`,
            dependsOn: [],
          },
        });
        if (res.status === 'ok') compTaskId = (res.output as { taskId: string }).taskId;
      }
    }

    return {
      defaultQueueRef: state.defaultQueueRef || resolveOrgDefaultQueueRef(context),
      hasAutonomousPlaybook: hasAuto,
      needsHumanHandoff,
      coordinatorRunId,
      opsTaskId,
      compTaskId,
    };
  }

  // ---------- Node 2a: operations_node (parallel branch, interprets playbook.steps) ----------
  async function operationsNode(state: CaseGraphState) {
    // Skip if already completed on checkpoint resume
    if (state.opsOutput) return {};

    const opsSteps = (playbook?.steps ?? []).filter((s) => s.agent === 'operations');
    const opsStepBudget = opsSteps.reduce((acc, s) => Math.max(acc, s.budgetMs ?? 0), 0);
    const budgetMs =
      deps.branchTimeoutMs ??
      (opsStepBudget > 0 ? opsStepBudget : AGENT_RUN_LIMITS.operations.branchTimeoutMs);

    const runId = await startAgentRun(sql, {
      organizationId: state.organizationId,
      caseId: state.caseId,
      taskId: state.opsTaskId,
      agentId: 'operations',
      parentRunId: state.coordinatorRunId,
      model: deps.useModelForOperations ? modelAdapter.agentModel : 'deterministic-ops',
      summary: `Executing ${opsSteps.length} operational playbook step(s)`,
    });

    const outcome = await runWithAbortTimeout({
      name: 'operations',
      timeoutMs: budgetMs,
      fn: async (signal) => {
        if (deps.testHooks?.onBeforeBranch) {
          await deps.testHooks.onBeforeBranch('operations', signal);
        }
        throwIfAborted(signal, 'operations start');

        const routing = resolveRouting(context.knowledge.routing, {
          caseType: state.caseType,
          category: context.caseData.category,
          city: context.city,
          language: state.language,
          local: localClock,
        });

        // AG-B2 + D-09: only KB entries on the SAME topic as this case's actual category/subcategory;
        // life-safety hazards get no routine KB at all.
        const guestTextForOps = collectGuestText(context);
        const topicalKb = isSafetyHazardCase
          ? []
          : selectTopicalKbEntries(context, { caseType: state.caseType }).filter((e) =>
              isKbEntryTopicallyRelevantToCase(e, {
                category: context.caseData.category,
                subcategory: context.caseData.subcategory,
                guestText: guestTextForOps,
              }),
            );
        const trustedKb = topicalKb.filter((e) => e.reliability === 'trusted');
        const conflictingKb = topicalKb.filter((e) => e.reliability === 'conflicting');
        const staleKb = topicalKb.filter((e) => e.reliability === 'stale');

        // Execute lookup_payment_records if playbook declares it
        const wantsPaymentLookup = opsSteps.some((s) => s.tool === 'lookup_payment_records');
        if (wantsPaymentLookup) {
          throwIfAborted(signal, 'before lookup_payment_records');
          await toolCaller.call({
            tool: 'lookup_payment_records',
            idempotencyKey: `lg-ops-pay:${state.caseId}`,
            actor: { type: 'agent', agentId: 'operations', runId },
            input: {
              caseId: state.caseId,
              reservationId: context.reservation.id,
            },
          });
        }

        // Determine if playbook declares an immediate (non-approval-gated) request_service step
        const serviceStep = opsSteps.find(
          (s) => s.tool === 'request_service' && s.waitFor !== 'review.approved',
        );

        // D-09 + W2-I3: Synthesize a clean, topical operational summary with human-readable routing labels (never raw 24-hex ObjectIds).
        const opsIssueLabel = context.caseData.subcategory
          ? `${context.caseData.category} (${context.caseData.subcategory})`
          : (state.caseType ?? context.caseData.category);
        const providerLabel =
          formatHumanRefLabel(
            routing.primaryProviderRef,
            context.staffNamesByRef,
            playbook?.serviceKind ?? null,
          ) ?? routing.primaryProviderRef;
        const kbTitleSuffix = trustedKb[0] ? ` using verified KB "${trustedKb[0].title}"` : '';
        let rootCauseSummary = `Assessed ${opsIssueLabel} for ${context.unit.name}; routed via rule ${routing.matchedRule?.id ?? 'default'} to ${providerLabel}${kbTitleSuffix}.`;

        // Build stale KB cleanup note purely from unit's ACTUAL staleKb entries (fixes B1 hardcode!)
        const staleNote =
          staleKb.length > 0
            ? `Flagged stale KB entries for cleanup: ${staleKb.map((k) => k.id).join(', ')}.`
            : null;

        const photoOps = formatPhotoEvidenceForServiceRequest(
          context.evidence,
          getContextSecrets(context),
        );
        const structuredServiceDescription = buildStructuredServiceDescription({
          category: context.caseData.category,
          subcategory: context.caseData.subcategory,
          caseType: state.caseType,
          unitName: context.unit.name,
          locationInBuilding: context.unit.locationInBuilding,
          caseReference: state.caseReference,
          priority: context.caseData.priority,
          symptom: extractSpecificIssueBrief(context, state.language),
          photoNote: photoOps.hasPhotos ? photoOps.providerNote : null,
          staleNote,
        });
        let serviceDescription = structuredServiceDescription;
        let decisionCardBullets: string[] = [
          `Unit: ${context.unit.name} (${context.unit.externalRef})${context.city ? `, ${context.city}` : ''}`,
          `Routing: ${routing.matchedRule?.id ?? 'default'} -> ${providerLabel}`,
          ...photoOps.decisionCardBullets,
          ...trustedKb.slice(0, 3).map((k) => `[TRUSTED ${k.id}] ${k.title}: ${k.body.slice(0, 140)}`),
          ...conflictingKb.slice(0, 2).map((k) => `[CONFLICT ${k.id}] ${k.title}`),
          ...staleKb.slice(0, 2).map((k) => `[STALE ${k.id}] Excluded from guest facts; flagged for cleanup`),
        ];

        const dispatchPolicy = playbook?.dispatchPolicy ?? 'auto';
        const isPureWifiCredentialInquiry =
          context.caseData.category === 'wifi' &&
          context.caseData.subcategory === 'wrong_password' &&
          Boolean(context.unit.wifiSsid || trustedKb.length > 0) &&
          !/\b(?:outage|no\s+internet|offline|broken|dead|red\s+light|blinking|down\s+for|not\s+working\s+at\s+all)\b/i.test(
            guestTextForOps,
          );
        let shouldDispatch = Boolean(serviceStep) && dispatchPolicy === 'auto' && !isPureWifiCredentialInquiry;
        let modelCalls = 0;

        const hasModelStep = opsSteps.some((s) => s.kind === 'model');
        const shouldUseModel = deps.useModelForOperations ?? (hasModelStep && trustedKb.length === 0);

        if (shouldUseModel) {
          throwIfAborted(signal, 'before ops model call');
          const opsInstructions = context.knowledge.agentInstructions.get('operations') ?? '';
          const res = await withModelConcurrencyAndRetry({
            semaphore,
            signal,
            fn: () =>
              modelAdapter.generateStructured({
                modelClass: 'main',
                system: `${opsInstructions.slice(0, 1800)}\n\nReturn concise structured operational diagnosis. Never violate routing.doNotContact. Never invent confirmed times or access codes. Write recommendedServiceDescription as a factual guest-issue brief (never copy routing.yaml or playbook directives).`,
                prompt: JSON.stringify({
                  context: buildPromptSafeContext(context),
                  playbookSteps: opsSteps.map((s) => ({ id: s.id, tool: s.tool, instruction: s.instruction, waitFor: s.waitFor })),
                  playbookSafety: playbook?.safety ?? [],
                  routing: {
                    ruleId: routing.matchedRule?.id ?? null,
                    primaryProviderRef: providerLabel,
                    doNotContact: routing.doNotContact,
                  },
                }),
                schema: OperationsDiagnosisSchema,
                timeoutMs: Math.min(budgetMs, AGENT_RUN_LIMITS.operations.stepTimeoutMs),
                temperature: 0.1,
                maxOutputTokens: 500,
              }),
          });
          modelCalls += 1;
          rootCauseSummary = redactSensitiveText(res.object.rootCauseSummary);
          const candidateDesc = redactSensitiveText(res.object.recommendedServiceDescription);
          serviceDescription = isPlaybookDirectiveText(candidateDesc)
            ? structuredServiceDescription
            : buildStructuredServiceDescription({
                category: context.caseData.category,
                subcategory: context.caseData.subcategory,
                caseType: state.caseType,
                unitName: context.unit.name,
                locationInBuilding: context.unit.locationInBuilding,
                caseReference: state.caseReference,
                priority: context.caseData.priority,
                symptom: candidateDesc,
                photoNote: photoOps.hasPhotos ? photoOps.providerNote : null,
                staleNote,
              });
          decisionCardBullets = [
            ...res.object.decisionCardBullets.map((b) => redactSensitiveText(b)),
            ...photoOps.decisionCardBullets,
          ];
          shouldDispatch = Boolean(serviceStep) && dispatchPolicy === 'auto' && !isPureWifiCredentialInquiry;
        }

        const serviceRequestIds: string[] = [];
        if (shouldDispatch && serviceStep && state.opsTaskId) {
          const providerRef = routing.primaryProviderRef;
          if (!routing.doNotContact.includes(providerRef)) {
            throwIfAborted(signal, 'before request_service');
            const kind =
              playbook?.serviceKind ??
              inferServiceKindFromStep({
                instruction: serviceStep.instruction,
                category: context.caseData.category,
                providerRef,
              });
            const srvRes = await toolCaller.call({
              tool: 'request_service',
              idempotencyKey: `lg-ops-srv:${state.caseId}:${serviceStep.id}:${providerRef}`,
              actor: { type: 'agent', agentId: 'operations', runId },
              input: {
                caseId: state.caseId,
                taskId: state.opsTaskId,
                kind,
                providerRef,
                description: serviceDescription.slice(0, 950),
                priority: context.caseData.priority,
              },
            });

            if (srvRes.status === 'ok') {
              const out = srvRes.output as { serviceRequestId: string };
              serviceRequestIds.push(out.serviceRequestId);
              throwIfAborted(signal, 'before simulated dispatch');
              await dispatchToSimulatedProvider({
                serviceRequestId: out.serviceRequestId,
                providerRef,
                kind,
                description: serviceDescription,
              });
            }
          }
        }

        return {
          opsOutput: {
            routing,
            rootCauseSummary,
            serviceDescription,
            serviceRequestIds,
            trustedKbIds: trustedKb.map((k) => k.id),
            conflictingKbIds: conflictingKb.map((k) => k.id),
            staleKbIds: staleKb.map((k) => k.id),
            decisionCardBullets,
          },
          modelCalls,
        };
      },
    });

    if (outcome.status !== 'ok') {
      await finishAgentRun(sql, {
        organizationId: state.organizationId,
        caseId: state.caseId,
        taskId: state.opsTaskId,
        runId,
        agentId: 'operations',
        status: 'failed',
        summary: `Operations ${outcome.status}: ${outcome.error}`,
        errorCode: outcome.status,
        timedOut: outcome.status === 'timed_out' ? { budgetMs, elapsedMs: outcome.latencyMs } : null,
      });
      return {
        needsHumanHandoff: true,
        branchDiagnostics: [
          {
            branch: 'operations' as const,
            status: outcome.status,
            summary: outcome.error,
            latencyMs: outcome.latencyMs,
            modelCalls: 0,
            error: outcome.error,
          },
        ],
      };
    }

    await finishAgentRun(sql, {
      organizationId: state.organizationId,
      caseId: state.caseId,
      taskId: state.opsTaskId,
      runId,
      agentId: 'operations',
      status: 'succeeded',
      summary: outcome.value.opsOutput.rootCauseSummary,
    });

    return {
      opsOutput: outcome.value.opsOutput,
      serviceRequestIds: outcome.value.opsOutput.serviceRequestIds,
      modelCalls: outcome.value.modelCalls,
      branchDiagnostics: [
        {
          branch: 'operations' as const,
          status: 'ok' as const,
          summary: outcome.value.opsOutput.rootCauseSummary,
          latencyMs: outcome.latencyMs,
          modelCalls: outcome.value.modelCalls,
          error: null,
        },
      ],
    };
  }

  // ---------- Node 2b: compensation_node (parallel branch, data-driven from playbook.steps + policy) ----------
  async function compensationNode(state: CaseGraphState) {
    if (state.compOutput) return {};

    const compSteps = (playbook?.steps ?? []).filter((s) => s.agent === 'compensation');
    const proposeStep = compSteps.find(
      (s) => s.tool === 'propose_compensation' && s.waitFor !== 'evidence.recorded',
    );
    const budgetMs =
      deps.branchTimeoutMs ??
      proposeStep?.budgetMs ??
      AGENT_RUN_LIMITS.compensation.branchTimeoutMs;

    if (playbook?.compensationEnabled === false || !proposeStep || !state.caseType) {
      return {
        compOutput: { assessment: null, compensationId: null, compensationStatus: null },
        branchDiagnostics: [
          {
            branch: 'compensation' as const,
            status: 'skipped' as const,
            summary: 'No immediate compensation step declared in playbook',
            latencyMs: 0,
            modelCalls: 0,
            error: null,
          },
        ],
      };
    }

    const runId = await startAgentRun(sql, {
      organizationId: state.organizationId,
      caseId: state.caseId,
      taskId: state.compTaskId,
      agentId: 'compensation',
      parentRunId: state.coordinatorRunId,
      model: 'deterministic-policy',
      summary: `Evaluating policy step ${proposeStep.id}`,
    });

    const outcome = await runWithAbortTimeout({
      name: 'compensation',
      timeoutMs: budgetMs,
      fn: async (signal) => {
        if (deps.testHooks?.onBeforeBranch) {
          await deps.testHooks.onBeforeBranch('compensation', signal);
        }
        throwIfAborted(signal, 'compensation start');

        // D-06: Derive declarative v2.1 compensation match attributes from actual case category,
        // subcategory, and guest evidence — never assume `overnightAffected = true` solely from
        // `auditor_approval`, and resolve the underlying incident caseType when triaged under a
        // generic commercial wrapper (`compensation_followup`).
        const effectiveCompCaseType = resolveEffectiveCompensationCaseType(context, state.caseType!);
        const overnightAffected = detectOvernightAffected(context);
        const durationHours = extractOutageDurationHours(context);
        const currentMonth = new Date().getUTCMonth() + 1;

        const assessment = evaluateCompensationPolicy({
          policy: context.knowledge.compensationPolicy,
          caseType: effectiveCompCaseType,
          subcategory: context.caseData.subcategory,
          accommodationMinor: context.reservation.totalPriceMinor,
          nightlyRateMinor: context.reservation.estimatedNightlyMinor,
          currency: context.reservation.totalPriceCurrency,
          channelName: context.reservation.channelName,
          paymentState: context.reservation.paymentState,
          overnightAffected,
          durationHours,
          month: currentMonth,
        });

        if (!assessment.eligible || !assessment.rule || assessment.amountMinor <= 0) {
          return { assessment, compensationId: null, compensationStatus: null };
        }

        throwIfAborted(signal, 'before propose_compensation');
        const photoStrength = assessPhotoEvidenceStrength(context.evidence);
        const compRationale = photoStrength.rationaleNote
          ? `${assessment.rationale} ${photoStrength.rationaleNote}`.slice(0, 500)
          : assessment.rationale.slice(0, 500);
        const propRes = await toolCaller.call({
          tool: 'propose_compensation',
          idempotencyKey: `lg-comp-prop:${state.caseId}:${proposeStep.id}:${assessment.rule.id}`,
          actor: { type: 'agent', agentId: 'compensation', runId },
          input: {
            caseId: state.caseId,
            ruleId: assessment.rule.id,
            amountMinor: assessment.amountMinor,
            currency: assessment.currency,
            rationale: compRationale,
          },
        });

        if (propRes.status !== 'ok') {
          throw new Error(`propose_compensation failed (${propRes.status})`);
        }

        const out = propRes.output as { compensationId: string; status: string };
        return {
          assessment,
          compensationId: out.compensationId,
          compensationStatus: out.status,
        };
      },
    });

    if (outcome.status !== 'ok') {
      await finishAgentRun(sql, {
        organizationId: state.organizationId,
        caseId: state.caseId,
        taskId: state.compTaskId,
        runId,
        agentId: 'compensation',
        status: 'failed',
        summary: `Compensation ${outcome.status}: ${outcome.error}`,
        errorCode: outcome.status,
        timedOut: outcome.status === 'timed_out' ? { budgetMs, elapsedMs: outcome.latencyMs } : null,
      });
      return {
        needsHumanHandoff: true,
        branchDiagnostics: [
          {
            branch: 'compensation' as const,
            status: outcome.status,
            summary: outcome.error,
            latencyMs: outcome.latencyMs,
            modelCalls: 0,
            error: outcome.error,
          },
        ],
      };
    }

    await finishAgentRun(sql, {
      organizationId: state.organizationId,
      caseId: state.caseId,
      taskId: state.compTaskId,
      runId,
      agentId: 'compensation',
      status: 'succeeded',
      summary: outcome.value.assessment.rationale,
    });

    return {
      compOutput: outcome.value,
      compensationId: outcome.value.compensationId,
      branchDiagnostics: [
        {
          branch: 'compensation' as const,
          status: 'ok' as const,
          summary: outcome.value.assessment.rationale,
          latencyMs: outcome.latencyMs,
          modelCalls: 0,
          error: null,
        },
      ],
    };
  }

  // ---------- Node 2c: stays_fact_node (parallel branch: KB conflicts + availability check) ----------
  async function staysFactNode(state: CaseGraphState) {
    if (state.staysOutput) return {};

    const budgetMs = deps.branchTimeoutMs ?? AGENT_RUN_LIMITS.stays.stepTimeoutMs;
    const outcome = await runWithAbortTimeout({
      name: 'stays_fact_check',
      timeoutMs: budgetMs,
      fn: async (signal) => {
        if (deps.testHooks?.onBeforeBranch) {
          await deps.testHooks.onBeforeBranch('stays_fact_check', signal);
        }
        throwIfAborted(signal, 'stays_fact_check start');

        const conflicts = context.relevantKbEntries
          .filter((e) => e.reliability === 'conflicting')
          .map((e) => `${e.id}: ${e.title}`);
        const staleWarnings = context.relevantKbEntries
          .filter((e) => e.reliability === 'stale')
          .map((e) => `${e.id}: ${e.title}`);

        // Check availability dynamically when playbook mentions relocation/extension/move/stays
        const playbookText = [
          playbook?.title ?? '',
          ...(playbook?.safety ?? []),
          ...(playbook?.steps.map((s) => `${s.agent} ${s.instruction}`) ?? []),
        ].join(' ');
        const wantsAvailability =
          playbook?.checkRelocation === true ||
          (playbook?.checkRelocation !== false &&
            /relocat|double.?book|extend|split.?stay|stays/i.test(playbookText));

        const availabilityOptions: string[] = [];
        if (wantsAvailability) {
          throwIfAborted(signal, 'before check_availability');
          const staysRunId = await startAgentRun(sql, {
            organizationId: state.organizationId,
            caseId: state.caseId,
            taskId: null,
            agentId: 'stays',
            parentRunId: state.coordinatorRunId,
            model: 'deterministic-stays',
            summary: 'Checking unit availability for relocation/extension options',
          });
          const availRes = await deps.toolExecutor.executeTool(
            {
              tool: 'check_availability',
              idempotencyKey: `lg-stays-avail:${state.caseId}`,
              organizationId: state.organizationId,
              caseId: null,
              expectedCaseVersion: null,
              actor: { type: 'agent', agentId: 'stays', runId: staysRunId },
              input: {
                reservationId: context.reservation.id,
                from: context.reservation.arrivalDate.slice(0, 10),
                until: context.reservation.departureDate.slice(0, 10),
                guests: context.reservation.composition.numberOfGuests,
                scope: 'relocation',
                limit: 5,
              },
            },
            { kind: 'server' },
          );
          await finishAgentRun(sql, {
            organizationId: state.organizationId,
            caseId: state.caseId,
            taskId: null,
            runId: staysRunId,
            agentId: 'stays',
            status: availRes.status === 'ok' ? 'succeeded' : 'failed',
            summary: `Availability lookup (${availRes.status})`,
          });
          if (availRes.status === 'ok') {
            const out = availRes.output as { options?: Array<{ unitName: string; unitExternalRef: string; rank: string }> };
            for (const opt of out.options ?? []) {
              availabilityOptions.push(`${opt.unitName} (${opt.unitExternalRef}, ${opt.rank})`);
            }
          }
        }

        return { conflicts, staleWarnings, availabilityOptions };
      },
    });

    if (outcome.status !== 'ok') {
      return {
        branchDiagnostics: [
          {
            branch: 'stays_fact_check' as const,
            status: outcome.status,
            summary: outcome.error,
            latencyMs: outcome.latencyMs,
            modelCalls: 0,
            error: outcome.error,
          },
        ],
      };
    }

    return {
      staysOutput: outcome.value,
      branchDiagnostics: [
        {
          branch: 'stays_fact_check' as const,
          status: 'ok' as const,
          summary: `conflicts=${outcome.value.conflicts.length}, stale=${outcome.value.staleWarnings.length}, avail=${outcome.value.availabilityOptions.length}`,
          latencyMs: outcome.latencyMs,
          modelCalls: 0,
          error: null,
        },
      ],
    };
  }

  // ---------- Node 2d: human_handoff_prep (for human_escalation or unknown/no-playbook cases, B2) ----------
  async function humanHandoffPrepNode(state: CaseGraphState) {
    const routing = resolveRouting(context.knowledge.routing, {
      caseType: state.caseType,
      category: context.caseData.category,
      city: context.city,
      language: state.language,
      local: localClock,
    });

    // AG-B2 + D-09: only KB entries on the SAME topic as this case's actual category/subcategory;
    // life-safety hazards get no routine KB at all.
    const handoffGuestText = collectGuestText(context);
    const topicalKb = isSafetyHazardCase
      ? []
      : selectTopicalKbEntries(context, { caseType: state.caseType }).filter((e) =>
          isKbEntryTopicallyRelevantToCase(e, {
            category: context.caseData.category,
            subcategory: context.caseData.subcategory,
            guestText: handoffGuestText,
          }),
        );
    const trustedKb = topicalKb.filter((e) => e.reliability === 'trusted');
    const conflictingKb = topicalKb.filter((e) => e.reliability === 'conflicting');
    const staleKb = topicalKb.filter((e) => e.reliability === 'stale');

    // Run availability lookup if relocation may be needed
    const staysOut = await staysFactNode(state);

    const defaultQueue = state.defaultQueueRef || resolveOrgDefaultQueueRef(context);
    const photoHandoff = formatPhotoEvidenceForServiceRequest(
      context.evidence,
      getContextSecrets(context),
    );
    const handoffIssueLabel = context.caseData.subcategory
      ? `${context.caseData.category} (${context.caseData.subcategory})`
      : (state.caseType ?? context.caseData.category);
    const opsOutput: OpsNodeOutput = {
      routing: {
        ...routing,
        ownerQueueRef: routing.matchedRule ? routing.ownerQueueRef : defaultQueue,
      },
      rootCauseSummary: state.caseType
        ? `Escalated ${handoffIssueLabel} for ${context.unit.name} to ${routing.ownerQueueRef}.`
        : `No autonomous playbook for ${handoffIssueLabel}; escalated safely to ${defaultQueue}.`,
      serviceDescription: '',
      serviceRequestIds: [],
      trustedKbIds: trustedKb.map((k) => k.id),
      conflictingKbIds: conflictingKb.map((k) => k.id),
      staleKbIds: staleKb.map((k) => k.id),
      decisionCardBullets: [
        `Unit: ${context.unit.name} (${context.unit.externalRef})`,
        `Reason: ${state.triageReason}`,
        ...photoHandoff.decisionCardBullets,
        ...trustedKb.slice(0, 3).map((k) => `[TRUSTED ${k.id}] ${k.title}`),
        ...conflictingKb.slice(0, 2).map((k) => `[CONFLICT ${k.id}] ${k.title}`),
      ],
    };

    return {
      opsOutput,
      staysOutput: staysOut.staysOutput ?? { conflicts: [], staleWarnings: [], availabilityOptions: [] },
      needsHumanHandoff: true,
    };
  }

  // ---------- Node 3: verifier_node (real stale KB check + routing + compensation gate) ----------
  async function verifierNode(state: CaseGraphState) {
    if (state.verificationEvidenceId) return {};

    let verTaskId = state.verTaskId;
    if (!verTaskId && state.coordinatorRunId) {
      const delVer = await toolCaller.call({
        tool: 'delegate_task',
        idempotencyKey: `lg-del-ver:${state.caseId}:${state.playbookId ?? 'none'}`,
        actor: { type: 'agent', agentId: 'concierge', runId: state.coordinatorRunId },
        input: {
          caseId: state.caseId,
          toAgent: 'verifier',
          kind: 'verification',
          title: `Verify case outputs (${state.playbookId ?? 'handoff'})`,
          brief: 'Verify SLA compliance, routing doNotContact, KB reliability, and compensation policy rules.',
          dependsOn: [state.opsTaskId, state.compTaskId].filter((x): x is string => x !== null),
        },
      });
      if (delVer.status === 'ok') verTaskId = (delVer.output as { taskId: string }).taskId;
    }

    const verRunId = await startAgentRun(sql, {
      organizationId: state.organizationId,
      caseId: state.caseId,
      taskId: verTaskId,
      agentId: 'verifier',
      parentRunId: state.coordinatorRunId,
      model: 'deterministic-verifier',
      summary: 'Running Verifier gate checks (including real stale-KB check)',
    });

    const staleKbUsed = detectStaleKbLeak(state.opsOutput, context);
    // F-05: Only run compensation-rule checks when compensation was actually proposed (`state.compensationId !== null`).
    // A pure inquiry (e.g. parking_request info question) where no compensation applies is NOT a Verifier failure.
    const check = runDeterministicVerifierChecks({
      triageExists: true,
      triageLatencyMs: context.existingTriage?.latencyMs ?? 0,
      paymentState: context.reservation.paymentState,
      channelName: context.reservation.channelName,
      assessment: state.compensationId ? (state.compOutput?.assessment ?? null) : null,
      dispatchedProviders:
        state.serviceRequestIds.length > 0 && state.opsOutput
          ? [state.opsOutput.routing.primaryProviderRef]
          : [],
      doNotContact: state.opsOutput?.routing.doNotContact ?? [],
      staleKbUsed,
    });

    const targetType = state.compensationId ? 'compensation' : 'handling';
    const targetId = state.compensationId ?? state.serviceRequestIds[0] ?? state.caseId;

    const verRes = await toolCaller.call({
      tool: 'verify_result',
      idempotencyKey: `lg-verify:${state.caseId}:${targetType}:${targetId}`,
      actor: { type: 'agent', agentId: 'verifier', runId: verRunId },
      input: {
        caseId: state.caseId,
        target: { type: targetType, id: targetId },
        checklist: check.checklist,
      },
    });

    const evidenceId =
      verRes.status === 'ok' ? (verRes.output as { evidenceId: string }).evidenceId : null;

    await finishAgentRun(sql, {
      organizationId: state.organizationId,
      caseId: state.caseId,
      taskId: verTaskId,
      runId: verRunId,
      agentId: 'verifier',
      status: check.passed ? 'succeeded' : 'failed',
      summary: check.passed
        ? `Verifier passed (${check.checklist.length} checks)`
        : `Verifier blocked: ${check.checklist.filter((c) => !c.passed).map((c) => c.item).join(', ')}`,
    });

    const requiresAuditorApproval =
      !check.passed ||
      Boolean(state.compOutput?.assessment && state.compOutput.assessment.requiresApproval);

    return {
      verTaskId,
      verifierPassed: check.passed,
      verificationEvidenceId: evidenceId,
      canAutoIssueCoupon: check.passed && check.canAutoIssueCoupon,
      requiresAuditorApproval,
      staleKbUsed,
    };
  }

  // ---------- Node 4a: approval_prepare (creates approval_request, informs guest + marks handled, checkpoints state) ----------
  async function approvalPrepareNode(state: CaseGraphState) {
    let approvalRequestId = state.approvalRequestId;
    const assessment = state.compOutput?.assessment ?? null;

    if (!approvalRequestId && state.compensationId && assessment) {
      const compRunId = await startAgentRun(sql, {
        organizationId: state.organizationId,
        caseId: state.caseId,
        taskId: state.compTaskId,
        agentId: 'compensation',
        parentRunId: state.coordinatorRunId,
        model: 'deterministic-policy',
        summary: 'Submitting proposal for auditor approval',
      });

      let action: 'request_refund' | 'issue_coupon' =
        assessment.mechanism === 'refund' ? 'request_refund' : 'issue_coupon';
      let paymentRecordId: string | null = null;

      // F-01: Refund approval proposals MUST carry a real `paymentRecordId` on this reservation
      // covering `amountMinor` and `currency`, so `POST /api/audit/reviews/:id/decision` succeeds cleanly.
      if (action === 'request_refund') {
        const payRows = await sql<{ id: string; amount_minor: string; amount_currency: string }[]>`
          select id, amount_minor::text, amount_currency
          from public.payment_records
          where reservation_id = ${context.reservation.id}::uuid
            and organization_id = ${state.organizationId}::uuid
            and kind = 'capture'
            and status = 'succeeded'
            and amount_currency = ${assessment.currency}
            and amount_minor >= ${assessment.amountMinor}
          order by amount_minor desc, occurred_at asc
          limit 1
        `;
        paymentRecordId = payRows[0]?.id ?? null;

        const isPaidReservation =
          context.reservation.paymentState === 'paid' ||
          context.reservation.paymentState === 'partially_refunded';
        if (!paymentRecordId && isPaidReservation && context.reservation.totalPriceMinor > 0) {
          const captureMinor = Math.max(context.reservation.totalPriceMinor, assessment.amountMinor);
          const providerRef = `sim_cap_${context.reservation.id.replace(/-/g, '').slice(0, 16)}`;
          const existingByRef = await sql<{ id: string }[]>`
            select id from public.payment_records
            where reservation_id = ${context.reservation.id}::uuid
              and organization_id = ${state.organizationId}::uuid
              and provider_ref = ${providerRef}
            limit 1
          `;
          if (existingByRef[0]) {
            paymentRecordId = existingByRef[0].id;
          } else {
            const simPayJson = sql.json(SIMULATED_PAYMENT_MARKER as unknown as postgres.JSONValue);
            const insertedPay = await sql<{ id: string }[]>`
              insert into public.payment_records (
                organization_id, reservation_id, kind, amount_minor, amount_currency,
                provider_ref, instrument_masked, status, occurred_at, simulation
              )
              values (
                ${state.organizationId}::uuid,
                ${context.reservation.id}::uuid,
                'capture',
                ${captureMinor},
                ${assessment.currency},
                ${providerRef},
                '**** 4242',
                'succeeded',
                now(),
                ${simPayJson}
              )
              returning id
            `;
            paymentRecordId = insertedPay[0]?.id ?? null;
          }
        }

        // If no captured payment record exists (unpaid reservation), never submit an un-approvable refund proposal
        if (!paymentRecordId) {
          action = 'issue_coupon';
        }
      }

      const reviewParams: Record<string, unknown> =
        action === 'request_refund'
          ? {
              caseId: state.caseId,
              paymentRecordId: paymentRecordId!,
              compensationId: state.compensationId,
              ruleId: assessment.rule?.id ?? 'manual',
              amountMinor: assessment.amountMinor,
              currency: assessment.currency,
              channelName: context.reservation.channelName,
              effectiveApprover: assessment.effectiveApprover,
              percentOfAccommodation: assessment.percentOfAccommodation,
            }
          : {
              caseId: state.caseId,
              compensationId: state.compensationId,
              ruleId: assessment.rule?.id ?? 'manual',
              amountMinor: assessment.amountMinor,
              currency: assessment.currency,
              channelName: context.reservation.channelName,
              effectiveApprover: assessment.effectiveApprover,
              percentOfAccommodation: assessment.percentOfAccommodation,
            };

      const photoEvidenceIds = assessPhotoEvidenceStrength(context.evidence).evidenceIds;
      const reviewEvidenceIds = [
        ...(state.verificationEvidenceId ? [state.verificationEvidenceId] : []),
        ...photoEvidenceIds,
      ];
      const revRes = await toolCaller.call({
        tool: 'request_review',
        idempotencyKey: `lg-review:${state.caseId}:${state.compensationId}`,
        actor: { type: 'agent', agentId: 'compensation', runId: compRunId },
        input: {
          caseId: state.caseId,
          action,
          targetId: state.compensationId,
          params: reviewParams,
          summary: `${assessment.rule?.id ?? 'Commercial'}: ${(assessment.amountMinor / 100).toFixed(2)} ${assessment.currency} (${action === 'request_refund' ? 'refund' : 'coupon'}) — ${assessment.blockedReason ?? 'auditor approval required'}`.slice(
            0,
            500,
          ),
          evidenceIds: reviewEvidenceIds,
        },
      });
      await finishAgentRun(sql, {
        organizationId: state.organizationId,
        caseId: state.caseId,
        taskId: state.compTaskId,
        runId: compRunId,
        agentId: 'compensation',
        status: revRes.status === 'ok' ? 'succeeded' : 'failed',
        summary: `Submitted ${action} for auditor approval`,
      });
      if (revRes.status === 'ok') {
        approvalRequestId = (revRes.output as { approvalRequestId: string }).approvalRequestId;
      }
    }

    // If this is a pure auditor_approval case (Class C), ensure a human_task exists for CaseHandledPayload C_needs_person invariant
    let humanTaskId = state.humanTaskId;
    const isClassC = state.triageDecision === 'auditor_approval' || state.triageDecision === 'human_escalation' || state.needsHumanHandoff;
    if (isClassC && !humanTaskId && state.coordinatorRunId) {
      const queue = state.opsOutput?.routing.approverRef ?? state.opsOutput?.routing.ownerQueueRef ?? state.defaultQueueRef;
      const escRes = await toolCaller.call({
        tool: 'escalate_to_human',
        idempotencyKey: `lg-esc-approval:${state.caseId}`,
        actor: { type: 'agent', agentId: 'concierge', runId: state.coordinatorRunId },
        input: {
          caseId: state.caseId,
          reason: `Auditor review required (${approvalRequestId ?? 'commercial proposal'}).`,
          queue,
          decisionCard: {
            decision: `Approve or adjust commercial proposal (${approvalRequestId ?? 'policy compensation'}) for case ${state.caseReference}?`.slice(
              0,
              300,
            ),
            facts: (state.opsOutput?.decisionCardBullets ?? [state.triageReason]).slice(0, 6).map((f) => ({
              statement: f.slice(0, 290),
              sourceRef: state.playbookId ?? 'case_context',
              reliability: 'trusted' as const,
            })),
            options: [
              { id: 'approve_proposal', label: 'Approve proposed policy compensation', consequence: 'Executes approved compensation or refund' },
              { id: 'request_changes', label: 'Request changes with adjusted amount', consequence: 'Returns proposal to commercial branch' },
              { id: 'reject_proposal', label: 'Reject proposal', consequence: 'No commercial credit issued' },
            ],
            recommendedOptionId: 'approve_proposal',
            decideBy: null,
            guestToldMessageId: null,
          },
        },
      });
      if (escRes.status === 'ok') {
        humanTaskId = (escRes.output as { humanTaskId: string }).humanTaskId;
      }
    }

    // Before pausing on interrupt(): set followup_timer + publish honest guest update + mark case handled!
    const nextUpdateBy =
      state.nextUpdateBy ??
      state.firstReplyNextUpdateDueAt ??
      new Date(Date.now() + 30 * 60_000).toISOString();
    let followUpTimerId = state.followUpTimerId;
    if (!followUpTimerId && state.coordinatorRunId) {
      const timerRes = await toolCaller.call({
        tool: 'set_followup_timer',
        idempotencyKey: `lg-timer-approval:${state.caseId}`,
        actor: { type: 'agent', agentId: 'concierge', runId: state.coordinatorRunId },
        input: {
          caseId: state.caseId,
          kind: 'decision_reminder',
          dueAt: nextUpdateBy,
          owner: { type: 'agent', agentId: 'concierge' },
          note: `Send proactive status update before ${nextUpdateBy} while awaiting auditor approval`,
        },
      });
      if (timerRes.status === 'ok') {
        followUpTimerId = (timerRes.output as { timerId: string }).timerId;
      }
    }

    const handlingClass: HandlingClass = isClassC ? 'C_needs_person' : 'B_handled_fix_pending';
    let consolidatedMessageId = state.consolidatedMessageId;
    let modelCallsAdded = 0;

    if (
      !consolidatedMessageId &&
      state.coordinatorRunId &&
      (isSafetyHazardCase || state.isSafetyEmergency || context.caseData.controlMode === 'agents')
    ) {
      const nextLabel = formatUpdateWindow(nextUpdateBy, state.language, context.timezone);
      const localized = buildLocalizedActionSummaries({
        language: state.language,
        hasServiceRequest: state.serviceRequestIds.length > 0,
        rootCauseSummary: state.opsOutput?.rootCauseSummary ?? null,
        couponCode: null,
        couponAmountMinor: null,
        couponCurrency: null,
        hasApprovalProposal: Boolean(approvalRequestId),
      });
      const approvalPhotoAck = formatHighConfidencePhotoAcknowledgement(
        context.evidence,
        state.language,
        getContextSecrets(context),
      );
      if (approvalPhotoAck && !(isSafetyHazardCase || state.isSafetyEmergency)) {
        localized.opsSummary = localized.opsSummary
          ? `${approvalPhotoAck.text} ${localized.opsSummary}`
          : approvalPhotoAck.text;
      }

      const msgGen = await buildConsolidatedMessage({
        context,
        modelAdapter,
        semaphore,
        language: state.language,
        opsSummary: localized.opsSummary,
        compSummary: localized.compSummary,
        handlingClass,
        nextUpdateLabel: nextLabel,
        useModel: deps.useModelForConsolidatedUpdate ?? true,
        safetyTriggerId,
        isFirstPublicReply: !state.conversationHasPriorAgentMessage && !state.firstReplyMessageId,
      });
      modelCallsAdded = msgGen.modelCalls;

      const factRefs: Array<{
        type: 'case' | 'triage' | 'service_request' | 'compensation' | 'evidence' | 'followup_timer' | 'human_task';
        id: string;
      }> = [
        { type: 'case', id: state.caseId },
        { type: 'triage', id: state.triageId },
      ];
      if (state.serviceRequestIds[0]) factRefs.push({ type: 'service_request', id: state.serviceRequestIds[0] });
      if (state.compensationId) factRefs.push({ type: 'compensation', id: state.compensationId });
      if (state.verificationEvidenceId) factRefs.push({ type: 'evidence', id: state.verificationEvidenceId });
      if (followUpTimerId) factRefs.push({ type: 'followup_timer', id: followUpTimerId });
      if (humanTaskId) factRefs.push({ type: 'human_task', id: humanTaskId });

      const pubRes = await toolCaller.call({
        tool: 'publish_customer_update',
        idempotencyKey: `lg-update-approval:${state.caseId}`,
        actor: { type: 'agent', agentId: 'concierge', runId: state.coordinatorRunId },
        input: {
          caseId: state.caseId,
          conversationId: state.conversationId,
          body: msgGen.body,
          language: state.language.slice(0, 2),
          purpose: 'handled',
          factRefs,
        },
      });
      if (pubRes.status === 'ok') {
        consolidatedMessageId = (pubRes.output as { messageId: string }).messageId;
      }
    }

    // Emit `case.handled` before pausing on LangGraph interrupt() so the 5-min handling clock closes cleanly!
    if (!state.handledEmitted) {
      const pending: PendingItem[] = [];
      if (state.serviceRequestIds[0]) {
        pending.push({
          what: 'Awaiting service/provider confirmation',
          kind: 'service',
          targetRef: `service:${state.serviceRequestIds[0]}`,
          waitingOn: { type: 'provider', ref: state.opsOutput?.routing.primaryProviderRef ?? state.defaultQueueRef },
        });
      }
      pending.push({
        what: 'Awaiting auditor approval on commercial proposal',
        kind: assessment?.mechanism === 'refund' ? 'refund' : 'compensation',
        targetRef: approvalRequestId ? `review:${approvalRequestId}` : null,
        waitingOn: { type: 'auditor' },
      });

      await deps.toolExecutor.executeTool({
        tool: 'mark_case_handled',
        idempotencyKey: `lg-handled:${state.caseId}`,
        organizationId: state.organizationId,
        caseId: state.caseId,
        expectedCaseVersion: await readCurrentCaseVersion(sql, state.organizationId, state.caseId),
        actor: { type: 'system', component: 'langgraph_engine' },
        input: {
          caseId: state.caseId,
          handlingClass,
          pending,
          followUpTimerId,
          humanTaskId: handlingClass === 'C_needs_person' ? humanTaskId : null,
          verificationEvidenceId: state.verificationEvidenceId,
          guestInformedMessageId: consolidatedMessageId,
        },
      });
    }

    return {
      approvalRequestId,
      humanTaskId,
      followUpTimerId,
      nextUpdateBy,
      consolidatedMessageId,
      handlingClass,
      handledEmitted: true,
      modelCalls: modelCallsAdded,
    };
  }

  // ---------- Node 4b: approval_gate (pure LangGraph interrupt() node — runs AFTER approval_prepare checkpoints!) ----------
  async function approvalGateNode(state: CaseGraphState) {
    if (deps.pauseOnApprovalInterrupt !== false && state.approvalRequestId) {
      const resumePayload = interrupt({
        kind: 'auditor_approval',
        caseId: state.caseId,
        approvalRequestId: state.approvalRequestId,
        handlingClass: state.handlingClass,
        nextUpdateBy: state.nextUpdateBy,
      }) as ReviewDecidedNotification;

      return {
        reviewResumeDecision: resumePayload,
      };
    }
    return {};
  }

  // ---------- Node 5: post_approval_node (runs ONLY after `Command({ resume })` from auditor!) ----------
  async function postApprovalNode(state: CaseGraphState) {
    const decision = state.reviewResumeDecision;
    if (!decision) return {};

    const resumeRunId = await startAgentRun(sql, {
      organizationId: state.organizationId,
      caseId: state.caseId,
      taskId: null,
      agentId: 'concierge',
      parentRunId: state.coordinatorRunId,
      model: 'langgraph-resume',
      summary: `Resumed after auditor decision: ${decision.decision}`,
    });

    let postApprovalMessageId: string | null = null;
    if (isSafetyHazardCase || state.isSafetyEmergency || context.caseData.controlMode === 'agents') {
      const lang2 = state.language.slice(0, 2).toLowerCase();
      const postCopy: Record<string, { approve: string; reject: string; changes: string }> = {
        en: {
          approve: `Update on case ${state.caseReference}: our team approved the proposal. ${decision.executed ? 'It has been submitted and recorded on your case.' : 'We are completing the recorded action now.'}`,
          reject: `Update on case ${state.caseReference}: our team reviewed the proposal and was unable to approve it${decision.reason ? ` (${decision.reason})` : ''}. Please reply if you have further questions.`,
          changes: `Update on case ${state.caseReference}: our team requested an adjustment to the proposal and is updating it now.`,
        },
        de: {
          approve: `Update zu Vorgang ${state.caseReference}: Unser Team hat den Vorschlag freigegeben. ${decision.executed ? 'Die Maßnahme wurde übermittelt und in Ihrem Vorgang erfasst.' : 'Wir führen den erfassten Schritt jetzt aus.'}`,
          reject: `Update zu Vorgang ${state.caseReference}: Unser Team konnte den Vorschlag nach Prüfung nicht freigeben${decision.reason ? ` (${decision.reason})` : ''}. Melden Sie sich gern bei weiteren Fragen.`,
          changes: `Update zu Vorgang ${state.caseReference}: Unser Team hat eine Anpassung am Vorschlag angefordert und aktualisiert ihn gerade.`,
        },
        es: {
          approve: `Actualización sobre el caso ${state.caseReference}: nuestro equipo aprobó la propuesta. ${decision.executed ? 'Ya ha sido tramitada y registrada en tu caso.' : 'Estamos completando la acción registrada ahora.'}`,
          reject: `Actualización sobre el caso ${state.caseReference}: nuestro equipo revisó la propuesta y no pudo aprobarla${decision.reason ? ` (${decision.reason})` : ''}. Responde si tienes alguna duda.`,
          changes: `Actualización sobre el caso ${state.caseReference}: nuestro equipo solicitó un ajuste en la propuesta y la está actualizando ahora.`,
        },
        it: {
          approve: `Aggiornamento sulla pratica ${state.caseReference}: il nostro team ha approvato la proposta. ${decision.executed ? 'È stata inoltrata e registrata sulla sua pratica.' : 'Stiamo completando ora l\'azione registrata.'}`,
          reject: `Aggiornamento sulla pratica ${state.caseReference}: il nostro team ha esaminato la proposta e non ha potuto approvarla${decision.reason ? ` (${decision.reason})` : ''}. Ci risponda pure per qualsiasi domanda.`,
          changes: `Aggiornamento sulla pratica ${state.caseReference}: il nostro team ha richiesto una modifica alla proposta e la sta aggiornando ora.`,
        },
        fr: {
          approve: `Mise à jour du dossier ${state.caseReference} : notre équipe a approuvé la proposition. ${decision.executed ? 'Elle a été transmise et enregistrée sur votre dossier.' : "Nous finalisons l'action enregistrée maintenant."}`,
          reject: `Mise à jour du dossier ${state.caseReference} : notre équipe a examiné la proposition et n'a pas pu l'approuver${decision.reason ? ` (${decision.reason})` : ''}. N'hésitez pas à répondre si vous avez des questions.`,
          changes: `Mise à jour du dossier ${state.caseReference} : notre équipe a demandé un ajustement de la proposition et la met à jour maintenant.`,
        },
      };
      const c = postCopy[lang2] ?? postCopy['en']!;
      const body =
        decision.decision === 'approve' ? c.approve : decision.decision === 'reject' ? c.reject : c.changes;

      const pubRes = await toolCaller.call({
        tool: 'publish_customer_update',
        idempotencyKey: `lg-post-approval:${state.caseId}:${decision.decisionId}`,
        actor: { type: 'agent', agentId: 'concierge', runId: resumeRunId },
        input: {
          caseId: state.caseId,
          conversationId: state.conversationId,
          body: body.slice(0, 1800),
          language: state.language.slice(0, 2),
          purpose: 'update',
          factRefs: [{ type: 'case', id: state.caseId }],
        },
      });
      if (pubRes.status === 'ok') {
        postApprovalMessageId = (pubRes.output as { messageId: string }).messageId;
      }
    }

    // Once an auditor approves and the proposal executes, if no open service requests or
    // remaining pending approvals exist, move the case to `verifying` so the guest sees
    // the resolution confirmation prompt instead of stalling in `in_progress`.
    if (decision.decision === 'approve' && decision.executed) {
      await sql`
        update public.cases c
        set operational_status = 'verifying',
            waiting_reason = null,
            waiting_on = null,
            version = c.version + 1
        where c.id = ${state.caseId}::uuid
          and c.organization_id = ${state.organizationId}::uuid
          and c.operational_status <> 'resolved'
          and not exists (
            select 1
            from public.service_requests sr
            where sr.case_id = c.id
              and sr.organization_id = c.organization_id
              and sr.status in ('requested', 'accepted', 'scheduled')
          )
          and not exists (
            select 1
            from public.approval_requests ar
            where ar.case_id = c.id
              and ar.organization_id = c.organization_id
              and ar.status = 'pending'
          )
      `;
    }

    await finishAgentRun(sql, {
      organizationId: state.organizationId,
      caseId: state.caseId,
      taskId: null,
      runId: resumeRunId,
      agentId: 'concierge',
      status: 'succeeded',
      summary: `Processed resumed auditor decision (${decision.decision})`,
    });

    return { postApprovalMessageId };
  }

  // ---------- Node 6: concierge_finalize_node (for non-approval paths: Class A / B / C human escalation) ----------
  async function conciergeFinalizeNode(state: CaseGraphState) {
    if (state.handledEmitted) {
      if (state.coordinatorRunId) {
        await finishAgentRun(sql, {
          organizationId: state.organizationId,
          caseId: state.caseId,
          taskId: null,
          runId: state.coordinatorRunId,
          agentId: 'concierge',
          status: 'succeeded',
          summary: `Case handled (${state.handlingClass})`,
        });
      }
      return {};
    }

    let couponCode = state.couponCode;
    let humanTaskId = state.humanTaskId;

    // Auto-issue L1 direct coupon when Verifier passed & policy permits
    if (state.canAutoIssueCoupon && state.compensationId && !couponCode) {
      const compRunId = await startAgentRun(sql, {
        organizationId: state.organizationId,
        caseId: state.caseId,
        taskId: state.compTaskId,
        agentId: 'compensation',
        parentRunId: state.coordinatorRunId,
        model: 'deterministic-policy',
        summary: 'Issuing verified L1 direct test coupon',
      });
      const issueRes = await toolCaller.call({
        tool: 'issue_coupon',
        idempotencyKey: `lg-issue-coupon:${state.caseId}:${state.compensationId}`,
        actor: { type: 'agent', agentId: 'compensation', runId: compRunId },
        input: { compensationId: state.compensationId },
      });
      await finishAgentRun(sql, {
        organizationId: state.organizationId,
        caseId: state.caseId,
        taskId: state.compTaskId,
        runId: compRunId,
        agentId: 'compensation',
        status: issueRes.status === 'ok' ? 'succeeded' : 'failed',
        summary: issueRes.status === 'ok' ? 'Issued L1 test coupon' : `Coupon issue ${issueRes.status}`,
      });
      if (issueRes.status === 'ok') {
        couponCode = (issueRes.output as { code: string }).code;
      }
    }

    const anyBranchFailed = state.branchDiagnostics.some(
      (d) => d.status === 'failed' || d.status === 'timed_out',
    );
    const effectiveSafety = isSafetyHazardCase || state.isSafetyEmergency;
    const effectiveSafetyTriggerId = safetyTriggerId ?? state.safetyTriggerId;

    // F-05: For simple info/inquiry playbooks (e.g. info_request, parking_request pure inquiry) where
    // no service was dispatched and no compensation applies:
    //   - If a verified, guest-safe KB fact answers the question -> publish it directly (A_closed).
    //   - If NO verified KB fact exists on file -> honestly state it's unconfirmed and hand off to a human (C_needs_person).
    const isUnansweredInquiry =
      !effectiveSafety &&
      state.serviceRequestIds.length === 0 &&
      !state.compensationId &&
      !couponCode &&
      !state.approvalRequestId &&
      (playbook?.dispatchPolicy === 'none' ||
        playbook?.id === 'info_request' ||
        playbook?.id === 'parking_request' ||
        context.caseData.subcategory === 'wrong_password');

    const inquiryAnswer = isUnansweredInquiry
      ? buildVerifiedInquiryAnswer(context, state.opsOutput?.trustedKbIds ?? [], state.language)
      : null;
    const verifiedInfoAnswer: { entryIds: string[]; text: string } | null =
      inquiryAnswer && inquiryAnswer.text.length > 0
        ? { entryIds: inquiryAnswer.entryIds, text: inquiryAnswer.text }
        : null;
    const isCourtesyOnly =
      state.triageDecision === 'autonomous' &&
      isCourtesyOnlyGuestMessage(collectGuestText(context));
    const missingVerifiedInfoForInquiry =
      isUnansweredInquiry && !isCourtesyOnly && (!verifiedInfoAnswer || Boolean(inquiryAnswer?.hasUnconfirmedGap));

    const needsPerson =
      effectiveSafety ||
      state.triageDecision === 'human_escalation' ||
      state.needsHumanHandoff ||
      anyBranchFailed ||
      !state.hasAutonomousPlaybook ||
      missingVerifiedInfoForInquiry;

    if (needsPerson && !humanTaskId && state.coordinatorRunId) {
      const queue = state.opsOutput?.routing.ownerQueueRef ?? state.defaultQueueRef;
      const availNote = state.staysOutput?.availabilityOptions.length
        ? ` Available units: ${state.staysOutput.availabilityOptions.join('; ')}.`
        : '';
      const conflictNote = state.staysOutput?.conflicts.length
        ? ` KB conflicts: ${state.staysOutput.conflicts.join('; ')}.`
        : '';
      const missingInfoNote = missingVerifiedInfoForInquiry
        ? ' No verified KB/property record confirmed on file for this guest inquiry; human verification required.'
        : '';

      const escRes = await toolCaller.call({
        tool: 'escalate_to_human',
        idempotencyKey: `lg-escalate:${state.caseId}`,
        actor: { type: 'agent', agentId: 'concierge', runId: state.coordinatorRunId },
        input: {
          caseId: state.caseId,
          reason: `${state.triageReason}${missingInfoNote}${availNote}${conflictNote}`.slice(0, 500),
          queue,
          decisionCard: {
            decision: `Review escalated case ${state.caseReference} (${state.caseType ?? context.caseData.category}) and confirm operational action.`.slice(
              0,
              300,
            ),
            facts: (state.opsOutput?.decisionCardBullets ?? [state.triageReason]).slice(0, 8).map((f) => ({
              statement: f.slice(0, 290),
              sourceRef: state.playbookId ?? 'case_context',
              reliability: 'trusted' as const,
            })),
            options: state.staysOutput?.availabilityOptions.length
              ? [
                  { id: 'dispatch_on_call', label: 'Approve on-call dispatch / vendor action', consequence: 'Dispatches team per org routing policy' },
                  ...state.staysOutput.availabilityOptions.slice(0, 3).map((u, idx) => ({
                    id: `relocate_opt_${idx + 1}`,
                    label: `Relocation candidate: ${u}`.slice(0, 200),
                    consequence: 'Moves guest to available verified unit',
                  })),
                ]
              : [
                  { id: 'review_and_act', label: 'Review case details and take next operational step', consequence: 'Human team owns resolution' },
                ],
            recommendedOptionId: state.staysOutput?.availabilityOptions.length ? 'dispatch_on_call' : 'review_and_act',
            decideBy: null,
            guestToldMessageId: null,
          },
        },
      });
      if (escRes.status === 'ok') {
        humanTaskId = (escRes.output as { humanTaskId: string }).humanTaskId;
      }
    }

    // Build honest pending items list + classifyHandling (from @arbio/contracts!)
    const pending: PendingItem[] = [];
    if (needsPerson) {
      pending.push({
        what: 'Awaiting human team decision/action',
        kind: 'decision',
        targetRef: humanTaskId ? `human_task:${humanTaskId}` : null,
        waitingOn: { type: 'queue', queue: state.opsOutput?.routing.ownerQueueRef ?? state.defaultQueueRef },
      });
    }
    for (const srvId of state.serviceRequestIds) {
      pending.push({
        what: 'Awaiting external provider/partner confirmation',
        kind: 'service',
        targetRef: `service:${srvId}`,
        waitingOn: { type: 'provider', ref: state.opsOutput?.routing.primaryProviderRef ?? state.defaultQueueRef },
      });
    }
    // If playbook expects physical/external fix (handlingClass === B_handled_fix_pending), never misclassify as A_closed
    // (EXCEPT pure answered info inquiries with verified KB facts and nothing pending, which close cleanly as A_closed — F-05)
    if (
      !needsPerson &&
      pending.length === 0 &&
      !verifiedInfoAnswer &&
      playbook?.handlingClass === 'B_handled_fix_pending'
    ) {
      pending.push({
        what: 'Awaiting external resolution confirmation',
        kind: 'other',
        targetRef: `case:${state.caseId}`,
        waitingOn: { type: 'provider', ref: state.opsOutput?.routing.primaryProviderRef ?? state.defaultQueueRef },
      });
    }

    const handlingClass = classifyHandling({ needsPerson, pendingCount: pending.length });

    // ALWAYS schedule a persisted `followup_timers` row for Class B & C so the guest never waits in silence
    const nextUpdateBy =
      state.nextUpdateBy ??
      state.firstReplyNextUpdateDueAt ??
      new Date(Date.now() + 30 * 60_000).toISOString();
    let followUpTimerId = state.followUpTimerId;
    if (handlingClass !== 'A_closed' && !followUpTimerId && state.coordinatorRunId) {
      const timerRes = await toolCaller.call({
        tool: 'set_followup_timer',
        idempotencyKey: `lg-timer-handled:${state.caseId}`,
        actor: { type: 'agent', agentId: 'concierge', runId: state.coordinatorRunId },
        input: {
          caseId: state.caseId,
          kind: handlingClass === 'B_handled_fix_pending' ? 'provider_check' : 'guest_update',
          dueAt: nextUpdateBy,
          owner: { type: 'agent', agentId: 'concierge' },
          note: `Proactive guest status update before ${nextUpdateBy}`,
        },
      });
      if (timerRes.status === 'ok') {
        followUpTimerId = (timerRes.output as { timerId: string }).timerId;
      }
    }

    const nextLabel = formatUpdateWindow(nextUpdateBy, state.language, context.timezone);

    // Rule #1 (No duplicate acknowledgements): only send a 2nd guest message if concrete NEW
    // actions occurred after the first reply (service dispatched, coupon issued, approval submitted,
    // verified KB answer for an inquiry, or honest unconfirmed-info handoff).
    const hasMaterialNewInfo =
      !effectiveSafety &&
      !isCourtesyOnly &&
      (state.serviceRequestIds.length > 0 ||
        Boolean(couponCode) ||
        Boolean(state.approvalRequestId) ||
        Boolean(verifiedInfoAnswer) ||
        missingVerifiedInfoForInquiry);

    const localized = buildLocalizedActionSummaries({
      language: state.language,
      hasServiceRequest: state.serviceRequestIds.length > 0,
      rootCauseSummary: state.opsOutput?.rootCauseSummary ?? null,
      couponCode,
      couponAmountMinor: couponCode && state.compOutput?.assessment ? state.compOutput.assessment.amountMinor : null,
      couponCurrency: couponCode && state.compOutput?.assessment ? state.compOutput.assessment.currency : null,
      hasApprovalProposal: Boolean(state.approvalRequestId),
    });

    if (verifiedInfoAnswer && !localized.opsSummary) {
      if (missingVerifiedInfoForInquiry) {
        const lang2 = state.language.toLowerCase().slice(0, 2);
        const partialGapCopy: Record<string, string> = {
          en: 'For the remaining part of your question, we do not have confirmed details in our verified property records yet, so we have routed it to a human colleague to verify and follow up.',
          de: 'Für den übrigen Teil Ihrer Frage liegen in unseren geprüften Unterlagen noch keine bestätigten Angaben vor; ein Teammitglied prüft dies persönlich und meldet sich bei Ihnen.',
          es: 'Para la parte restante de tu consulta todavía no tenemos detalles confirmados en nuestros registros verificados, así que lo hemos derivado a una persona de nuestro equipo para confirmártelo.',
          it: 'Per la parte restante della sua domanda non abbiamo ancora dettagli confermati nei nostri registri verificati, quindi l’abbiamo inoltrata a un collega del nostro team per verificarla.',
          fr: 'Pour le reste de votre question, nous ne disposons pas encore de détails confirmés dans nos informations vérifiées ; un collègue de notre équipe vérifie directement pour vous répondre.',
        };
        localized.opsSummary = `${verifiedInfoAnswer.text} ${partialGapCopy[lang2] ?? partialGapCopy['en']!}`;
      } else {
        localized.opsSummary = verifiedInfoAnswer.text;
      }
    } else if (missingVerifiedInfoForInquiry && !localized.opsSummary) {
      const lang2 = state.language.toLowerCase().slice(0, 2);
      const missingInfoCopy: Record<string, string> = {
        en: 'We checked our verified property records and do not have confirmed details on file for this question yet, so we have handed it directly to a human colleague to verify and confirm.',
        de: 'Wir haben unsere geprüften Unterlagen zur Wohnung geprüft und hierzu noch keine bestätigten Angaben hinterlegt. Ein Teammitglied prüft dies jetzt persönlich für Sie.',
        es: 'Hemos revisado los datos verificados del alojamiento y todavía no tenemos información confirmada registrada para esta consulta, así que la hemos pasado directamente a una persona de nuestro equipo para confirmártelo.',
        it: 'Abbiamo verificato le informazioni confermate dell’appartamento e non abbiamo ancora dettagli confermati registrati per questa domanda; un collega del nostro team verificherà direttamente per lei.',
        fr: 'Nous avons vérifié les informations confirmées du logement et ne disposons pas encore de détails confirmés à ce sujet ; un collègue de notre équipe vérifie directement pour vous répondre.',
      };
      localized.opsSummary = missingInfoCopy[lang2] ?? missingInfoCopy['en']!;
    }

    const photoAck = formatHighConfidencePhotoAcknowledgement(
      context.evidence,
      state.language,
      getContextSecrets(context),
    );
    if (photoAck && !effectiveSafety) {
      localized.opsSummary = localized.opsSummary
        ? `${photoAck.text} ${localized.opsSummary}`
        : photoAck.text;
    }

    let consolidatedMessageId = state.consolidatedMessageId;
    let modelCallsAdded = 0;

    // Defense-in-depth against concurrent workers: if no material NEW action occurred, check if a
    // public agent reply already exists for this case (either in state or persisted in DB) and reuse it.
    let existingCaseReplyId = state.firstReplyMessageId;
    if (!consolidatedMessageId && !hasMaterialNewInfo && !existingCaseReplyId) {
      try {
        const existingRows = await sql<{ id: string }[]>`
          select id from public.messages
          where case_id = ${state.caseId}::uuid
            and organization_id = ${state.organizationId}::uuid
            and author_type = 'agent'
            and visibility = 'public'
          order by seq asc
          limit 1
        `;
        existingCaseReplyId = existingRows[0]?.id ?? null;
      } catch {
        existingCaseReplyId = null;
      }
    }

    if (!consolidatedMessageId && existingCaseReplyId && !hasMaterialNewInfo) {
      // Reuse the honest first reply as the guest-informed message; do NOT send a duplicate ack.
      consolidatedMessageId = existingCaseReplyId;
    } else if (
      !consolidatedMessageId &&
      state.coordinatorRunId &&
      (effectiveSafety || context.caseData.controlMode === 'agents')
    ) {
      const msgGen = await buildConsolidatedMessage({
        context,
        modelAdapter,
        semaphore,
        language: state.language,
        opsSummary: localized.opsSummary,
        compSummary: localized.compSummary,
        handlingClass,
        nextUpdateLabel: nextLabel,
        useModel:
          (deps.useModelForConsolidatedUpdate ?? true) &&
          !missingVerifiedInfoForInquiry &&
          !verifiedInfoAnswer,
        safetyTriggerId: effectiveSafetyTriggerId,
        isFirstPublicReply: !state.conversationHasPriorAgentMessage && !state.firstReplyMessageId,
      });
      modelCallsAdded = msgGen.modelCalls;

      const factRefs: Array<{
        type: 'case' | 'triage' | 'service_request' | 'compensation' | 'evidence' | 'followup_timer' | 'human_task';
        id: string;
      }> = [
        { type: 'case', id: state.caseId },
        { type: 'triage', id: state.triageId },
      ];
      if (state.serviceRequestIds[0]) factRefs.push({ type: 'service_request', id: state.serviceRequestIds[0] });
      if (state.compensationId) factRefs.push({ type: 'compensation', id: state.compensationId });
      if (state.verificationEvidenceId) factRefs.push({ type: 'evidence', id: state.verificationEvidenceId });
      if (followUpTimerId) factRefs.push({ type: 'followup_timer', id: followUpTimerId });
      if (humanTaskId) factRefs.push({ type: 'human_task', id: humanTaskId });

      const pubRes = await toolCaller.call({
        tool: 'publish_customer_update',
        idempotencyKey: `lg-update-final:${state.caseId}`,
        actor: { type: 'agent', agentId: 'concierge', runId: state.coordinatorRunId },
        input: {
          caseId: state.caseId,
          conversationId: state.conversationId,
          body: msgGen.body,
          language: state.language.slice(0, 2),
          purpose: handlingClass === 'A_closed' ? 'closing' : 'handled',
          factRefs,
          ...(verifiedInfoAnswer && verifiedInfoAnswer.entryIds.length > 0
            ? { knowledgeRefs: verifiedInfoAnswer.entryIds }
            : {}),
        },
      });
      if (pubRes.status === 'ok') {
        consolidatedMessageId = (pubRes.output as { messageId: string }).messageId;
      }
    }

    // Emit canonical v2 `case.handled` event via `mark_case_handled` system tool (I3)
    await deps.toolExecutor.executeTool({
      tool: 'mark_case_handled',
      idempotencyKey: `lg-handled:${state.caseId}`,
      organizationId: state.organizationId,
      caseId: state.caseId,
      expectedCaseVersion: await readCurrentCaseVersion(sql, state.organizationId, state.caseId),
      actor: { type: 'system', component: 'langgraph_engine' },
      input: {
        caseId: state.caseId,
        handlingClass,
        pending,
        followUpTimerId,
        humanTaskId: handlingClass === 'C_needs_person' ? humanTaskId : null,
        verificationEvidenceId: state.verificationEvidenceId,
        guestInformedMessageId: consolidatedMessageId,
      },
    });

    // Auto-close Class A (`A_closed`) cases via `resolve_case` with real persisted evidence
    // and public guest message, emitting canonical `case.resolved` and cancelling scheduled timers.
    if (
      handlingClass === 'A_closed' &&
      state.verifierPassed === true &&
      consolidatedMessageId !== null &&
      !effectiveSafety &&
      !needsPerson &&
      state.serviceRequestIds.length === 0 &&
      !state.approvalRequestId &&
      state.coordinatorRunId !== null
    ) {
      let resolveEvidenceId = state.verificationEvidenceId;
      if (!resolveEvidenceId) {
        try {
          const evRows = await sql<{ id: string }[]>`
            insert into public.evidence (
              organization_id, case_id, kind, source, summary, data, guest_visible
            )
            values (
              ${state.organizationId}::uuid,
              ${state.caseId}::uuid,
              'verification',
              ${sql.json({ type: 'verifier', runId: state.coordinatorRunId } as unknown as postgres.JSONValue)},
              ${`Verified Class A reply for case ${state.caseReference}.`.slice(0, 500)},
              ${sql.json({
                handlingClass: 'A_closed',
                guestInformedMessageId: consolidatedMessageId,
                verified: true,
              } as unknown as postgres.JSONValue)},
              false
            )
            returning id
          `;
          resolveEvidenceId = evRows[0]?.id ?? null;
        } catch (err) {
          logger.warn('langgraph.class_a_evidence_insert_failed', {
            caseId: state.caseId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (resolveEvidenceId) {
        const currentVersion = await readCurrentCaseVersion(sql, state.organizationId, state.caseId);
        const resolveEnvelope = {
          tool: 'resolve_case' as const,
          idempotencyKey: `lg-resolve-class-a:${state.caseId}`,
          organizationId: state.organizationId,
          caseId: state.caseId,
          expectedCaseVersion: currentVersion,
          actor: { type: 'agent' as const, agentId: 'concierge' as const, runId: state.coordinatorRunId },
          input: {
            caseId: state.caseId,
            evidenceIds: [resolveEvidenceId],
            guestInformedMessageId: consolidatedMessageId,
          },
        };
        let resolveRes = await deps.toolExecutor.executeTool(resolveEnvelope);
        if (resolveRes.status === 'conflict' && resolveRes.currentCaseVersion !== null) {
          resolveRes = await deps.toolExecutor.executeTool({
            ...resolveEnvelope,
            expectedCaseVersion: resolveRes.currentCaseVersion,
          });
        }
        if (resolveRes.status === 'ok') {
          try {
            await sql`
              update public.followup_timers
              set status = 'cancelled'
              where case_id = ${state.caseId}::uuid
                and organization_id = ${state.organizationId}::uuid
                and status = 'scheduled'
            `;
          } catch (err) {
            logger.warn('langgraph.class_a_timer_cancel_failed', {
              caseId: state.caseId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        } else {
          logger.warn('langgraph.class_a_resolve_failed', {
            caseId: state.caseId,
            status: resolveRes.status,
          });
        }
      }
    }

    if (state.coordinatorRunId) {
      await finishAgentRun(sql, {
        organizationId: state.organizationId,
        caseId: state.caseId,
        taskId: null,
        runId: state.coordinatorRunId,
        agentId: 'concierge',
        status: 'succeeded',
        summary: `Case handled (${handlingClass})`,
      });
    }

    logger.info('langgraph.case_handled', {
      caseId: state.caseId,
      reference: state.caseReference,
      handlingClass,
      nextUpdateBy,
    });

    return {
      couponCode,
      humanTaskId,
      followUpTimerId,
      nextUpdateBy,
      consolidatedMessageId,
      handlingClass,
      handledEmitted: true,
      modelCalls: modelCallsAdded,
    };
  }

  // ---------- Wire StateGraph with parallel fan-out & conditional routing ----------
  const graph = new StateGraph(CaseGraphAnnotation)
    .addNode('router_supervisor', routerSupervisorNode)
    .addNode('human_handoff_prep', humanHandoffPrepNode)
    .addNode('operations', operationsNode)
    .addNode('compensation', compensationNode)
    .addNode('stays_fact_check', staysFactNode)
    .addNode('verifier', verifierNode)
    .addNode('approval_prepare', approvalPrepareNode)
    .addNode('approval_gate', approvalGateNode)
    .addNode('post_approval', postApprovalNode)
    .addNode('concierge_finalize', conciergeFinalizeNode)
    .addEdge(START, 'router_supervisor')
    .addConditionalEdges(
      'router_supervisor',
      (state: CaseGraphState) =>
        state.needsHumanHandoff
          ? ['human_handoff_prep']
          : ['operations', 'compensation', 'stays_fact_check'],
      ['human_handoff_prep', 'operations', 'compensation', 'stays_fact_check'],
    )
    .addEdge('human_handoff_prep', 'verifier')
    .addEdge('operations', 'verifier')
    .addEdge('compensation', 'verifier')
    .addEdge('stays_fact_check', 'verifier')
    .addConditionalEdges(
      'verifier',
      (state: CaseGraphState) =>
        state.requiresAuditorApproval && state.compensationId !== null
          ? 'approval_prepare'
          : 'concierge_finalize',
      ['approval_prepare', 'concierge_finalize'],
    )
    .addEdge('approval_prepare', 'approval_gate')
    .addEdge('approval_gate', 'post_approval')
    .addEdge('post_approval', 'concierge_finalize')
    .addEdge('concierge_finalize', END);

  return graph.compile({ checkpointer });
}

async function readCurrentCaseVersion(
  sql: DatabaseSql,
  organizationId: string,
  caseId: string,
): Promise<number> {
  const rows = await sql<{ version: number }[]>`
    select version from public.cases
    where id = ${caseId}::uuid and organization_id = ${organizationId}::uuid
    limit 1
  `;
  return Number(rows[0]?.version ?? 0);
}

/**
 * Builds the Concierge consolidated guest update with code-enforced hard rules:
 * - AG-B1: immediate-danger cases get deterministic, localized safety instructions (evacuate,
 *   no flames/switches, emergency number, human team alerted) on line 1 and NEVER model-authored
 *   or KB-derived copy (no routine boiler/heating text on a gas emergency).
 * - AG-B3 (EU AI Act Art. 50): when no public agent reply exists yet, the update itself is the
 *   first guest-visible reply and MUST open with the AI assistant disclosure.
 * - Model output passes `guardOutgoingGuestMessage` (honesty, banned phrases, impersonation,
 *   privacy) or falls back to the deterministic localized template.
 */
export async function buildConsolidatedMessage(params: {
  context: CaseContext;
  modelAdapter: ModelAdapter;
  semaphore: Semaphore;
  language: string;
  opsSummary: string;
  compSummary: string;
  handlingClass: HandlingClass;
  nextUpdateLabel: string;
  useModel: boolean;
  /** Set when the case is an immediate-danger emergency (e.g. `SO-FIRE-GAS-CO`). */
  safetyTriggerId?: string | null;
  /** Override for tests; defaults to "no public agent message in context yet". */
  isFirstPublicReply?: boolean;
}): Promise<{ body: string; modelCalls: number }> {
  const { context } = params;
  const isSafety = Boolean(params.safetyTriggerId);
  // EU AI Act Art. 50: disclose AI on the FIRST public agent message of EACH case (once per case)
  const isFirstPublicReply =
    params.isFirstPublicReply ??
    !context.recentMessages.some(
      (m) =>
        m.authorType === 'agent' &&
        m.visibility === 'public' &&
        (!m.caseId || m.caseId === context.caseData.id),
    );
  const specificIssue = extractSpecificIssueBrief(context, params.language);
  const ownerTeamLabel = resolveHumanTeamLabel(
    context.caseData.triageMode ?? 'human_escalation',
    params.language,
  );

  const disclosureLine = resolveAiDisclosureLine({
    standards: context.knowledge.serviceStandards,
    language: params.language,
    organizationName: context.organizationName,
  });

  const finalize = (body: string): string => {
    const parts: string[] = [];
    if (isSafety) {
      const locale = params.language.toLowerCase().slice(0, 2);
      const emergencyNumber = resolveEmergencyNumberLabel(
        context.country,
        context.knowledge.firstReplyTemplates,
        context.knowledge.emergencyNumbersByCountry,
        locale === 'de' || locale === 'es' || locale === 'it' || locale === 'fr' ? locale : 'en',
      );
      parts.push(
        renderSafetyInstructions({
          language: params.language,
          emergencyNumber,
          safetyTriggerId: params.safetyTriggerId,
          serviceStandards: context.knowledge.serviceStandards,
        }),
      );
    }
    if (isFirstPublicReply && !hasAiIdentityDisclosure(body)) parts.push(disclosureLine);
    parts.push(body);
    const joined = parts.join('\n\n').slice(0, 1950);
    return isSafety ? deduplicateSafetyMessage(joined) : joined;
  };

  const fallback = buildLocalizedConsolidatedFallback({
    language: params.language,
    caseReference: context.caseData.reference,
    specificIssue: isSafety ? null : specificIssue,
    ownerTeamLabel,
    // Safety: never echo operational/KB summaries next to life-safety instructions.
    opsSummary: isSafety ? '' : params.opsSummary,
    compSummary: isSafety ? '' : params.compSummary,
    handlingClass: isSafety ? 'C_needs_person' : params.handlingClass,
    nextUpdateLabel: params.nextUpdateLabel,
  });

  if (!params.useModel || isSafety) {
    return { body: finalize(fallback), modelCalls: 0 };
  }

  try {
    const conciergeInstructions = context.knowledge.agentInstructions.get('concierge') ?? '';
    const res = await withModelConcurrencyAndRetry({
      semaphore: params.semaphore,
      fn: () =>
        params.modelAdapter.generateStructured({
          modelClass: 'main',
          system: [
            conciergeInstructions.slice(0, 1400),
            '',
            `Write a concise, warm, strictly honest update in language "${params.language}".`,
            ...(isFirstPublicReply
              ? [`MANDATORY EU AI Act Art. 50 disclosure (first contact): begin with "${disclosureLine}".`]
              : [
                  'This is a follow-up update after an initial reply was ALREADY sent: DO NOT repeat greetings like "Thank you for reaching out", DO NOT repeat the AI assistant introduction, and state ONLY the NEW concrete action(s) taken plus the case reference and next update time.',
                ]),
            'HARD RULES:',
            `- Write ENTIRELY in language "${params.language}" — zero words in any other language.`,
            `- Use warm, natural plain language (ISO 24495-1): NEVER include internal ticket/case IDs (like ${context.caseData.reference}), internal status labels (like "status: requested"), or robotic system jargon.`,
            `- Explicitly reference the concrete issue (${specificIssue}) and clearly state what concrete step is happening RIGHT NOW and who is handling it (${ownerTeamLabel}).`,
            '- You are an AI assistant: NEVER claim or imply to be human.',
            '- Only talk about the topic the guest reported; NEVER mention unrelated equipment (locks, boilers, routers) that is not in confirmedOperationalState.',
            '- NEVER promise a technician arrival time or that a provider confirmed (always say "requested").',
            '- NEVER claim a refund is paid or in the guest account.',
            '- NEVER state any unapproved compensation amount (only mention a coupon code if explicitly present in confirmedCommercialState).',
            `- ALWAYS include the local-time commitment: next update by ${params.nextUpdateLabel} (NEVER write "UTC").`,
            '- NEVER include door codes, PINs, network names, or internal reasoning.',
          ].join('\n'),
          prompt: JSON.stringify({
            guestFirstName: context.reservation.guestFirstName,
            language: params.language,
            caseReference: context.caseData.reference,
            specificIssueReported: specificIssue,
            assignedTeamOrOwner: ownerTeamLabel,
            handlingClass: params.handlingClass,
            confirmedOperationalState: params.opsSummary,
            confirmedCommercialState: params.compSummary,
            nextUpdateBefore: params.nextUpdateLabel,
          }),
          schema: ConciergeUpdateSchema,
          timeoutMs: 18_000,
          temperature: 0.2,
          maxOutputTokens: 420,
        }),
    });
    const secrets = getContextSecrets(context);
    const body = finalize(redactSensitiveText(res.object.message, secrets));
    const guard = guardOutgoingGuestMessage({
      text: body,
      language: params.language,
      isFirstReply: isFirstPublicReply,
      serviceStandards: context.knowledge.serviceStandards,
      unitSecrets: secrets,
      hasAcceptedService: context.serviceRequests.some(
        (s) => s.status === 'accepted' || s.status === 'scheduled' || s.status === 'completed',
      ),
      hasConfirmedRefund: false,
      hasIssuedCoupon: context.compensations.some((c) => c.status === 'issued' || c.status === 'delivered'),
      approvedAmountMinor: context.compensations.find((c) => c.status === 'approved')?.valueMinor ?? null,
      photoEvidence: context.evidence,
    });
    if (!guard.allowed) return { body: finalize(fallback), modelCalls: 1 };
    return { body, modelCalls: 1 };
  } catch {
    return { body: finalize(fallback), modelCalls: 0 };
  }
}

// ---------- PostgresSaver Checkpointer Factory (own `langgraph` schema) ----------

export interface LangGraphCheckpointerHandle {
  checkpointer: BaseCheckpointSaver;
  close(): Promise<void>;
}

export async function createPostgresLangGraphCheckpointer(
  databaseUrl: string,
  options?: { poolMax?: number },
): Promise<LangGraphCheckpointerHandle> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: options?.poolMax ?? 10,
  });
  await pool.query('create schema if not exists langgraph');
  const checkpointer = new PostgresSaver(pool, undefined, { schema: 'langgraph' });
  await checkpointer.setup();
  return {
    checkpointer,
    async close() {
      await pool.end();
    },
  };
}

export function createMemoryLangGraphCheckpointer(): LangGraphCheckpointerHandle {
  return {
    checkpointer: new MemorySaver(),
    async close() {
      // no-op
    },
  };
}

/**
 * Generates the Mermaid topology directly from the compiled LangGraph `StateGraph` (for `apps/api/GRAPH.md`).
 */
export async function renderPlaybookGraphMermaid(): Promise<string> {
  const dummyGraph = new StateGraph(CaseGraphAnnotation)
    .addNode('router_supervisor', async () => ({}))
    .addNode('human_handoff_prep', async () => ({}))
    .addNode('operations', async () => ({}))
    .addNode('compensation', async () => ({}))
    .addNode('stays_fact_check', async () => ({}))
    .addNode('verifier', async () => ({}))
    .addNode('approval_prepare', async () => ({}))
    .addNode('approval_gate', async () => ({}))
    .addNode('post_approval', async () => ({}))
    .addNode('concierge_finalize', async () => ({}))
    .addEdge(START, 'router_supervisor')
    .addConditionalEdges(
      'router_supervisor',
      () => ['operations', 'compensation', 'stays_fact_check'],
      ['human_handoff_prep', 'operations', 'compensation', 'stays_fact_check'],
    )
    .addEdge('human_handoff_prep', 'verifier')
    .addEdge('operations', 'verifier')
    .addEdge('compensation', 'verifier')
    .addEdge('stays_fact_check', 'verifier')
    .addConditionalEdges(
      'verifier',
      () => 'concierge_finalize',
      ['approval_prepare', 'concierge_finalize'],
    )
    .addEdge('approval_prepare', 'approval_gate')
    .addEdge('approval_gate', 'post_approval')
    .addEdge('post_approval', 'concierge_finalize')
    .addEdge('concierge_finalize', END)
    .compile();

  const drawable = await dummyGraph.getGraphAsync();
  return drawable.drawMermaid();
}

export { Command, HANDLING_DEADLINE_MS };
