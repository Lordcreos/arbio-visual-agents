import { useState } from 'react';
import { Link } from 'react-router';
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  Eye,
  GitBranch,
  Layers,
  Lock,
  Menu,
  MessageSquare,
  Mic,
  Shield,
  ShieldCheck,
  Terminal,
  User,
  Wrench,
  X,
} from 'lucide-react';
import { AGENT_REGISTRY, ROLE_HOME, type AgentId, type UiLocale } from '@arbio/contracts';
import { AUTH_STATUS, useAuth } from '../auth/AuthProvider';
import { BrandMark } from '../components/AppShell';
import { ShellPreferences } from '../components/ShellPreferences';
import { useI18n, type TranslationKey } from '../i18n';
import { cn } from '../lib/cn';

type PreviewScenarioId = 'heating' | 'lock';

interface PreviewScenarioCopy {
  readonly id: PreviewScenarioId;
  readonly tabLabel: string;
  readonly unitLabel: string;
  readonly categoryLabel: string;
  readonly guestQuote: string;
  readonly visionTitle: string;
  readonly visionSummary: string;
  readonly trackATitle: string;
  readonly trackAStatus: string;
  readonly trackADetail: string;
  readonly trackAMeta: string;
  readonly trackBTitle: string;
  readonly trackBStatus: string;
  readonly trackBDetail: string;
  readonly trackBMeta: string;
  readonly humanNote: string;
}

interface AgentCopyEntry {
  readonly summary: string;
  readonly tags: readonly [string, string];
}

interface LandingCopy {
  readonly nav: {
    readonly livePill: string;
    readonly agents: string;
    readonly architecture: string;
    readonly governance: string;
    readonly signIn: string;
    readonly openPortal: string;
  };
  readonly hero: {
    readonly eyebrow: string;
    readonly protocolNote: string;
    readonly titlePrefix: string;
    readonly titleAccent: string;
    readonly subtitle: string;
    readonly primaryCta: string;
    readonly openPortalCta: string;
    readonly secondaryCta: string;
    readonly targetsLabel: string;
    readonly targets: readonly {
      readonly code: string;
      readonly value: string;
      readonly label: string;
      readonly detail: string;
    }[];
  };
  readonly preview: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly rulePill: string;
    readonly guestStatementBadge: string;
    readonly aiObservationBadge: string;
    readonly verifiedFactLabel: string;
    readonly guestHeading: string;
    readonly visionHeading: string;
    readonly trackABadge: string;
    readonly trackBBadge: string;
    readonly humanBadge: string;
    readonly scenarios: Readonly<Record<PreviewScenarioId, PreviewScenarioCopy>>;
  };
  readonly fleet: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly subtitle: string;
    readonly rosterBadge: string;
    readonly foregroundLabel: string;
    readonly backgroundLabel: string;
    readonly speaksToGuestLabel: string;
    readonly engineEyebrow: string;
    readonly engineTitle: string;
    readonly engineBody: string;
    readonly engineTags: readonly [string, string, string];
    readonly agents: Readonly<Record<AgentId, AgentCopyEntry>>;
  };
  readonly architecture: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly subtitle: string;
    readonly guestSurface: {
      readonly badge: string;
      readonly title: string;
      readonly subtitle: string;
      readonly bullets: readonly string[];
      readonly sampleSender: string;
      readonly sampleMessage: string;
      readonly sampleChips: readonly [string, string];
    };
    readonly auditorSurface: {
      readonly badge: string;
      readonly title: string;
      readonly subtitle: string;
      readonly bullets: readonly string[];
      readonly ledgerHeading: string;
      readonly ledgerState: string;
      readonly ledgerRows: readonly {
        readonly version: string;
        readonly agent: string;
        readonly action: string;
      }[];
    };
  };
  readonly governance: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly subtitle: string;
    readonly provenanceHeading: string;
    readonly levels: readonly {
      readonly id: 'guest' | 'ai' | 'verified';
      readonly tier: string;
      readonly badge: string;
      readonly title: string;
      readonly description: string;
      readonly rule: string;
    }[];
    readonly sovereigntyBadge: string;
    readonly sovereigntyTitle: string;
    readonly sovereigntyBody: string;
    readonly guarantees: readonly string[];
  };
  readonly cta: {
    readonly title: string;
    readonly subtitle: string;
    readonly primaryCta: string;
    readonly openPortalCta: string;
    readonly secondaryCta: string;
    readonly footnotes: readonly [string, string, string];
  };
  readonly footer: {
    readonly tagline: string;
    readonly rights: string;
  };
}

const LANDING_COPY: Readonly<Record<UiLocale, LandingCopy>> = {
  en: {
    nav: {
      livePill: '7 Specialized Agents',
      agents: 'Agents',
      architecture: 'Architecture',
      governance: 'Governance',
      signIn: 'Sign in',
      openPortal: 'Open Portal',
    },
    hero: {
      eyebrow: 'Autonomous Guest Care',
      protocolNote: 'Dual-track resolution · Human auditor sovereignty',
      titlePrefix: 'Quiet hospitality operations, orchestrated by ',
      titleAccent: 'autonomous intelligence.',
      subtitle:
        'Seven specialized AI agents coordinate guest communication, on-site maintenance, stay changes, and policy-bounded compensation under continuous human auditor oversight.',
      primaryCta: 'Access Guest Portal / Sign In',
      openPortalCta: 'Open Portal',
      secondaryCta: 'Explore the 7 Agents',
      targetsLabel: 'Operational design targets',
      targets: [
        {
          code: 'TRIAGE_SLA',
          value: '≤20s',
          label: 'Triage target',
          detail: 'Fast-path classification & routing budget',
        },
        {
          code: 'FIRST_REPLY',
          value: '≤60s',
          label: 'First reply target',
          detail: 'Structured concierge acknowledgement',
        },
        {
          code: 'EVENT_LEDGER',
          value: '100%',
          label: 'Auditable event ledger',
          detail: 'Every tool action versioned on server',
        },
        {
          code: 'SOVEREIGNTY',
          value: 'Anytime',
          label: 'Human override anytime',
          detail: 'One-click takeover pauses autonomous replies',
        },
      ],
    },
    preview: {
      eyebrow: 'Architecture preview · Illustrative workflow',
      heading: 'Two independent resolution tracks',
      rulePill: 'Compensation never closes a repair',
      guestStatementBadge: 'Guest statement · unverified',
      aiObservationBadge: 'AI observation · unverified fact',
      verifiedFactLabel: 'Closure requires verified evidence',
      guestHeading: 'Guest report & visual intake',
      visionHeading: 'Multimodal photo observation',
      trackABadge: 'Track A · Operational Repair',
      trackBBadge: 'Track B · Commercial Compensation',
      humanBadge: 'HUMAN IN CONTROL',
      scenarios: {
        heating: {
          id: 'heating',
          tabLabel: 'No hot water',
          unitLabel: 'Illustrative case · Apartment equipment',
          categoryLabel: 'Plumbing & heating',
          guestQuote:
            '“The bathroom shower has only cold water this morning, and the boiler panel shows a flashing fault code.”',
          visionTitle: 'Boiler panel photo analyzed for triage',
          visionSummary:
            'Detected fault display pattern on wall unit. Attached to auditor inspection queue as an unverified AI observation.',
          trackATitle: 'Maintenance dispatch & repair verification',
          trackAStatus: 'Open · Provider dispatched',
          trackADetail:
            'Operations creates an idempotent maintenance task, dispatches an on-site technician, and keeps the track open until Verifier checks completion evidence.',
          trackAMeta: 'Agents: TRI → OPS → VER · Versioned state',
          trackBTitle: 'Policy-checked goodwill credit proposal',
          trackBStatus: 'Awaiting auditor approval',
          trackBDetail:
            'Compensation evaluates stay impact against commercial policy and queues a credit proposal for human review. Issuing credit cannot close Track A.',
          trackBMeta: 'Agent: CMP · Simulated payment provider',
          humanNote:
            'Human auditor reviews photo evidence, approves or rejects compensation, or takes direct control of the conversation at any moment.',
        },
        lock: {
          id: 'lock',
          tabLabel: 'Smart lock access',
          unitLabel: 'Illustrative case · Check-in & access',
          categoryLabel: 'Entry & lock hardware',
          guestQuote:
            '“The keypad blinked red twice and won’t accept our arrival code. We are outside the apartment door.”',
          visionTitle: 'Keypad LED photo analyzed for triage',
          visionSummary:
            'Observed red status indicator on keypad housing. Flagged urgent for fast-path triage without asserting lock hardware status as verified fact.',
          trackATitle: 'Access recovery & stay coordination',
          trackAStatus: 'Open · Escalated fast-path',
          trackADetail:
            'Stays validates reservation access window while Operations coordinates lock reset or backup entry. Track stays open until guest entry is confirmed.',
          trackAMeta: 'Agents: TRI → STA + OPS → VER · Urgent SLA',
          trackBTitle: 'Arrival delay courtesy proposal',
          trackBStatus: 'Not assessed yet',
          trackBDetail:
            'Commercial compensation remains separate until access is restored, ensuring goodwill credits never mask an unresolved entry incident.',
          trackBMeta: 'Agent: CMP · Independent commercial ledger',
          humanNote:
            'Urgent access issues immediately surface in the auditor decision queue with full case timeline and one-click human takeover.',
        },
      },
    },
    fleet: {
      eyebrow: 'Agent registry specification',
      heading: 'The 7-Agent Specialized Fleet',
      subtitle:
        'Each agent has a strict domain boundary, explicit tool permissions, and a dedicated identity channel. Only Concierge communicates with guests.',
      rosterBadge: 'Registry-driven fleet',
      foregroundLabel: 'Foreground · SLA clock',
      backgroundLabel: 'Background · Watchdog',
      speaksToGuestLabel: 'Speaks to guest',
      engineEyebrow: 'Orchestration boundary',
      engineTitle: 'Deterministic Playbook Engine',
      engineBody:
        'Orchestration is server code, not an unconstrained prompt. Playbooks enforce idempotency keys, optimistic case versioning, and hard timeout fallbacks.',
      engineTags: ['Idempotent tools', 'Case versioning', 'Timeout failsafe'],
      agents: {
        triage: {
          summary:
            'Classifies incoming guest issues, links related signals, and decides fast-path routing or immediate staff escalation within the 20s budget.',
          tags: ['Fast classification', 'Escalation routing'],
        },
        concierge: {
          summary:
            'Primary guest spokesperson and case coordinator. Delivers calm, multilingual replies across chat and voice while delegating work to specialists.',
          tags: ['Guest spokesperson', 'Multilingual chat'],
        },
        operations: {
          summary:
            'Coordinates apartment maintenance, cleaning dispatches, and on-site service scheduling through server-validated work orders.',
          tags: ['Maintenance dispatch', 'Vendor coordination'],
        },
        stays: {
          summary:
            'Handles check-in and check-out windows, stay extensions, access schedules, and unit relocation proposals when an apartment is impacted.',
          tags: ['Check-in windows', 'Relocation proposals'],
        },
        compensation: {
          summary:
            'Computes policy-checked goodwill credits, coupons, and refund proposals inside strict commercial bounds—always decoupled from physical repair.',
          tags: ['Policy-checked credits', 'Approval thresholds'],
        },
        verifier: {
          summary:
            'Audits evidence, policy rules, and closure checklists before a repair track may close, preventing premature or unverified resolution.',
          tags: ['Evidence audit', 'Closure checklist'],
        },
        sentinel: {
          summary:
            'Runs continuously in the background to detect SLA timer risks, operational anomalies, and conflicting knowledge-base rules.',
          tags: ['Timer watchdogs', 'KB conflict checks'],
        },
      },
    },
    architecture: {
      eyebrow: 'Dual-surface architecture',
      heading: 'Calm hospitality for guests. Dense precision for auditors.',
      subtitle:
        'Arcova separates the serene guest portal from the real-time operational console while syncing both from one authoritative server event stream.',
      guestSurface: {
        badge: 'Surface I · Guest Portal',
        title: 'Guest Stay & Help Center + Photo / Voice Chat',
        subtitle:
          'Editorial typography and clear status passes guide guests through self-service answers, photo issue reporting, and live concierge messaging.',
        bullets: [
          'Instant stay dossier and searchable apartment help center',
          'Guided issue intake with photo attachments and web voice or text chat',
          'Honest two-track progress showing repair steps separately from compensation',
        ],
        sampleSender: 'CON · Arcova Concierge',
        sampleMessage:
          'We have logged your photo and dispatched maintenance for the shower heating. Your repair track stays open until we verify hot water is restored.',
        sampleChips: ['Photo attached', 'Live status pass'],
      },
      auditorSurface: {
        badge: 'Surface II · Auditor Console',
        title: 'Auditor Operations Console + Kanban + AI Vision Evidence',
        subtitle:
          'A disciplined multi-agent command workspace with Kanban stages, SLA departures sorting, multimodal photo inspection, private notes, and takeover controls.',
        bullets: [
          'Live 7-agent presence strip with case focus indicators and Kanban / SLA views',
          'AI vision evidence inspection clearly separated from verified site facts',
          'Pending review inbox for commercial approvals and one-click Human Takeover',
        ],
        ledgerHeading: 'SERVER_EVENT_LEDGER',
        ledgerState: 'APPEND-ONLY · VERSIONED',
        ledgerRows: [
          { version: 'v1', agent: 'TRI', action: 'triage.decided · fast-path routed' },
          { version: 'v2', agent: 'CON', action: 'message.sent · guest acknowledged' },
          { version: 'v3', agent: 'OPS', action: 'task.delegated · repair track opened' },
          { version: 'v4', agent: 'CMP', action: 'review.requested · awaiting human sign-off' },
        ],
      },
    },
    governance: {
      eyebrow: 'Human sovereignty & provenance',
      heading: 'Three provenance tiers. Never conflated.',
      subtitle:
        'No model output or UI animation creates evidence of success. Every claim carries its source tier so auditors and guests always know what is verified.',
      provenanceHeading: 'Strict provenance contract',
      levels: [
        {
          id: 'guest',
          tier: 'Tier 1',
          badge: 'Guest statement · unverified',
          title: 'Guest Statement',
          description:
            'What the guest reported via guided intake, chat, or voice. Preserved verbatim as the starting signal of the case.',
          rule: 'Triggers triage; never treated as confirmed hardware or vendor completion.',
        },
        {
          id: 'ai',
          tier: 'Tier 2',
          badge: 'AI observation · unverified',
          title: 'AI Observation',
          description:
            'Multimodal photo analysis or model classification derived from guest media. Styled in neutral/violet tones—never emerald.',
          rule: 'Assists diagnosis and prioritization; cannot close a verification checklist alone.',
        },
        {
          id: 'verified',
          tier: 'Tier 3',
          badge: 'Verified fact · confirmed',
          title: 'Verified Fact',
          description:
            'Persisted server record, staff confirmation, or verified closure evidence checked against policy requirements.',
          rule: 'The only provenance tier rendered in emerald and eligible to resolve a repair.',
        },
      ],
      sovereigntyBadge: 'HUMAN IN CONTROL',
      sovereigntyTitle: 'Sovereign human authority built into the server layer',
      sovereigntyBody:
        'Prompts are never access control. Every database write runs on the server with explicit organization checks, idempotency keys, and case version validation.',
      guarantees: [
        'One-click Human Takeover immediately pauses autonomous replies on a case',
        'Compensation proposals above policy bounds require explicit auditor sign-off',
        'Row-level security isolates organizations; browser clients never write directly to Postgres',
      ],
    },
    cta: {
      title: 'Step into calm, auditable hospitality care.',
      subtitle:
        'Sign in with a passwordless 6-digit email code to enter the Guest Portal or Auditor Operations Console.',
      primaryCta: 'Sign in with email code',
      openPortalCta: 'Open your workspace',
      secondaryCta: 'Review the 7 agents',
      footnotes: [
        'Passwordless 6-digit email OTP',
        'English · Español · Deutsch',
        'Obsidian Atelier & Atelier Alabaster',
      ],
    },
    footer: {
      tagline: 'Multi-agent guest care with deterministic server execution and human oversight.',
      rights: 'Arcova · Built for Arbio',
    },
  },
  es: {
    nav: {
      livePill: '7 Agentes Especializados',
      agents: 'Agentes',
      architecture: 'Arquitectura',
      governance: 'Gobernanza',
      signIn: 'Iniciar sesión',
      openPortal: 'Abrir portal',
    },
    hero: {
      eyebrow: 'Atención Autónoma al Huésped',
      protocolNote: 'Resolución en doble vía · Soberanía del auditor humano',
      titlePrefix: 'Operaciones hoteleras silenciosas, orquestadas por ',
      titleAccent: 'inteligencia autónoma.',
      subtitle:
        'Siete agentes de IA especializados coordinan la atención al huésped, el mantenimiento en sitio, los cambios de estancia y la compensación según política bajo supervisión humana continua.',
      primaryCta: 'Acceder al portal / Iniciar sesión',
      openPortalCta: 'Abrir portal',
      secondaryCta: 'Explorar los 7 agentes',
      targetsLabel: 'Objetivos operativos de diseño',
      targets: [
        {
          code: 'SLA_TRIAJE',
          value: '≤20 s',
          label: 'Objetivo de triaje',
          detail: 'Clasificación rápida y enrutamiento inicial',
        },
        {
          code: 'PRIMERA_RESP',
          value: '≤60 s',
          label: 'Objetivo de primera respuesta',
          detail: 'Acuse estructurado del Concierge',
        },
        {
          code: 'REGISTRO_EVENTOS',
          value: '100 %',
          label: 'Registro auditable de eventos',
          detail: 'Cada acción versionada en servidor',
        },
        {
          code: 'SOBERANIA',
          value: 'Siempre',
          label: 'Control humano en todo momento',
          detail: 'Toma de control en un clic sobre el caso',
        },
      ],
    },
    preview: {
      eyebrow: 'Vista de arquitectura · Flujo ilustrativo',
      heading: 'Dos vías de resolución independientes',
      rulePill: 'La compensación nunca cierra una reparación',
      guestStatementBadge: 'Declaración del huésped · sin verificar',
      aiObservationBadge: 'Observación de IA · hecho sin verificar',
      verifiedFactLabel: 'El cierre exige evidencia verificada',
      guestHeading: 'Reporte del huésped y captura visual',
      visionHeading: 'Observación multimodal de foto',
      trackABadge: 'Vía A · Reparación Operativa',
      trackBBadge: 'Vía B · Compensación Comercial',
      humanBadge: 'HUMANO AL CONTROL',
      scenarios: {
        heating: {
          id: 'heating',
          tabLabel: 'Sin agua caliente',
          unitLabel: 'Caso ilustrativo · Equipamiento del apartamento',
          categoryLabel: 'Fontanería y calefacción',
          guestQuote:
            '«La ducha del baño solo tiene agua fría esta mañana y el panel de la caldera muestra un código intermitente.»',
          visionTitle: 'Foto del panel analizada para triaje',
          visionSummary:
            'Se detectó un código de fallo en el panel mural. Se adjunta a la revisión del auditor como observación de IA no verificada.',
          trackATitle: 'Despacho de mantenimiento y verificación',
          trackAStatus: 'Abierta · Técnico asignado',
          trackADetail:
            'Operaciones crea una tarea idempotente, coordina la visita técnica y mantiene la vía abierta hasta que el Verificador compruebe la resolución.',
          trackAMeta: 'Agentes: TRI → OPS → VER · Estado versionado',
          trackBTitle: 'Propuesta de crédito revisada por política',
          trackBStatus: 'Pendiente de aprobación humana',
          trackBDetail:
            'Compensación calcula el impacto según política comercial y envía la propuesta al auditor. Emitir crédito nunca cierra la Vía A.',
          trackBMeta: 'Agente: CMP · Proveedor de pago simulado',
          humanNote:
            'El auditor humano revisa la evidencia fotográfica, aprueba o rechaza la compensación o toma control directo de la conversación.',
        },
        lock: {
          id: 'lock',
          tabLabel: 'Acceso cerradura',
          unitLabel: 'Caso ilustrativo · Check-in y acceso',
          categoryLabel: 'Acceso y cerradura inteligente',
          guestQuote:
            '«El teclado parpadeó en rojo dos veces y no acepta nuestro código de llegada. Estamos fuera del apartamento.»',
          visionTitle: 'Foto del teclado analizada para triaje',
          visionSummary:
            'Se observa indicador LED rojo en el teclado. Marcado como urgente sin afirmar el estado físico del hardware como hecho verificado.',
          trackATitle: 'Recuperación de acceso y coordinación de estancia',
          trackAStatus: 'Abierta · Escalado rápido',
          trackADetail:
            'Estancias valida la ventana de llegada mientras Operaciones coordina el reinicio o acceso alternativo hasta confirmar el ingreso.',
          trackAMeta: 'Agentes: TRI → STA + OPS → VER · SLA urgente',
          trackBTitle: 'Propuesta de cortesía por retraso',
          trackBStatus: 'Aún sin evaluar',
          trackBDetail:
            'La compensación comercial se evalúa por separado tras restablecer el acceso para no ocultar nunca una incidencia abierta.',
          trackBMeta: 'Agente: CMP · Registro comercial independiente',
          humanNote:
            'Las incidencias urgentes de acceso aparecen de inmediato en la bandeja del auditor con cronología completa y toma de control en un clic.',
        },
      },
    },
    fleet: {
      eyebrow: 'Especificación del registro de agentes',
      heading: 'La flota especializada de 7 agentes',
      subtitle:
        'Cada agente opera con límites claros de dominio, herramientas autorizadas y canal visual propio. Solo Concierge conversa con el huésped.',
      rosterBadge: 'Flota definida por contrato',
      foregroundLabel: 'Primer plano · Reloj SLA',
      backgroundLabel: 'Segundo plano · Vigilancia',
      speaksToGuestLabel: 'Habla con el huésped',
      engineEyebrow: 'Límite de orquestación',
      engineTitle: 'Motor de Playbooks Determinista',
      engineBody:
        'La orquestación corre en código de servidor, no en un prompt libre. Los playbooks aplican claves de idempotencia, versionado optimista y salvaguardas de tiempo.',
      engineTags: ['Herramientas idempotentes', 'Versionado de caso', 'Failsafe de SLA'],
      agents: {
        triage: {
          summary:
            'Clasifica incidencias entrantes, vincula señales relacionadas y decide el enrutamiento o escalado inmediato dentro del margen de 20 s.',
          tags: ['Clasificación rápida', 'Enrutamiento de escalado'],
        },
        concierge: {
          summary:
            'Portavoz principal y coordinador del huésped. Responde con claridad en varios idiomas por chat o voz mientras delega a especialistas.',
          tags: ['Portavoz del huésped', 'Chat multilingüe'],
        },
        operations: {
          summary:
            'Coordina mantenimiento, limpieza y agenda de técnicos en sitio mediante órdenes validadas en servidor.',
          tags: ['Órdenes de mantenimiento', 'Coordinación en sitio'],
        },
        stays: {
          summary:
            'Gestiona ventanas de check-in y check-out, extensiones de estancia y propuestas de cambio de apartamento.',
          tags: ['Ventanas de acceso', 'Propuestas de cambio'],
        },
        compensation: {
          summary:
            'Calcula cupones, créditos y reembolsos según límites de política comercial, siempre desacoplados de la reparación física.',
          tags: ['Créditos por política', 'Umbrales de aprobación'],
        },
        verifier: {
          summary:
            'Verifica evidencias, reglas de política y listas de cierre antes de permitir resolver una vía de reparación.',
          tags: ['Auditoría de evidencia', 'Lista de cierre'],
        },
        sentinel: {
          summary:
            'Vigila continuamente en segundo plano temporizadores SLA, anomalías operativas y conflictos de base de conocimiento.',
          tags: ['Vigilancia de SLA', 'Conflictos de conocimiento'],
        },
      },
    },
    architecture: {
      eyebrow: 'Arquitectura de doble superficie',
      heading: 'Calma editorial para huéspedes. Precisión operativa para auditores.',
      subtitle:
        'Arcova separa el portal sereno del huésped de la consola de operaciones, sincronizando ambos desde el mismo flujo de eventos de servidor.',
      guestSurface: {
        badge: 'Superficie I · Portal del Huésped',
        title: 'Estancia, Centro de Ayuda y Chat con Foto / Voz',
        subtitle:
          'Tipografía editorial y tarjetas de estado claras acompañan al huésped con autoservicio, reporte fotográfico y chat o voz con Concierge.',
        bullets: [
          'Ficha de estancia y centro de ayuda buscable del apartamento',
          'Reporte guiado de incidencias con fotos y chat web de texto o voz',
          'Progreso transparente en dos vías separando reparación y compensación',
        ],
        sampleSender: 'CON · Arcova Concierge',
        sampleMessage:
          'Hemos registrado tu foto y asignado mantenimiento para el agua caliente. La vía de reparación seguirá abierta hasta verificar el servicio.',
        sampleChips: ['Foto adjunta', 'Estado en vivo'],
      },
      auditorSurface: {
        badge: 'Superficie II · Consola de Auditoría',
        title: 'Consola Operativa + Kanban + Evidencia Visual IA',
        subtitle:
          'Entorno denso de supervisión con etapas Kanban, vista por vencimiento SLA, inspección visual IA, notas privadas y toma de control humano.',
        bullets: [
          'Banda en vivo de los 7 agentes con foco de caso y vistas Kanban / SLA',
          'Inspección de evidencia visual IA separada de los hechos verificados',
          'Bandeja de aprobaciones comerciales y toma de control en un clic',
        ],
        ledgerHeading: 'REGISTRO_EVENTOS_SERVIDOR',
        ledgerState: 'INMUTABLE · VERSIONADO',
        ledgerRows: [
          { version: 'v1', agent: 'TRI', action: 'triage.decided · enrutado rápido' },
          { version: 'v2', agent: 'CON', action: 'message.sent · huésped informado' },
          { version: 'v3', agent: 'OPS', action: 'task.delegated · vía reparación abierta' },
          { version: 'v4', agent: 'CMP', action: 'review.requested · espera aprobación' },
        ],
      },
    },
    governance: {
      eyebrow: 'Soberanía humana y procedencia',
      heading: 'Tres niveles de procedencia. Nunca mezclados.',
      subtitle:
        'Ningún texto del modelo ni animación crea prueba de éxito. Cada dato muestra su origen para distinguir siempre qué está verificado.',
      provenanceHeading: 'Contrato estricto de procedencia',
      levels: [
        {
          id: 'guest',
          tier: 'Nivel 1',
          badge: 'Declaración del huésped · sin verificar',
          title: 'Declaración del Huésped',
          description:
            'Lo que reporta el huésped mediante flujo guiado, chat o voz. Se conserva literal como señal inicial del caso.',
          rule: 'Inicia el triaje; nunca se trata como confirmación técnica ni cierre de obra.',
        },
        {
          id: 'ai',
          tier: 'Nivel 2',
          badge: 'Observación de IA · sin verificar',
          title: 'Observación de IA',
          description:
            'Análisis multimodal de fotos o clasificación automática sobre archivos del huésped. Nunca se muestra en verde esmeralda.',
          rule: 'Ayuda a diagnosticar y priorizar; nunca cierra por sí sola una verificación.',
        },
        {
          id: 'verified',
          tier: 'Nivel 3',
          badge: 'Hecho verificado · confirmado',
          title: 'Hecho Verificado',
          description:
            'Registro persistido en servidor, confirmación del equipo o prueba verificada frente a los requisitos de política.',
          rule: 'Único nivel mostrado en esmeralda y válido para cerrar una reparación.',
        },
      ],
      sovereigntyBadge: 'HUMANO AL CONTROL',
      sovereigntyTitle: 'Autoridad humana soberana garantizada en el servidor',
      sovereigntyBody:
        'El prompt nunca es control de acceso. Cada escritura en base de datos se ejecuta en servidor con verificación explícita de organización, idempotencia y versión del caso.',
      guarantees: [
        'La toma de control humano pausa de inmediato las respuestas autónomas',
        'Las compensaciones por encima del umbral exigen firma explícita del auditor',
        'RLS aísla organizaciones; el cliente navegador nunca escribe directamente en Postgres',
      ],
    },
    cta: {
      title: 'Accede a una atención hotelera serena y auditable.',
      subtitle:
        'Inicia sesión con un código de 6 dígitos por correo para entrar al Portal del Huésped o a la Consola de Auditoría.',
      primaryCta: 'Iniciar sesión con código',
      openPortalCta: 'Abrir tu espacio',
      secondaryCta: 'Ver los 7 agentes',
      footnotes: [
        'Acceso sin contraseña con código OTP de 6 dígitos',
        'English · Español · Deutsch',
        'Obsidian Atelier y Atelier Alabaster',
      ],
    },
    footer: {
      tagline: 'Atención multiagente con ejecución determinista en servidor y supervisión humana.',
      rights: 'Arcova · Creado para Arbio',
    },
  },
  de: {
    nav: {
      livePill: '7 Spezialisierte Agenten',
      agents: 'Agenten',
      architecture: 'Architektur',
      governance: 'Governance',
      signIn: 'Anmelden',
      openPortal: 'Portal öffnen',
    },
    hero: {
      eyebrow: 'Autonome Gästebetreuung',
      protocolNote: 'Zwei-Spuren-Lösung · Menschliche Prüfer-Souveränität',
      titlePrefix: 'Ruhiger Hospitality-Betrieb, orchestriert von ',
      titleAccent: 'autonomer Intelligenz.',
      subtitle:
        'Sieben spezialisierte KI-Agenten koordinieren Gästekommunikation, Wartung vor Ort, Aufenthaltsänderungen und richtliniengeprüfte Kulanz unter ständiger menschlicher Aufsicht.',
      primaryCta: 'Gästeportal / Anmelden',
      openPortalCta: 'Portal öffnen',
      secondaryCta: 'Die 7 Agenten entdecken',
      targetsLabel: 'Operative Zielwerte',
      targets: [
        {
          code: 'TRIAGE_ZIEL',
          value: '≤20 s',
          label: 'Triage-Ziel',
          detail: 'Schnelle Einstufung & Weiterleitung',
        },
        {
          code: 'ERSTANTWORT',
          value: '≤60 s',
          label: 'Erstantwort-Ziel',
          detail: 'Strukturierte Concierge-Rückmeldung',
        },
        {
          code: 'EREIGNISLOG',
          value: '100 %',
          label: 'Prüfbares Ereignisprotokoll',
          detail: 'Jede Server-Aktion sauber versioniert',
        },
        {
          code: 'KONTROLLE',
          value: 'Jederzeit',
          label: 'Menschliche Übernahme',
          detail: 'Ein Klick pausiert autonome Antworten sofort',
        },
      ],
    },
    preview: {
      eyebrow: 'Architekturvorschau · Beispielhafter Ablauf',
      heading: 'Zwei unabhängige Lösungsspuren',
      rulePill: 'Kulanz schließt niemals eine Reparatur',
      guestStatementBadge: 'Gästeangabe · unbestätigt',
      aiObservationBadge: 'KI-Beobachtung · unbestätigter Hinweis',
      verifiedFactLabel: 'Abschluss erfordert geprüften Nachweis',
      guestHeading: 'Gästemeldung & visuelle Erfassung',
      visionHeading: 'Multimodale Fotoauswertung',
      trackABadge: 'Spur A · Operative Reparatur',
      trackBBadge: 'Spur B · Kommerzielle Kulanz',
      humanBadge: 'MENSCH HAT KONTROLLE',
      scenarios: {
        heating: {
          id: 'heating',
          tabLabel: 'Kein Warmwasser',
          unitLabel: 'Beispielfall · Wohnungsausstattung',
          categoryLabel: 'Sanitär & Heizung',
          guestQuote:
            '„Die Dusche hat heute Morgen nur kaltes Wasser und das Heizungsdisplay zeigt einen blinkenden Fehlercode.“',
          visionTitle: 'Foto des Bedienfelds für Triage ausgewertet',
          visionSummary:
            'Fehlermuster am Wandgerät erkannt. Als unbestätigte KI-Beobachtung für die Prüfer-Ansicht hinterlegt.',
          trackATitle: 'Wartungsauftrag & Abschlussprüfung',
          trackAStatus: 'Offen · Techniker beauftragt',
          trackADetail:
            'Betrieb legt einen idempotenten Auftrag an, koordiniert den Einsatz vor Ort und hält die Spur offen, bis der Prüfagent den Nachweis bestätigt.',
          trackAMeta: 'Agenten: TRI → OPS → VER · Versionierter Status',
          trackBTitle: 'Richtliniengeprüfter Kulanzvorschlag',
          trackBStatus: 'Wartet auf Prüfer-Freigabe',
          trackBDetail:
            'Kulanz berechnet den Vorschlag anhand der Geschäftsrichtlinie zur Freigabe. Eine Gutschrift kann Spur A niemals abschließen.',
          trackBMeta: 'Agent: CMP · Simulierter Zahlungsanbieter',
          humanNote:
            'Menschliche Prüfer begutachten Fotos, genehmigen oder lehnen Kulanz ab oder übernehmen das Gespräch jederzeit direkt.',
        },
        lock: {
          id: 'lock',
          tabLabel: 'Smart-Lock-Zugang',
          unitLabel: 'Beispielfall · Check-in & Zugang',
          categoryLabel: 'Türzugang & Schloss',
          guestQuote:
            '„Das Tastenfeld blinkte zweimal rot und akzeptiert unseren Anreisecode nicht. Wir stehen vor der Tür.“',
          visionTitle: 'Tastenfeld-Foto für Triage ausgewertet',
          visionSummary:
            'Rote Status-LED erkannt. Als dringende Triage markiert, ohne den Schlosszustand ungeprüft als Fakt auszugeben.',
          trackATitle: 'Zugangswiederherstellung & Aufenthaltskoordination',
          trackAStatus: 'Offen · Eil-Eskalation',
          trackADetail:
            'Aufenthalte prüft das Zugangszeitfenster, während Betrieb Reset oder Ersatzzugang koordiniert, bis der Eintritt bestätigt ist.',
          trackAMeta: 'Agenten: TRI → STA + OPS → VER · Dringendes SLA',
          trackBTitle: 'Kulanz für Anreiseverzögerung',
          trackBStatus: 'Noch nicht bewertet',
          trackBDetail:
            'Kommerzielle Kulanz bleibt vollständig getrennt, damit Gutschriften nie ein ungelöstes Zugangsproblem überdecken.',
          trackBMeta: 'Agent: CMP · Getrenntes Kulanzregister',
          humanNote:
            'Dringende Zugangsprobleme erscheinen sofort in der Entscheidungsliste der Prüfkonsole mit voller Chronologie und Übernahme per Klick.',
        },
      },
    },
    fleet: {
      eyebrow: 'Agenten-Registry-Spezifikation',
      heading: 'Die spezialisierte 7-Agenten-Flotte',
      subtitle:
        'Jeder Agent arbeitet in klaren Zuständigkeitsgrenzen mit expliziten Server-Tools und eigener Farbkennung. Nur Concierge spricht mit Gästen.',
      rosterBadge: 'Vertragsgesteuerte Flotte',
      foregroundLabel: 'Vordergrund · SLA-Takt',
      backgroundLabel: 'Hintergrund · Wächter',
      speaksToGuestLabel: 'Spricht mit Gast',
      engineEyebrow: 'Orchestrierungsgrenze',
      engineTitle: 'Deterministische Playbook-Engine',
      engineBody:
        'Die Orchestrierung läuft als deterministischer Servercode. Playbooks erzwingen Idempotenz, Fallversionierung und verlässliche Zeit-Failsafes.',
      engineTags: ['Idempotente Tools', 'Fallversionierung', 'SLA-Failsafe'],
      agents: {
        triage: {
          summary:
            'Stuft eingehende Meldungen schnell ein, verknüpft Signale und routet innerhalb des 20-Sekunden-Budgets an Agenten oder Team.',
          tags: ['Schnelle Einstufung', 'Eskalationsrouting'],
        },
        concierge: {
          summary:
            'Hauptansprechpartner für Gäste. Antwortet ruhig und mehrsprachig per Chat oder Sprache und delegiert Aufgaben an Spezialisten.',
          tags: ['Gäste-Ansprechpartner', 'Mehrsprachiger Chat'],
        },
        operations: {
          summary:
            'Koordiniert Wartung, Reinigung und Techniker vor Ort über serverseitig validierte Arbeitsaufträge.',
          tags: ['Wartungseinsatz', 'Dienstleister-Koordination'],
        },
        stays: {
          summary:
            'Steuert Check-in-/Check-out-Zeiten, Verlängerungen sowie Vorschläge zum Wohnungswechsel bei Beeinträchtigungen.',
          tags: ['Zugangszeiten', 'Umzugsvorschläge'],
        },
        compensation: {
          summary:
            'Berechnet richtliniengeprüfte Gutscheine, Rabatte und Erstattungen innerhalb fester Grenzen – getrennt von der Reparatur.',
          tags: ['Richtlinien-Kulanz', 'Freigabegrenzen'],
        },
        verifier: {
          summary:
            'Prüft Nachweise, Richtlinien und Abschlusskriterien, bevor eine Reparaturspur als gelöst markiert werden darf.',
          tags: ['Nachweisprüfung', 'Abschluss-Checkliste'],
        },
        sentinel: {
          summary:
            'Überwacht im Hintergrund laufend SLA-Timer, operative Auffälligkeiten und Konflikte in der Wissensbasis.',
          tags: ['Timer-Überwachung', 'Wissenskonflikte'],
        },
      },
    },
    architecture: {
      eyebrow: 'Zwei-Oberflächen-Architektur',
      heading: 'Ruhige Gastfreundschaft für Gäste. Präzise Übersicht für Prüfer.',
      subtitle:
        'Arcova trennt das ruhige Gästeportal konsequent von der operativen Prüfkonsole – beide gespeist aus demselben autoritativen Server-Ereignisstrom.',
      guestSurface: {
        badge: 'Oberfläche I · Gästeportal',
        title: 'Aufenthalt, Hilfecenter & Foto-/Sprach-Chat',
        subtitle:
          'Redaktionelle Typografie und klare Statuskarten führen Gäste durch Selbsthilfe, Fotomeldung und Live-Concierge-Chat.',
        bullets: [
          'Aufenthaltsübersicht und durchsuchbares Wohnungs-Hilfecenter',
          'Geführte Problemmeldung mit Foto-Upload sowie Web-Chat und Sprache',
          'Transparente Zwei-Spuren-Ansicht für Reparatur und Kulanz',
        ],
        sampleSender: 'CON · Arcova Concierge',
        sampleMessage:
          'Wir haben dein Foto erfasst und die Wartung für das Warmwasser beauftragt. Die Reparaturspur bleibt bis zur bestätigten Behebung offen.',
        sampleChips: ['Foto angehängt', 'Live-Statuskarte'],
      },
      auditorSurface: {
        badge: 'Oberfläche II · Prüfkonsole',
        title: 'Prüfkonsole + Kanban + KI-Fotoevidenz + Übernahme',
        subtitle:
          'Kompakte Leitstelle mit Kanban-Phasen, SLA-Abfahrten, multimodaler Fotoprüfung, internen Notizen und direkter menschlicher Übernahme.',
        bullets: [
          'Live-Leiste aller 7 Agenten mit Fall-Fokus sowie Kanban- und SLA-Ansicht',
          'KI-Fotoauswertung strikt getrennt von bestätigten Fakten',
          'Freigabe-Posteingang für Kulanz und sofortige menschliche Übernahme',
        ],
        ledgerHeading: 'SERVER_EREIGNISPROTOKOLL',
        ledgerState: 'APPEND-ONLY · VERSIONIERT',
        ledgerRows: [
          { version: 'v1', agent: 'TRI', action: 'triage.decided · Schnellpfad geroutet' },
          { version: 'v2', agent: 'CON', action: 'message.sent · Gast informiert' },
          { version: 'v3', agent: 'OPS', action: 'task.delegated · Reparatur eröffnet' },
          { version: 'v4', agent: 'CMP', action: 'review.requested · wartet auf Freigabe' },
        ],
      },
    },
    governance: {
      eyebrow: 'Menschliche Souveränität & Herkunft',
      heading: 'Drei Herkunftsstufen. Niemals vermischt.',
      subtitle:
        'Kein Modelltext und keine Animation erzeugt einen Erfolgsnachweis. Jede Aussage trägt ihre Herkunftsstufe für vollständige Klarheit.',
      provenanceHeading: 'Striktes Herkunftsmodell',
      levels: [
        {
          id: 'guest',
          tier: 'Stufe 1',
          badge: 'Gästeangabe · unbestätigt',
          title: 'Gästeangabe',
          description:
            'Was der Gast im geführten Ablauf, Chat oder per Sprache gemeldet hat. Wird unverändert als Ausgangssignal dokumentiert.',
          rule: 'Startet die Triage; gilt nie automatisch als bestätigte technische Tatsache.',
        },
        {
          id: 'ai',
          tier: 'Stufe 2',
          badge: 'KI-Beobachtung · unbestätigt',
          title: 'KI-Beobachtung',
          description:
            'Multimodale Fotoanalyse oder automatische Einordnung aus Gästedateien. Bewusst nicht in Smaragdgrün dargestellt.',
          rule: 'Unterstützt Diagnose und Priorisierung; schließt allein keine Prüfung ab.',
        },
        {
          id: 'verified',
          tier: 'Stufe 3',
          badge: 'Bestätigter Fakt · verifiziert',
          title: 'Bestätigter Fakt',
          description:
            'Persistierter Servereintrag, Team-Bestätigung oder geprüfter Abschlussnachweis gemäß Richtlinie.',
          rule: 'Einzige Stufe in Smaragdgrün und einzige Grundlage zum Schließen einer Reparatur.',
        },
      ],
      sovereigntyBadge: 'MENSCH HAT KONTROLLE',
      sovereigntyTitle: 'Menschliche Entscheidungsmacht direkt in der Serverschicht',
      sovereigntyBody:
        'Ein Prompt ist niemals Zugriffskontrolle. Jede Datenbankänderung läuft serverseitig mit Organisationsprüfung, Idempotenz und Fallversionierung.',
      guarantees: [
        'Menschliche Übernahme pausiert autonome Antworten auf dem Fall sofort',
        'Kulanzvorschläge oberhalb von Richtliniengrenzen erfordern Prüfer-Freigabe',
        'Row-Level Security trennt Mandanten; der Browser schreibt nie direkt in Postgres',
      ],
    },
    cta: {
      title: 'Bereit für ruhige, prüfbare Gästebetreuung.',
      subtitle:
        'Melde dich passwortlos per 6-stelligem E-Mail-Code für das Gästeportal oder die Prüfkonsole an.',
      primaryCta: 'Mit E-Mail-Code anmelden',
      openPortalCta: 'Arbeitsbereich öffnen',
      secondaryCta: 'Die 7 Agenten ansehen',
      footnotes: [
        'Passwortloser 6-stelliger E-Mail-OTP',
        'English · Español · Deutsch',
        'Obsidian Atelier & Atelier Alabaster',
      ],
    },
    footer: {
      tagline: 'Multi-Agenten-Gästebetreuung mit deterministischer Server-Ausführung und menschlicher Aufsicht.',
      rights: 'Arcova · Entwickelt für Arbio',
    },
  },
};

const AGENT_STYLE_MAP: Readonly<
  Record<
    AgentId,
    {
      readonly dot: string;
      readonly badge: string;
    }
  >
> = {
  triage: {
    dot: 'bg-agent-triage',
    badge: 'border-agent-triage/35 bg-agent-triage/12 text-agent-triage-text',
  },
  concierge: {
    dot: 'bg-agent-concierge',
    badge: 'border-agent-concierge/35 bg-agent-concierge/12 text-agent-concierge-text',
  },
  operations: {
    dot: 'bg-agent-operations',
    badge: 'border-agent-operations/35 bg-agent-operations/12 text-agent-operations-text',
  },
  stays: {
    dot: 'bg-agent-stays',
    badge: 'border-agent-stays/35 bg-agent-stays/12 text-agent-stays-text',
  },
  compensation: {
    dot: 'bg-agent-compensation',
    badge: 'border-agent-compensation/35 bg-agent-compensation/12 text-agent-compensation-text',
  },
  verifier: {
    dot: 'bg-agent-verifier',
    badge: 'border-agent-verifier/35 bg-agent-verifier/12 text-agent-verifier-text',
  },
  sentinel: {
    dot: 'bg-agent-sentinel',
    badge: 'border-agent-sentinel/35 bg-agent-sentinel/12 text-agent-sentinel-text',
  },
};

const SCENARIO_ORDER: readonly PreviewScenarioId[] = ['heating', 'lock'];

export function LandingPage() {
  const { status, me } = useAuth();
  const { locale, t } = useI18n();
  const [scenarioId, setScenarioId] = useState<PreviewScenarioId>('heating');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const copy = LANDING_COPY[locale] ?? LANDING_COPY.en;
  const isAuthenticated = status === AUTH_STATUS.AUTHENTICATED && me !== null;
  const portalPath = isAuthenticated ? ROLE_HOME[me.role] : '/login';
  const navCtaLabel = isAuthenticated ? copy.nav.openPortal : copy.nav.signIn;
  const heroPrimaryLabel = isAuthenticated ? copy.hero.openPortalCta : copy.hero.primaryCta;
  const finalPrimaryLabel = isAuthenticated ? copy.cta.openPortalCta : copy.cta.primaryCta;

  const activeScenario = copy.preview.scenarios[scenarioId];

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-[10px] focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-accent"
      >
        {t('app.skip_to_content')}
      </a>

      {/* Top Navigation */}
      <header className="apple-glass sticky top-0 z-40 border-b border-border">
        <div className="relative mx-auto flex h-16 w-full max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to="/"
              className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-[10px] transition-opacity duration-150 hover:opacity-85"
            >
              <BrandMark size="md" />
              <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-text">
                {t('app.name')}
              </span>
            </Link>

            <span className="hidden items-center gap-1.5 rounded-full border border-success/30 bg-success-tint px-2.5 py-1 font-code text-[11px] font-medium text-success xl:inline-flex">
              <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
              <span>{copy.nav.livePill}</span>
            </span>
          </div>

          <nav aria-label={t('nav.primary_label')} className="hidden items-center gap-1 lg:flex">
            <a
              href="#agents"
              className="inline-flex min-h-11 items-center rounded-[10px] px-3.5 text-[13.5px] font-medium text-text-muted transition-colors hover:bg-surface-raised hover:text-text"
            >
              {copy.nav.agents}
            </a>
            <a
              href="#architecture"
              className="inline-flex min-h-11 items-center rounded-[10px] px-3.5 text-[13.5px] font-medium text-text-muted transition-colors hover:bg-surface-raised hover:text-text"
            >
              {copy.nav.architecture}
            </a>
            <a
              href="#governance"
              className="inline-flex min-h-11 items-center rounded-[10px] px-3.5 text-[13.5px] font-medium text-text-muted transition-colors hover:bg-surface-raised hover:text-text"
            >
              {copy.nav.governance}
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden sm:block">
              <ShellPreferences />
            </div>

            <Link
              to={portalPath}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[10px] border border-accent-hover/40 bg-accent px-4 text-[13.5px] font-semibold text-on-accent transition-colors duration-150 hover:bg-accent-hover"
            >
              <span>{navCtaLabel}</span>
              <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
            </Link>

            <button
              type="button"
              aria-expanded={mobileNavOpen}
              aria-controls="landing-mobile-nav"
              aria-label={t(mobileNavOpen ? 'app.menu_close' : 'app.menu_open')}
              onClick={() => setMobileNavOpen((prev) => !prev)}
              className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-border bg-surface-raised text-text lg:hidden"
            >
              {mobileNavOpen ? (
                <X className="size-4" aria-hidden="true" />
              ) : (
                <Menu className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>

          {/* Mobile Drawer Menu */}
          <div
            id="landing-mobile-nav"
            className={cn(
              mobileNavOpen ? 'flex' : 'hidden',
              'absolute inset-x-4 top-[calc(100%+8px)] z-50 flex-col gap-3 rounded-2xl border border-border-strong bg-surface-raised p-4 shadow-lift lg:hidden',
            )}
          >
            <nav aria-label={t('nav.primary_label')} className="flex flex-col gap-1">
              <a
                href="#agents"
                onClick={() => setMobileNavOpen(false)}
                className="inline-flex min-h-11 items-center rounded-[10px] px-3 text-sm font-medium text-text hover:bg-board-high"
              >
                {copy.nav.agents}
              </a>
              <a
                href="#architecture"
                onClick={() => setMobileNavOpen(false)}
                className="inline-flex min-h-11 items-center rounded-[10px] px-3 text-sm font-medium text-text hover:bg-board-high"
              >
                {copy.nav.architecture}
              </a>
              <a
                href="#governance"
                onClick={() => setMobileNavOpen(false)}
                className="inline-flex min-h-11 items-center rounded-[10px] px-3 text-sm font-medium text-text hover:bg-board-high"
              >
                {copy.nav.governance}
              </a>
            </nav>
            <div className="border-t border-border pt-3 sm:hidden">
              <ShellPreferences compact />
            </div>
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {/* SECTION 1: EDITORIAL HERO + SLA TARGET STRIP */}
        <section className="atelier-grid relative border-b border-border bg-surface">
          <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10 lg:gap-7 lg:px-8 lg:py-10">
            {/* Eyebrow row */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-raised px-3.5 py-1.5">
                <span className="size-2 rounded-full bg-success" aria-hidden="true" />
                <span className="font-code text-[11px] font-semibold tracking-[0.06em] text-success uppercase">
                  {copy.hero.eyebrow}
                </span>
              </div>
              <div className="hidden items-center gap-2 rounded-full border border-border bg-surface-raised px-3.5 py-1.5 font-code text-[11px] text-text-muted sm:inline-flex">
                <Lock className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                <span>{copy.hero.protocolNote}</span>
              </div>
            </div>

            {/* Hero Copy + CTAs */}
            <div className="max-w-4xl">
              <h1 className="font-display text-[34px] leading-[1.06] font-bold tracking-[-0.035em] text-text sm:text-[44px] lg:text-[50px]">
                {copy.hero.titlePrefix}
                <span className="text-accent-text">{copy.hero.titleAccent}</span>
              </h1>
              <p className="mt-3.5 max-w-2xl text-[15.5px] leading-relaxed text-text-muted sm:text-[16.5px]">
                {copy.hero.subtitle}
              </p>

              <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                <Link
                  to={portalPath}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] border border-accent-hover/40 bg-accent px-5 text-[14px] font-semibold text-on-accent transition-colors duration-150 hover:bg-accent-hover"
                >
                  <span>{heroPrimaryLabel}</span>
                  <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
                </Link>
                <a
                  href="#agents"
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] border border-border-strong bg-surface-raised px-5 text-[14px] font-semibold text-text transition-colors duration-150 hover:bg-board-high"
                >
                  <Layers className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
                  <span>{copy.hero.secondaryCta}</span>
                </a>
              </div>
            </div>

            {/* Honest SLA Target Strip */}
            <div aria-label={copy.hero.targetsLabel} className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {copy.hero.targets.map((target) => (
                <div
                  key={target.code}
                  className="flex flex-col gap-1 rounded-xl border border-border bg-surface-raised p-3"
                >
                  <span className="font-code text-[10px] font-medium tracking-[0.06em] text-text-subtle uppercase">
                    {target.code}
                  </span>
                  <span className="font-code text-[20px] leading-tight font-semibold text-text">
                    {target.value}
                  </span>
                  <span className="text-[12.5px] font-semibold text-text">{target.label}</span>
                  <span className="text-[11.5px] leading-snug text-text-muted">{target.detail}</span>
                </div>
              ))}
            </div>

            {/* INTERACTIVE VISUAL PREVIEW: DUAL-TRACK RESOLUTION */}
            <div className="rounded-2xl border border-border bg-surface-raised p-4 sm:p-6">
              <div className="flex flex-col justify-between gap-4 border-b border-border pb-4 md:flex-row md:items-center">
                <div className="flex flex-col gap-1">
                  <span className="font-code text-[11px] font-semibold tracking-[0.06em] text-accent-text uppercase">
                    {copy.preview.eyebrow}
                  </span>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-text">
                      {copy.preview.heading}
                    </h2>
                    <span className="inline-flex items-center rounded-full border border-changed/40 bg-changed-tint px-2.5 py-0.5 font-code text-[11px] font-semibold text-changed-text">
                      {copy.preview.rulePill}
                    </span>
                  </div>
                </div>

                {/* Scenario switcher */}
                <div
                  role="tablist"
                  aria-label={copy.preview.heading}
                  className="inline-flex w-full items-center gap-1 rounded-[10px] border border-border bg-surface-sunken p-1 md:w-auto"
                >
                  {SCENARIO_ORDER.map((id) => {
                    const scenario = copy.preview.scenarios[id];
                    const active = scenarioId === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setScenarioId(id)}
                        className={cn(
                          'min-h-11 flex-1 cursor-pointer rounded-lg px-3.5 text-xs font-semibold transition-colors md:flex-initial',
                          active
                            ? 'border border-border-strong bg-surface-raised text-text'
                            : 'border border-transparent text-text-muted hover:text-text',
                        )}
                      >
                        {scenario.tabLabel}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Left Column: Guest Intake + Unverified AI Vision Observation */}
                <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface-sunken p-4 lg:col-span-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-code text-[11px] font-semibold text-text-muted">
                      {activeScenario.unitLabel}
                    </span>
                    <span className="rounded-md border border-border bg-surface-raised px-2 py-0.5 font-code text-[10.5px] text-text-subtle">
                      {activeScenario.categoryLabel}
                    </span>
                  </div>

                  <div className="rounded-xl border border-border bg-surface-raised p-3.5">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-text">
                        {copy.preview.guestHeading}
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-sunken px-2 py-0.5 font-code text-[10.5px] text-text-muted">
                        <User className="size-3 shrink-0" aria-hidden="true" />
                        {copy.preview.guestStatementBadge}
                      </span>
                    </div>
                    <p className="text-[13.5px] leading-relaxed text-text">
                      {activeScenario.guestQuote}
                    </p>
                  </div>

                  <div className="rounded-xl border border-border bg-surface-raised p-3.5">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-text">
                        <Camera className="size-3.5 text-agent-triage-text" aria-hidden="true" />
                        {copy.preview.visionHeading}
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-agent-triage/35 bg-agent-triage/12 px-2 py-0.5 font-code text-[10.5px] font-medium text-agent-triage-text">
                        <span className="size-1.5 rounded-full bg-agent-triage" aria-hidden="true" />
                        {copy.preview.aiObservationBadge}
                      </span>
                    </div>
                    <p className="text-[12.5px] font-medium text-text">{activeScenario.visionTitle}</p>
                    <p className="mt-1 text-[12px] leading-relaxed text-text-muted">
                      {activeScenario.visionSummary}
                    </p>
                  </div>

                  <div className="mt-auto flex items-center gap-2 rounded-lg border border-success/30 bg-success-tint px-3 py-2 font-code text-[11px] font-medium text-success">
                    <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{copy.preview.verifiedFactLabel}</span>
                  </div>
                </div>

                {/* Right Column: Dual Independent Resolution Tracks + Human Authority */}
                <div className="flex flex-col gap-3 lg:col-span-7">
                  {/* Track A: Operational Repair */}
                  <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-surface-sunken p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex size-6 items-center justify-center rounded-full border border-agent-operations/35 bg-agent-operations/15 font-code text-[10px] font-semibold text-agent-operations-text">
                          OPS
                        </span>
                        <span className="text-[13.5px] font-semibold text-text">
                          {copy.preview.trackABadge}
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/35 bg-accent/12 px-2.5 py-0.5 font-code text-[11px] font-medium text-accent-text">
                        <Wrench className="size-3 shrink-0" aria-hidden="true" />
                        {activeScenario.trackAStatus}
                      </span>
                    </div>
                    <p className="text-[13px] font-medium text-text">{activeScenario.trackATitle}</p>
                    <p className="text-[12.5px] leading-relaxed text-text-muted">
                      {activeScenario.trackADetail}
                    </p>
                    <div className="border-t border-border pt-2 font-code text-[11px] text-text-subtle">
                      {activeScenario.trackAMeta}
                    </div>
                  </div>

                  {/* Track B: Commercial Compensation */}
                  <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-surface-sunken p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex size-6 items-center justify-center rounded-full border border-agent-compensation/35 bg-agent-compensation/15 font-code text-[10px] font-semibold text-agent-compensation-text">
                          CMP
                        </span>
                        <span className="text-[13.5px] font-semibold text-text">
                          {copy.preview.trackBBadge}
                        </span>
                      </div>
                      <span className="inline-flex items-center rounded-full border border-changed/40 bg-changed-tint px-2.5 py-0.5 font-code text-[11px] font-medium text-changed-text">
                        {activeScenario.trackBStatus}
                      </span>
                    </div>
                    <p className="text-[13px] font-medium text-text">{activeScenario.trackBTitle}</p>
                    <p className="text-[12.5px] leading-relaxed text-text-muted">
                      {activeScenario.trackBDetail}
                    </p>
                    <div className="border-t border-border pt-2 font-code text-[11px] text-text-subtle">
                      {activeScenario.trackBMeta}
                    </div>
                  </div>

                  {/* Sovereign Human Control Strip */}
                  <div className="flex flex-col gap-2.5 rounded-xl border border-border-strong bg-surface p-3.5 sm:flex-row sm:items-center">
                    <span className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full bg-human px-3 py-1 font-code text-[10.5px] font-semibold tracking-[0.04em] text-on-human sm:self-center">
                      <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
                      {copy.preview.humanBadge}
                    </span>
                    <p className="text-[12.5px] leading-relaxed text-text-muted">
                      {activeScenario.humanNote}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 2: THE 7-AGENT FLEET GRID */}
        <section id="agents" className="scroll-mt-20 border-b border-border bg-surface-sunken">
          <div className="mx-auto flex w-full max-w-7xl flex-col gap-10 px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
              <div className="max-w-2xl">
                <span className="font-code text-[11px] font-semibold tracking-[0.06em] text-accent-text uppercase">
                  {copy.fleet.eyebrow}
                </span>
                <h2 className="font-display mt-2 text-[30px] leading-[1.12] font-bold tracking-[-0.03em] text-text sm:text-[38px]">
                  {copy.fleet.heading}
                </h2>
                <p className="mt-3 text-[15px] leading-relaxed text-text-muted">
                  {copy.fleet.subtitle}
                </p>
              </div>
              <div className="inline-flex shrink-0 items-center gap-2 self-start rounded-full border border-border bg-surface-raised px-3.5 py-1.5 font-code text-[11px] font-semibold text-text md:self-auto">
                <span className="size-2 rounded-full bg-success" aria-hidden="true" />
                <span>
                  {AGENT_REGISTRY.length} · {copy.fleet.rosterBadge}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {AGENT_REGISTRY.map((agent) => {
                const agentCopy = copy.fleet.agents[agent.id];
                const styles = AGENT_STYLE_MAP[agent.id];
                const executionLabel =
                  agent.execution === 'foreground'
                    ? copy.fleet.foregroundLabel
                    : copy.fleet.backgroundLabel;

                return (
                  <article
                    key={agent.id}
                    data-landing-agent={agent.id}
                    className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-surface-raised p-5 transition-colors duration-150 hover:border-border-strong"
                  >
                    <div className="flex flex-col gap-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-3">
                          <span
                            className={cn(
                              'inline-flex size-9 shrink-0 items-center justify-center rounded-full border font-code text-[11px] font-semibold',
                              styles.badge,
                            )}
                          >
                            {agent.code}
                          </span>
                          <div className="min-w-0">
                            <h3 className="truncate text-[15px] font-semibold text-text">
                              {t(agent.nameKey as TranslationKey)}
                            </h3>
                            <p className="font-code text-[10.5px] text-text-subtle">
                              {executionLabel}
                            </p>
                          </div>
                        </div>
                        <span
                          className={cn('mt-1.5 size-2 shrink-0 rounded-full', styles.dot)}
                          aria-hidden="true"
                        />
                      </div>

                      <p className="text-[13px] leading-relaxed text-text-muted">
                        {agentCopy.summary}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-3">
                      {agent.speaksToGuest && (
                        <span className="rounded-md border border-accent/35 bg-accent/12 px-2 py-0.5 font-code text-[10.5px] font-semibold text-accent-text">
                          {copy.fleet.speaksToGuestLabel}
                        </span>
                      )}
                      {agentCopy.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-md border border-border bg-surface-sunken px-2 py-0.5 font-code text-[10.5px] text-text-muted"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </article>
                );
              })}

              {/* 8th Grid Card: Deterministic Playbook Engine */}
              <article className="flex flex-col justify-between gap-4 rounded-xl border border-border-strong bg-surface p-5">
                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-2">
                    <GitBranch className="size-4 text-accent-text" aria-hidden="true" />
                    <span className="font-code text-[10.5px] font-semibold tracking-[0.06em] text-accent-text uppercase">
                      {copy.fleet.engineEyebrow}
                    </span>
                  </div>
                  <h3 className="text-[15px] font-semibold text-text">{copy.fleet.engineTitle}</h3>
                  <p className="text-[13px] leading-relaxed text-text-muted">
                    {copy.fleet.engineBody}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5 border-t border-border pt-3">
                  {copy.fleet.engineTags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md border border-border bg-surface-raised px-2 py-0.5 font-code text-[10.5px] text-text-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* SECTION 3: DUAL-SURFACE ARCHITECTURE */}
        <section id="architecture" className="scroll-mt-20 border-b border-border bg-surface">
          <div className="mx-auto flex w-full max-w-7xl flex-col gap-10 px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
            <div className="max-w-3xl">
              <span className="font-code text-[11px] font-semibold tracking-[0.06em] text-accent-text uppercase">
                {copy.architecture.eyebrow}
              </span>
              <h2 className="font-display mt-2 text-[30px] leading-[1.12] font-bold tracking-[-0.03em] text-text sm:text-[38px]">
                {copy.architecture.heading}
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-text-muted">
                {copy.architecture.subtitle}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {/* Surface I: Guest Portal */}
              <div className="flex flex-col justify-between gap-6 rounded-2xl border border-border bg-surface-raised p-6 sm:p-7">
                <div className="flex flex-col gap-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2 rounded-full border border-accent/35 bg-accent/12 px-3 py-1 font-code text-[11px] font-semibold text-accent-text">
                      <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" />
                      {copy.architecture.guestSurface.badge}
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-code text-[11px] text-text-subtle">
                      <Mic className="size-3.5" aria-hidden="true" />
                      <Camera className="size-3.5" aria-hidden="true" />
                    </span>
                  </div>

                  <h3 className="text-[20px] font-semibold tracking-[-0.01em] text-text">
                    {copy.architecture.guestSurface.title}
                  </h3>
                  <p className="text-[14px] leading-relaxed text-text-muted">
                    {copy.architecture.guestSurface.subtitle}
                  </p>

                  <ul className="flex flex-col gap-2 text-[13.5px] text-text-muted">
                    {copy.architecture.guestSurface.bullets.map((bullet) => (
                      <li key={bullet} className="flex items-start gap-2.5">
                        <span
                          className="mt-2 size-1.5 shrink-0 rounded-full bg-accent"
                          aria-hidden="true"
                        />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Guest Concierge preview panel */}
                <div className="rounded-xl border border-border bg-surface-sunken p-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="font-code text-[11px] font-semibold text-accent-text">
                      {copy.architecture.guestSurface.sampleSender}
                    </span>
                    <span className="size-2 rounded-full bg-agent-concierge" aria-hidden="true" />
                  </div>
                  <p className="rounded-lg border border-border bg-surface-raised p-3 text-[13px] leading-relaxed text-text">
                    {copy.architecture.guestSurface.sampleMessage}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {copy.architecture.guestSurface.sampleChips.map((chip) => (
                      <span
                        key={chip}
                        className="rounded-full border border-border bg-surface-raised px-2.5 py-0.5 font-code text-[11px] text-text-muted"
                      >
                        {chip}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* Surface II: Auditor Operations Console */}
              <div className="flex flex-col justify-between gap-6 rounded-2xl border border-border bg-surface-raised p-6 sm:p-7">
                <div className="flex flex-col gap-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2 rounded-full border border-success/30 bg-success-tint px-3 py-1 font-code text-[11px] font-semibold text-success">
                      <Terminal className="size-3.5 shrink-0" aria-hidden="true" />
                      {copy.architecture.auditorSurface.badge}
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-code text-[11px] text-text-subtle">
                      <Eye className="size-3.5" aria-hidden="true" />
                      <Shield className="size-3.5" aria-hidden="true" />
                    </span>
                  </div>

                  <h3 className="text-[20px] font-semibold tracking-[-0.01em] text-text">
                    {copy.architecture.auditorSurface.title}
                  </h3>
                  <p className="text-[14px] leading-relaxed text-text-muted">
                    {copy.architecture.auditorSurface.subtitle}
                  </p>

                  <ul className="flex flex-col gap-2 text-[13.5px] text-text-muted">
                    {copy.architecture.auditorSurface.bullets.map((bullet) => (
                      <li key={bullet} className="flex items-start gap-2.5">
                        <span
                          className="mt-2 size-1.5 shrink-0 rounded-full bg-success"
                          aria-hidden="true"
                        />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Versioned Server Event Ledger preview */}
                <div className="rounded-xl border border-border bg-surface-sunken p-4 font-code text-[11.5px]">
                  <div className="flex items-center justify-between gap-2 border-b border-border pb-2 text-[10.5px] text-text-subtle">
                    <span>{copy.architecture.auditorSurface.ledgerHeading}</span>
                    <span className="text-success">{copy.architecture.auditorSurface.ledgerState}</span>
                  </div>
                  <div className="mt-2.5 flex flex-col gap-2">
                    {copy.architecture.auditorSurface.ledgerRows.map((row) => (
                      <div
                        key={row.version}
                        className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface-raised px-2.5 py-1.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 text-text-subtle">{row.version}</span>
                          <span className="shrink-0 font-semibold text-accent-text">
                            [{row.agent}]
                          </span>
                          <span className="truncate text-text">{row.action}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 4: HUMAN SOVEREIGNTY & PROVENANCE GUARANTEE */}
        <section id="governance" className="scroll-mt-20 border-b border-border bg-surface-sunken">
          <div className="mx-auto flex w-full max-w-7xl flex-col gap-10 px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
            <div className="max-w-3xl">
              <span className="font-code text-[11px] font-semibold tracking-[0.06em] text-accent-text uppercase">
                {copy.governance.eyebrow}
              </span>
              <h2 className="font-display mt-2 text-[30px] leading-[1.12] font-bold tracking-[-0.03em] text-text sm:text-[38px]">
                {copy.governance.heading}
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-text-muted">
                {copy.governance.subtitle}
              </p>
            </div>

            {/* 3 Distinct Provenance Levels */}
            <div
              aria-label={copy.governance.provenanceHeading}
              className="grid grid-cols-1 gap-4 md:grid-cols-3"
            >
              {copy.governance.levels.map((level) => {
                const isVerified = level.id === 'verified';
                const isAi = level.id === 'ai';
                return (
                  <article
                    key={level.id}
                    data-provenance-level={level.id}
                    className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-surface-raised p-5"
                  >
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-code text-[10.5px] font-semibold tracking-[0.06em] text-text-subtle uppercase">
                          {level.tier}
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 font-code text-[10.5px] font-medium',
                            isVerified && 'border-success/35 bg-success-tint text-success',
                            isAi &&
                              'border-agent-triage/35 bg-agent-triage/12 text-agent-triage-text',
                            !isVerified &&
                              !isAi &&
                              'border-border bg-surface-sunken text-text-muted',
                          )}
                        >
                          {isVerified ? (
                            <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
                          ) : isAi ? (
                            <span
                              className="size-1.5 shrink-0 rounded-full bg-agent-triage"
                              aria-hidden="true"
                            />
                          ) : (
                            <User className="size-3 shrink-0" aria-hidden="true" />
                          )}
                          <span>{level.badge}</span>
                        </span>
                      </div>

                      <h3 className="text-[17px] font-semibold text-text">{level.title}</h3>
                      <p className="text-[13.5px] leading-relaxed text-text-muted">
                        {level.description}
                      </p>
                    </div>

                    <p className="border-t border-border pt-3 text-[12px] leading-relaxed font-medium text-text">
                      {level.rule}
                    </p>
                  </article>
                );
              })}
            </div>

            {/* Human Sovereignty Banner */}
            <div className="rounded-2xl border border-border-strong bg-surface-raised p-6 sm:p-8">
              <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
                <div className="max-w-2xl">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-human px-3 py-1 font-code text-[11px] font-semibold tracking-[0.04em] text-on-human">
                    <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
                    {copy.governance.sovereigntyBadge}
                  </span>
                  <h3 className="mt-4 text-[20px] font-semibold tracking-[-0.01em] text-text">
                    {copy.governance.sovereigntyTitle}
                  </h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-text-muted">
                    {copy.governance.sovereigntyBody}
                  </p>
                </div>

                <ul className="flex flex-col gap-2.5 lg:max-w-md">
                  {copy.governance.guarantees.map((item) => (
                    <li
                      key={item}
                      className="flex items-start gap-2.5 rounded-xl border border-border bg-surface-sunken px-3.5 py-2.5 text-[13px] leading-snug text-text"
                    >
                      <CheckCircle2
                        className="mt-0.5 size-4 shrink-0 text-success"
                        aria-hidden="true"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 5: FINAL CTA */}
        <section className="bg-surface px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
          <div className="mx-auto flex w-full max-w-4xl flex-col items-center rounded-2xl border border-border bg-surface-raised p-8 text-center sm:p-12">
            <BrandMark size="lg" />
            <h2 className="font-display mt-5 max-w-2xl text-[30px] leading-[1.1] font-bold tracking-[-0.03em] text-text sm:text-[40px]">
              {copy.cta.title}
            </h2>
            <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-text-muted">
              {copy.cta.subtitle}
            </p>

            <div className="mt-7 flex w-full flex-col justify-center gap-3 sm:w-auto sm:flex-row">
              <Link
                to={portalPath}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-[10px] border border-accent-hover/40 bg-accent px-7 text-[14px] font-semibold text-on-accent transition-colors duration-150 hover:bg-accent-hover"
              >
                <span>{finalPrimaryLabel}</span>
                <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
              </Link>
              <a
                href="#agents"
                className="inline-flex min-h-12 items-center justify-center rounded-[10px] border border-border-strong bg-surface-sunken px-6 text-[14px] font-semibold text-text transition-colors duration-150 hover:bg-board-high"
              >
                {copy.cta.secondaryCta}
              </a>
            </div>

            <div className="mt-7 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-border pt-5 font-code text-[11px] text-text-subtle">
              {copy.cta.footnotes.map((note) => (
                <span key={note} className="inline-flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                  <span>{note}</span>
                </span>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-border bg-surface-sunken">
        <div className="mx-auto flex w-full max-w-7xl flex-col items-start justify-between gap-4 px-4 py-8 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5">
            <BrandMark size="sm" />
            <span className="text-sm font-semibold text-text">{copy.footer.rights}</span>
          </div>
          <p className="text-xs leading-relaxed text-text-muted">{copy.footer.tagline}</p>
        </div>
      </footer>
    </div>
  );
}
