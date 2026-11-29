import type { IntakeCategory, UiLocale } from '@arbio/contracts';

export type HelpGuideId =
  | 'wifi'
  | 'access_checkin'
  | 'hot_water_heating'
  | 'cleaning_supplies'
  | 'checkout_extensions'
  | 'safety_emergencies';

export type HelpGuideIconKind = 'wifi' | 'key' | 'flame' | 'sparkles' | 'calendar' | 'shield';

export interface LocalizedGuideCopy {
  readonly title: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly safetyNote?: string;
  readonly whenToOpenCase: string;
  readonly quickChatPrompt: string;
}

export interface HelpGuide {
  readonly id: HelpGuideId;
  readonly category: IntakeCategory;
  readonly urgent: boolean;
  readonly iconKind: HelpGuideIconKind;
  readonly keywords: readonly string[];
  readonly copy: Readonly<Record<UiLocale, LocalizedGuideCopy>>;
}

export interface HelpCenterCopy {
  // Active stay hero
  readonly getHelpCta: string;
  readonly activeStayBadge: string;
  readonly upcomingStayBadge: string;
  readonly completedStayBadge: string;
  readonly openCasesBadgeSingular: string;
  readonly openCasesBadgePlural: string;

  // Open cases cards
  readonly openCasesSubtitle: string;
  readonly humanActiveBadge: string;
  readonly viewCaseCta: string;

  // Help Center hub
  readonly hubEyebrow: string;
  readonly hubTitle: string;
  readonly hubSubtitle: string;
  readonly searchLabel: string;
  readonly searchPlaceholder: string;
  readonly searchShortcutHint: string;
  readonly clearSearchLabel: string;
  readonly guidesHeading: string;
  readonly guidesCountLabel: string;
  readonly stepsHeading: string;
  readonly safetyHeading: string;
  readonly whenToContactHeading: string;
  readonly stillNeedHelpPrompt: string;
  readonly openSupportCaseCta: string;
  readonly stillNeedHelpCta: string;
  readonly askInQuickChatCta: string;
  readonly showGuideLabel: string;
  readonly hideGuideLabel: string;
  readonly noResultsTitle: string;
  readonly noResultsBody: string;
  readonly askConciergeDirectlyCta: string;
  readonly topicsHeading: string;
  readonly topicsSubtitle: string;
  readonly openGuidedAssistantCta: string;

  // Floating launcher & Help Assistant Sheet
  readonly launcherText: string;
  readonly launcherCompactText: string;
  readonly launcherAriaLabel: string;
  readonly sheetTitle: string;
  readonly sheetDescription: string;
  readonly closeSheetAriaLabel: string;
  readonly tabGuidedLabel: string;
  readonly tabRecommendedBadge: string;
  readonly tabQuickChatLabel: string;
  readonly tabQuickChatCaption: string;

  // Quick Chat (Direct Concierge)
  readonly quickChatEyebrow: string;
  readonly quickChatHeading: string;
  readonly quickChatSubtitle: string;
  readonly quickChatAiNotice: string;
  readonly quickChatFieldLabel: string;
  readonly quickChatPlaceholder: string;
  readonly quickChatUrgentLabel: string;
  readonly quickChatUrgentHint: string;
  readonly quickChatUrgentEmergencyNote: string;
  readonly quickChatSubmitCta: string;
  readonly quickChatSubmittingCta: string;
  readonly quickChatEmptyError: string;
  readonly quickChatGenericError: string;
  readonly quickChatShortcutHint: string;
  readonly quickChatStartersLabel: string;
  readonly quickChatStarters: readonly string[];
}

export const HELP_CENTER_COPY: Readonly<Record<UiLocale, HelpCenterCopy>> = {
  en: {
    getHelpCta: 'Get help',
    activeStayBadge: 'Active stay',
    upcomingStayBadge: 'Upcoming stay',
    completedStayBadge: 'Completed stay',
    openCasesBadgeSingular: '1 open case',
    openCasesBadgePlural: '{{count}} open cases',

    openCasesSubtitle: 'Follow live progress, repair updates, or reply directly in your case.',
    humanActiveBadge: 'Team member active',
    viewCaseCta: 'Open case',

    hubEyebrow: 'Stay Help Center',
    hubTitle: 'Quick answers for your stay',
    hubSubtitle: 'Check practical apartment guides first, or open our Concierge assistant whenever you need us.',
    searchLabel: 'Search help guides and support topics',
    searchPlaceholder: 'Search Wi-Fi, check-in, hot water, checkout, noise…',
    searchShortcutHint: '⌘K',
    clearSearchLabel: 'Clear search',
    guidesHeading: 'Essential stay guides',
    guidesCountLabel: '{{count}} guides',
    stepsHeading: 'Quick checklist',
    safetyHeading: 'Safety notice',
    whenToContactHeading: 'When to open a support case',
    stillNeedHelpPrompt: 'Still need help?',
    openSupportCaseCta: 'Open a support case',
    stillNeedHelpCta: 'Still need help? Open a support case',
    askInQuickChatCta: 'Ask in Quick Chat',
    showGuideLabel: 'Read guide',
    hideGuideLabel: 'Hide guide',
    noResultsTitle: 'No guides match "{{query}}"',
    noResultsBody: 'No problem — message our Concierge directly and we will help right away.',
    askConciergeDirectlyCta: 'Ask our Concierge directly',
    topicsHeading: 'Browse all support topics',
    topicsSubtitle: 'Pick a category to jump straight into our guided assistant.',
    openGuidedAssistantCta: 'Open guided assistant',

    launcherText: 'Help & Concierge',
    launcherCompactText: 'Help',
    launcherAriaLabel: 'Open Help & Concierge assistant',
    sheetTitle: 'Help & Concierge',
    sheetDescription: 'Support for {{unit}} · {{dates}}',
    closeSheetAriaLabel: 'Close help assistant',
    tabGuidedLabel: 'Guided Assistant',
    tabRecommendedBadge: 'Recommended',
    tabQuickChatLabel: 'Quick Chat',
    tabQuickChatCaption: 'Direct Concierge',

    quickChatEyebrow: 'Direct Concierge Desk',
    quickChatHeading: 'Message our Concierge directly',
    quickChatSubtitle: 'Write your question or issue in your own words. We link it to your stay and open a live case right away.',
    quickChatAiNotice: 'Our AI Concierge responds first and coordinates repairs or escalates to our team whenever needed.',
    quickChatFieldLabel: 'How can we help?',
    quickChatPlaceholder: 'Describe what you need — e.g. Wi-Fi keeps dropping, check-in question, or requesting late checkout…',
    quickChatUrgentLabel: 'Mark as urgent or unsafe',
    quickChatUrgentHint: 'Locked out, water leak, no heat with a child, or safety concern.',
    quickChatUrgentEmergencyNote: 'In an immediate emergency (fire, gas smell, medical danger), leave the area and call 112 first.',
    quickChatSubmitCta: 'Start chat',
    quickChatSubmittingCta: 'Starting chat…',
    quickChatEmptyError: 'Please describe how we can help before starting the chat.',
    quickChatGenericError: "We couldn't start your chat right now. Your message is still here — please try again.",
    quickChatShortcutHint: 'Tip: press ⌘/Ctrl + Enter to send.',
    quickChatStartersLabel: 'Common questions',
    quickChatStarters: [
      'My Wi-Fi is not connecting',
      'I have a question about check-in or access',
      'Can I request a late checkout?',
      'Something in the apartment needs attention',
    ],
  },
  es: {
    getHelpCta: 'Pedir ayuda',
    activeStayBadge: 'Estancia activa',
    upcomingStayBadge: 'Próxima estancia',
    completedStayBadge: 'Estancia finalizada',
    openCasesBadgeSingular: '1 caso abierto',
    openCasesBadgePlural: '{{count}} casos abiertos',

    openCasesSubtitle: 'Consulta el avance en vivo, reparaciones o continúa tu conversación.',
    humanActiveBadge: 'Agente en vivo',
    viewCaseCta: 'Abrir caso',

    hubEyebrow: 'Centro de ayuda',
    hubTitle: 'Respuestas rápidas para tu estancia',
    hubSubtitle: 'Revisa primero estas guías prácticas del apartamento o abre nuestro asistente Concierge cuando quieras.',
    searchLabel: 'Buscar guías de ayuda y temas de soporte',
    searchPlaceholder: 'Buscar Wi-Fi, check-in, agua caliente, check-out, ruido…',
    searchShortcutHint: '⌘K',
    clearSearchLabel: 'Borrar búsqueda',
    guidesHeading: 'Guías esenciales de tu estancia',
    guidesCountLabel: '{{count}} guías',
    stepsHeading: 'Comprobación rápida',
    safetyHeading: 'Aviso de seguridad',
    whenToContactHeading: 'Cuándo abrir un caso de soporte',
    stillNeedHelpPrompt: '¿Sigues necesitando ayuda?',
    openSupportCaseCta: 'Abrir un caso',
    stillNeedHelpCta: '¿Sigues necesitando ayuda? Abrir un caso',
    askInQuickChatCta: 'Preguntar en Chat rápido',
    showGuideLabel: 'Ver guía',
    hideGuideLabel: 'Ocultar guía',
    noResultsTitle: 'No hay guías que coincidan con "{{query}}"',
    noResultsBody: 'No pasa nada: escribe directamente a nuestro Concierge y te ayudaremos enseguida.',
    askConciergeDirectlyCta: 'Preguntar al Concierge',
    topicsHeading: 'Explorar todos los temas de soporte',
    topicsSubtitle: 'Elige una categoría para abrir el asistente guiado directamente.',
    openGuidedAssistantCta: 'Abrir asistente guiado',

    launcherText: 'Ayuda y Concierge',
    launcherCompactText: 'Ayuda',
    launcherAriaLabel: 'Abrir asistente de Ayuda y Concierge',
    sheetTitle: 'Ayuda y Concierge',
    sheetDescription: 'Soporte para {{unit}} · {{dates}}',
    closeSheetAriaLabel: 'Cerrar asistente de ayuda',
    tabGuidedLabel: 'Asistente guiado',
    tabRecommendedBadge: 'Recomendado',
    tabQuickChatLabel: 'Chat rápido',
    tabQuickChatCaption: 'Concierge directo',

    quickChatEyebrow: 'Concierge directo',
    quickChatHeading: 'Escribe directamente a nuestro Concierge',
    quickChatSubtitle: 'Cuéntanos tu consulta o incidencia con tus propias palabras. Lo vinculamos a tu estancia y abrimos el caso al instante.',
    quickChatAiNotice: 'Nuestro Concierge de IA responde primero y coordina reparaciones o escala al equipo humano cuando hace falta.',
    quickChatFieldLabel: '¿En qué podemos ayudarte?',
    quickChatPlaceholder: 'Describe lo que necesitas: p. ej., el Wi-Fi se corta, duda de acceso o solicitud de salida tardía…',
    quickChatUrgentLabel: 'Marcar como urgente o inseguro',
    quickChatUrgentHint: 'No puedes entrar, fuga de agua, sin calefacción con un menor o riesgo de seguridad.',
    quickChatUrgentEmergencyNote: 'En una emergencia inmediata (incendio, olor a gas, urgencia médica), sal de la zona y llama al 112 primero.',
    quickChatSubmitCta: 'Iniciar chat',
    quickChatSubmittingCta: 'Iniciando chat…',
    quickChatEmptyError: 'Por favor, cuéntanos en qué podemos ayudarte antes de iniciar el chat.',
    quickChatGenericError: 'No pudimos iniciar el chat en este momento. Tu mensaje se mantiene intacto: inténtalo de nuevo.',
    quickChatShortcutHint: 'Consejo: pulsa ⌘/Ctrl + Enter para enviar.',
    quickChatStartersLabel: 'Consultas frecuentes',
    quickChatStarters: [
      'El Wi-Fi no se conecta',
      'Tengo una duda sobre el check-in o acceso',
      '¿Puedo solicitar una salida tardía?',
      'Algo en el apartamento necesita revisión',
    ],
  },
  de: {
    getHelpCta: 'Hilfe erhalten',
    activeStayBadge: 'Aktiver Aufenthalt',
    upcomingStayBadge: 'Bevorstehender Aufenthalt',
    completedStayBadge: 'Abgeschlossener Aufenthalt',
    openCasesBadgeSingular: '1 offener Fall',
    openCasesBadgePlural: '{{count}} offene Fälle',

    openCasesSubtitle: 'Verfolgen Sie Live-Fortschritte, Reparaturen oder antworten Sie direkt im Fall.',
    humanActiveBadge: 'Mitarbeiter aktiv',
    viewCaseCta: 'Fall öffnen',

    hubEyebrow: 'Hilfe-Center',
    hubTitle: 'Schnelle Antworten für Ihren Aufenthalt',
    hubSubtitle: 'Prüfen Sie zuerst unsere praktischen Hinweise oder öffnen Sie jederzeit unseren Concierge-Assistenten.',
    searchLabel: 'Hilfe-Anleitungen und Themen durchsuchen',
    searchPlaceholder: 'Suchen: WLAN, Check-in, Warmwasser, Check-out, Lärm…',
    searchShortcutHint: '⌘K',
    clearSearchLabel: 'Suche leeren',
    guidesHeading: 'Wichtige Aufenthalts-Guides',
    guidesCountLabel: '{{count}} Guides',
    stepsHeading: 'Schnell-Checkliste',
    safetyHeading: 'Sicherheitshinweis',
    whenToContactHeading: 'Wann Sie einen Support-Fall öffnen sollten',
    stillNeedHelpPrompt: 'Noch Hilfe nötig?',
    openSupportCaseCta: 'Support-Fall öffnen',
    stillNeedHelpCta: 'Noch Hilfe nötig? Support-Fall öffnen',
    askInQuickChatCta: 'Im Schnell-Chat fragen',
    showGuideLabel: 'Guide lesen',
    hideGuideLabel: 'Guide ausblenden',
    noResultsTitle: 'Keine Guides für „{{query}}“ gefunden',
    noResultsBody: 'Kein Problem — schreiben Sie direkt an unseren Concierge, wir helfen sofort weiter.',
    askConciergeDirectlyCta: 'Direkt den Concierge fragen',
    topicsHeading: 'Alle Hilfethemen durchsuchen',
    topicsSubtitle: 'Wählen Sie eine Kategorie, um direkt im geführten Assistenten zu starten.',
    openGuidedAssistantCta: 'Geführten Assistenten öffnen',

    launcherText: 'Hilfe & Concierge',
    launcherCompactText: 'Hilfe',
    launcherAriaLabel: 'Hilfe- und Concierge-Assistenten öffnen',
    sheetTitle: 'Hilfe & Concierge',
    sheetDescription: 'Support für {{unit}} · {{dates}}',
    closeSheetAriaLabel: 'Hilfe-Assistenten schließen',
    tabGuidedLabel: 'Geführter Assistent',
    tabRecommendedBadge: 'Empfohlen',
    tabQuickChatLabel: 'Schnell-Chat',
    tabQuickChatCaption: 'Direkter Concierge',

    quickChatEyebrow: 'Direkter Concierge-Desk',
    quickChatHeading: 'Schreiben Sie direkt an unseren Concierge',
    quickChatSubtitle: 'Beschreiben Sie Ihr Anliegen in eigenen Worten. Wir ordnen es direkt Ihrem Aufenthalt zu und öffnen sofort einen Fall.',
    quickChatAiNotice: 'Unser KI-Concierge antwortet zuerst und koordiniert Reparaturen oder übergibt bei Bedarf an unser Team.',
    quickChatFieldLabel: 'Wie können wir helfen?',
    quickChatPlaceholder: 'Beschreiben Sie Ihr Anliegen — z. B. WLAN fällt aus, Frage zum Check-in oder Wunsch nach Late Check-out…',
    quickChatUrgentLabel: 'Als dringend oder unsicher markieren',
    quickChatUrgentHint: 'Ausgesperrt, Wasserleck, keine Heizung mit Kleinkind oder Sicherheitsproblem.',
    quickChatUrgentEmergencyNote: 'Bei akuter Gefahr (Feuer, Gasgeruch, medizinischer Notfall) verlassen Sie sofort den Bereich und wählen Sie 112.',
    quickChatSubmitCta: 'Chat starten',
    quickChatSubmittingCta: 'Chat wird gestartet…',
    quickChatEmptyError: 'Bitte beschreiben Sie kurz Ihr Anliegen, bevor Sie den Chat starten.',
    quickChatGenericError: 'Der Chat konnte gerade nicht gestartet werden. Ihre Nachricht bleibt erhalten — bitte versuchen Sie es erneut.',
    quickChatShortcutHint: 'Tipp: ⌘/Strg + Enter zum Senden.',
    quickChatStartersLabel: 'Häufige Fragen',
    quickChatStarters: [
      'Das WLAN verbindet sich nicht',
      'Ich habe eine Frage zum Check-in oder Zugang',
      'Kann ich einen Late Check-out anfragen?',
      'Etwas im Apartment funktioniert nicht richtig',
    ],
  },
};

/**
 * Six honest, generic stay help guides (EN/ES/DE).
 * Never invents apartment-specific Wi-Fi passwords, SSIDs, or door codes.
 */
export const HELP_GUIDES: readonly HelpGuide[] = [
  {
    id: 'wifi',
    category: 'wifi',
    urgent: false,
    iconKind: 'wifi',
    keywords: ['wifi', 'wi-fi', 'wlan', 'internet', 'router', 'password', 'contraseña', 'passwort', 'network', 'red', 'netzwerk', 'slow', 'lento'],
    copy: {
      en: {
        title: 'Wi-Fi & Internet',
        summary: 'Where to find your network details, router light checks, and fast reconnection steps.',
        steps: [
          'Check your booking confirmation email or arrival message for the exact Wi-Fi network name and password for your apartment.',
          'Look at the router in the apartment and verify that its power and internet lights are steady green or white.',
          'If the internet light is off or blinking red, unplug the router for 30 seconds, plug it back in, and wait up to 2 minutes.',
          'Test the connection on a second device (phone or laptop) so we know if the issue affects the whole apartment.',
        ],
        whenToOpenCase: 'Open a support case if the internet light stays off or red after restarting, or if the network does not appear on any device.',
        quickChatPrompt: 'I need help with the Wi-Fi in my apartment — ',
      },
      es: {
        title: 'Wi-Fi e Internet',
        summary: 'Dónde encontrar tus credenciales, luces del router y pasos rápidos para reconectar.',
        steps: [
          'Consulta el correo de confirmación de tu reserva o las instrucciones de llegada para ver el nombre exacto de la red y la contraseña del apartamento.',
          'Comprueba el router en el apartamento y verifica que las luces de corriente e internet estén encendidas de forma estable.',
          'Si la luz de internet está apagada o en rojo, desenchufa el router 30 segundos, vuelve a conectarlo y espera hasta 2 minutos.',
          'Prueba en un segundo dispositivo para confirmar si el problema afecta a todo el apartamento.',
        ],
        whenToOpenCase: 'Abre un caso si la luz de internet sigue apagada o roja tras reiniciar, o si la red no aparece en ningún dispositivo.',
        quickChatPrompt: 'Necesito ayuda con el Wi-Fi del apartamento: ',
      },
      de: {
        title: 'WLAN & Internet',
        summary: 'Wo Sie die Zugangsdaten finden, Router-Leuchten prüfen und schnell neu verbinden.',
        steps: [
          'Prüfen Sie Ihre Buchungsbestätigung oder Anreise-Nachricht für den genauen WLAN-Namen und das Passwort Ihres Apartments.',
          'Kontrollieren Sie am Router im Apartment, ob die Strom- und Internet-LEDs dauerhaft leuchten.',
          'Wenn die Internet-LED aus ist oder rot blinkt, trennen Sie den Router für 30 Sekunden vom Strom und warten Sie nach dem Einstecken bis zu 2 Minuten.',
          'Testen Sie ein zweites Gerät, um festzustellen, ob das gesamte Apartment betroffen ist.',
        ],
        whenToOpenCase: 'Öffnen Sie einen Support-Fall, wenn die Internet-LED nach dem Neustart aus/rot bleibt oder das Netzwerk nirgends sichtbar ist.',
        quickChatPrompt: 'Ich brauche Hilfe beim WLAN im Apartment: ',
      },
    },
  },
  {
    id: 'access_checkin',
    category: 'access_checkin',
    urgent: false,
    iconKind: 'key',
    keywords: ['access', 'check-in', 'checkin', 'door', 'code', 'key', 'lock', 'smart lock', 'keypad', 'puerta', 'código', 'llave', 'entrada', 'tür', 'schloss', 'schlüssel', 'zugang', 'anreise'],
    copy: {
      en: {
        title: 'Access & Check-in',
        summary: 'Smart lock tips, arrival instructions checklist, and what to do if a code fails.',
        steps: [
          'Open your arrival instructions email to confirm the exact street entrance, floor, and whether building and apartment doors use separate access steps.',
          'Touch the smart lock keypad gently to wake it up before entering your personal code, and check whether a confirm symbol (# or ✓) is required.',
          'Wait a moment between attempts — entering a code too quickly or repeating failed tries can trigger a short keypad cooldown.',
          'If you have not received check-in instructions yet, verify that your check-in time has started and check your spam folder.',
        ],
        whenToOpenCase: 'Open a support case right away if you are at the entrance and the keypad shows no lights, rejects your code, or you are missing arrival instructions.',
        quickChatPrompt: 'I need help with access or check-in at my apartment — ',
      },
      es: {
        title: 'Acceso y Check-in',
        summary: 'Consejos para cerraduras inteligentes, guía de entrada y qué hacer si falla el código.',
        steps: [
          'Abre el correo con las instrucciones de llegada para confirmar el portal, el piso y si el edificio y el apartamento usan pasos distintos.',
          'Toca suavemente el teclado de la cerradura inteligente para activarlo antes de introducir tu código personal y verifica si requiere pulsar # o ✓.',
          'Espera unos segundos entre intentos: introducir el código demasiado rápido o repetir fallos puede bloquear temporalmente el teclado.',
          'Si aún no recibiste las instrucciones de check-in, revisa la hora de entrada confirmada y tu carpeta de correo no deseado.',
        ],
        whenToOpenCase: 'Abre un caso de inmediato si estás en la puerta y el teclado no enciende, rechaza tu código o te faltan las instrucciones.',
        quickChatPrompt: 'Necesito ayuda con el acceso o check-in en el apartamento: ',
      },
      de: {
        title: 'Zugang & Check-in',
        summary: 'Tipps zum Smart Lock, Checkliste für den Einlass und Hilfe bei Code-Problemen.',
        steps: [
          'Öffnen Sie Ihre Anreise-E-Mail, um Hauseingang, Etage und eventuelle separate Schritte für Haus- und Wohnungstür zu prüfen.',
          'Berühren Sie das Smart-Lock-Tastenfeld kurz zum Aufwecken, bevor Sie Ihren persönlichen Code eingeben, und achten Sie auf eine Bestätigungstaste (# oder ✓).',
          'Warten Sie zwischen Versuchen kurz ab — zu schnelles Tippen oder mehrfache Fehlversuche können das Tastenfeld kurz sperren.',
          'Falls Sie noch keine Check-in-Hinweise erhalten haben, prüfen Sie Ihre Check-in-Zeit sowie den Spam-Ordner.',
        ],
        whenToOpenCase: 'Öffnen Sie sofort einen Fall, wenn Sie vor der Tür stehen und das Keypad nicht leuchtet, den Code ablehnt oder Hinweise fehlen.',
        quickChatPrompt: 'Ich brauche Hilfe beim Zugang oder Check-in: ',
      },
    },
  },
  {
    id: 'hot_water_heating',
    category: 'apartment_equipment',
    urgent: false,
    iconKind: 'flame',
    keywords: ['hot water', 'heating', 'radiator', 'cold', 'thermostat', 'boiler', 'shower', 'breaker', 'fuse', 'agua caliente', 'calefacción', 'radiador', 'frío', 'ducha', 'warmwasser', 'heizung', 'heizkörper', 'kalt', 'dusche'],
    copy: {
      en: {
        title: 'Hot Water & Heating',
        summary: 'Safe thermostat checks — plus when we dispatch maintenance or building support.',
        steps: [
          'Check whether both hot water and radiators are cold, or if only one tap or single room is affected.',
          'Verify that wall thermostats and radiator dials are turned up above room temperature and not set to eco or night mode.',
          'Allow 2–3 minutes of running water if the apartment was unoccupied before arrival, as building circulation pipes can take a moment to warm.',
          'Note when the issue started and whether lights or power outlets still work — do not touch electrical panels or boiler controls, and share those details with us.',
        ],
        safetyNote: 'Never open, adjust, or tamper with gas lines, boiler valves, heating panels, or electrical panels. If you smell gas, leave the building immediately and call 112.',
        whenToOpenCase: 'Open a support case if hot water or heating stays out, affects the whole apartment, or if a small child or vulnerable guest is staying with you.',
        quickChatPrompt: 'There is an issue with hot water or heating in the apartment — ',
      },
      es: {
        title: 'Agua caliente y Calefacción',
        summary: 'Comprobaciones seguras del termostato y cuándo enviamos mantenimiento o soporte del edificio.',
        steps: [
          'Comprueba si falla tanto el agua caliente como los radiadores, o solo un grifo o una habitación.',
          'Verifica que los termostatos de pared y las válvulas de los radiadores estén por encima de la temperatura ambiente y no en modo eco o noche.',
          'Deja correr el agua 2–3 minutos si el apartamento estuvo vacío antes de tu llegada.',
          'Anota cuándo empezó el problema y si las luces y enchufes funcionan — sin tocar cuadros eléctricos ni la caldera — y compártelo con nosotros.',
        ],
        safetyNote: 'Nunca abras, manipules ni ajustes tuberías de gas, válvulas de caldera ni cuadros eléctricos. Si hueles a gas, sal inmediatamente del edificio y llama al 112.',
        whenToOpenCase: 'Abre un caso si el agua caliente o la calefacción siguen sin funcionar, afecta a todo el piso o viajas con un niño pequeño o persona vulnerable.',
        quickChatPrompt: 'Hay un problema con el agua caliente o la calefacción en el apartamento: ',
      },
      de: {
        title: 'Warmwasser & Heizung',
        summary: 'Sichere Thermostat-Checks sowie wann wir Technik oder Hausverwaltung einschalten.',
        steps: [
          'Prüfen Sie, ob sowohl Warmwasser als auch Heizkörper kalt sind oder nur ein Wasserhahn bzw. ein einzelner Raum.',
          'Stellen Sie sicher, dass Raumthermostate und Heizkörperregler hochgedreht und nicht im Eco- oder Nachtmodus sind.',
          'Lassen Sie das Wasser 2–3 Minuten laufen, falls das Apartment vor Ihrer Anreise leer stand.',
          'Notieren Sie, seit wann das Problem besteht und ob Licht und Steckdosen funktionieren — berühren Sie niemals Sicherungskästen oder Heizkessel — und teilen Sie uns diese Details mit.',
        ],
        safetyNote: 'Öffnen oder verstellen Sie niemals Gasleitungen, Heizkessel-Ventile, Abdeckungen oder Sicherungskästen. Bei Gasgeruch sofort das Gebäude verlassen und 112 rufen.',
        whenToOpenCase: 'Öffnen Sie einen Fall, wenn Warmwasser oder Heizung ausbleiben, das ganze Apartment betroffen ist oder ein Kleinkind bzw. eine schutzbedürftige Person mitreist.',
        quickChatPrompt: 'Es gibt ein Problem mit Warmwasser oder Heizung im Apartment: ',
      },
    },
  },
  {
    id: 'cleaning_supplies',
    category: 'cleaning',
    urgent: false,
    iconKind: 'sparkles',
    keywords: ['cleaning', 'clean', 'towels', 'linen', 'sheets', 'supplies', 'housekeeping', 'trash', 'dirty', 'limpieza', 'toallas', 'sábanas', 'sucio', 'reinigung', 'handtücher', 'bettwäsche', 'sauberkeit'],
    copy: {
      en: {
        title: 'Cleaning & Supplies',
        summary: 'Missing towels or bed linen, cleanliness standards, and how to help us dispatch fastest.',
        steps: [
          'Check hallway cupboards, wardrobe shelves, or under-bed storage where spare towels and bed linen sets are often placed.',
          'Make a quick list of every missing item or room that needs attention so our housekeeping partner can resolve everything in one visit.',
          'If an area was not cleaned to standard, keep a quick photo ready on your phone — sharing concrete details helps our team dispatch faster.',
          'Let us know whether a cleaner may enter the apartment while you are out to speed up scheduling.',
        ],
        whenToOpenCase: 'Open a support case as soon as you notice missed cleaning, missing linens or towels, or need extra essentials like a baby cot.',
        quickChatPrompt: 'I need help with cleaning or apartment supplies — ',
      },
      es: {
        title: 'Limpieza y Suministros',
        summary: 'Toallas o ropa de cama faltantes, estándares de limpieza y cómo agilizar el envío.',
        steps: [
          'Revisa los armarios del pasillo, estantes o cajones bajo la cama, donde suelen guardarse toallas y sábanas de repuesto.',
          'Anota en un mismo mensaje todos los artículos o zonas pendientes para que el equipo de limpieza lo resuelva en una sola visita.',
          'Si alguna zona no quedó bien limpia, ten una foto clara a mano: los detalles concretos agilizan el despacho.',
          'Indícanos si el personal de limpieza puede entrar mientras estás fuera para coordinar la visita más rápido.',
        ],
        whenToOpenCase: 'Abre un caso en cuanto llegues si falta limpieza, toallas o sábanas, o si necesitas artículos extra durante tu estancia.',
        quickChatPrompt: 'Necesito ayuda con limpieza o suministros en el apartamento: ',
      },
      de: {
        title: 'Reinigung & Ausstattung',
        summary: 'Fehlende Handtücher oder Bettwäsche, Sauberkeitsstandards und schnelle Hilfe vor Ort.',
        steps: [
          'Prüfen Sie Flurschränke, Kleiderschränke oder Bettkästen, in denen oft zusätzliche Handtücher und Bettwäsche bereitliegen.',
          'Notieren Sie alle fehlenden Artikel oder Bereiche gesammelt, damit unser Reinigungspartner alles in einem Besuch erledigen kann.',
          'Falls ein Bereich nicht sauber war, machen Sie kurz ein Foto — klare Hinweise beschleunigen die Einsatzplanung.',
          'Teilen Sie uns gern mit, ob das Reinigungsteam das Apartment auch in Ihrer Abwesenheit betreten darf.',
        ],
        whenToOpenCase: 'Öffnen Sie direkt nach Ankunft einen Fall bei unvollständiger Reinigung, fehlenden Handtüchern/Bettwäsche oder Artikelwünschen.',
        quickChatPrompt: 'Ich brauche Hilfe bei Reinigung oder Ausstattung im Apartment: ',
      },
    },
  },
  {
    id: 'checkout_extensions',
    category: 'booking_schedule',
    urgent: false,
    iconKind: 'calendar',
    keywords: ['checkout', 'check-out', 'late', 'early', 'extend', 'extension', 'extra night', 'booking', 'luggage', 'invoice', 'salida', 'ampliar', 'reserva', 'equipaje', 'verlängern', 'buchung', 'gepäck', 'abreise', 'später'],
    copy: {
      en: {
        title: 'Check-out, Extensions & Booking',
        summary: 'How to request early check-in, late check-out, extra nights, or booking adjustments.',
        steps: [
          'Check your confirmed check-in and check-out dates and times in your booking confirmation.',
          'Request early check-in, late check-out, or an extension as early as possible so our Stays team can check cleaning schedules and availability.',
          'Note whether you prefer to stay in the same apartment if requesting extra nights, and whether you need a company invoice.',
          'Wait for written confirmation in your support case before changing travel plans — availability is verified live before approval.',
        ],
        whenToOpenCase: 'Open a support case anytime you want to request early check-in, late check-out, extra nights, guest updates, or an invoice.',
        quickChatPrompt: 'I would like to ask about my check-out time or extending my stay — ',
      },
      es: {
        title: 'Check-out, Ampliaciones y Reserva',
        summary: 'Cómo solicitar entrada anticipada, salida tardía, noches extra o cambios en tu reserva.',
        steps: [
          'Comprueba las fechas y horas confirmadas de entrada y salida en tu confirmación de reserva.',
          'Solicita la entrada anticipada, salida tardía o ampliación lo antes posible para que nuestro equipo de Estancias verifique limpieza y disponibilidad.',
          'Indica si necesitas permanecer en el mismo apartamento al pedir noches extra y si requieres factura de empresa.',
          'Espera siempre confirmación por escrito en tu caso antes de modificar tu viaje: la disponibilidad se comprueba en tiempo real.',
        ],
        whenToOpenCase: 'Abre un caso cuando quieras pedir entrada anticipada, salida tardía, noches adicionales, cambios de huéspedes o factura.',
        quickChatPrompt: 'Quisiera consultar sobre el check-out o ampliar mi estancia: ',
      },
      de: {
        title: 'Check-out, Verlängerung & Buchung',
        summary: 'So fragen Sie Early Check-in, Late Check-out, zusätzliche Nächte oder Änderungen an.',
        steps: [
          'Prüfen Sie Ihre bestätigten Check-in- und Check-out-Zeiten in Ihrer Buchungsbestätigung.',
          'Fragen Sie Early Check-in, Late Check-out oder Verlängerungen so früh wie möglich an, damit unser Stays-Team Reinigung und Verfügbarkeit prüfen kann.',
          'Geben Sie bei zusätzlichen Nächten an, ob Sie im selben Apartment bleiben möchten und ob eine Firmenrechnung benötigt wird.',
          'Bitte warten Sie auf die schriftliche Bestätigung in Ihrem Fall — Änderungen gelten erst nach Prüfung der Verfügbarkeit.',
        ],
        whenToOpenCase: 'Öffnen Sie einen Fall für Early Check-in, Late Check-out, Verlängerungen, Buchungsänderungen oder Rechnungen.',
        quickChatPrompt: 'Ich möchte wegen Check-out oder einer Verlängerung meines Aufenthalts anfragen: ',
      },
    },
  },
  {
    id: 'safety_emergencies',
    category: 'other',
    urgent: true,
    iconKind: 'shield',
    keywords: ['safety', 'emergency', '112', 'gas', 'fire', 'smoke', 'alarm', 'medical', 'danger', 'urgent', 'leak', 'locked out', 'seguridad', 'emergencia', 'fuego', 'humo', 'urgente', 'fuga', 'notfall', 'sicherheit', 'feuer', 'rauch', 'gefahr', 'dringend', 'wasser'],
    copy: {
      en: {
        title: 'Safety & Emergencies',
        summary: 'Immediate 112 emergency guidance for gas, smoke, fire, medical incidents, and urgent escalation.',
        steps: [
          'If anyone is in immediate danger (fire, medical emergency, gas leak, or threat to safety), leave the apartment immediately and call 112 first.',
          'If you smell gas: do not flip light switches, do not use flames or appliances, exit the building, and call 112 from outside.',
          'If a smoke or CO alarm sounds continuously, evacuate to fresh air immediately before investigating.',
          'Once everyone is safe, open a priority support case so our team can coordinate emergency building management and urgent care.',
        ],
        safetyNote: 'Call 112 immediately for fire, medical emergencies, gas leaks, or any immediate danger. Do not wait for chat.',
        whenToOpenCase: 'Right after calling 112 (once safe), or immediately for urgent lockouts, active water leaks, or non-emergency safety alarms.',
        quickChatPrompt: 'URGENT: ',
      },
      es: {
        title: 'Seguridad y Emergencias',
        summary: 'Guía inmediata del 112 ante gas, humo, incendio o urgencia médica, y escalado prioritario.',
        steps: [
          'Si alguien corre peligro inmediato (incendio, emergencia médica, fuga de gas o amenaza), sal del apartamento de inmediato y llama primero al 112.',
          'Si hueles a gas: no enciendas ni apagues luces ni electrodomésticos, sal del edificio y llama al 112 desde el exterior.',
          'Si suena de forma continua una alarma de humo o monóxido de carbono (CO), evacua al aire libre de inmediato.',
          'En cuanto estés a salvo, abre un caso prioritario para que coordinemos de inmediato con el edificio y nuestro equipo de guardia.',
        ],
        safetyNote: 'Llama al 112 de inmediato ante incendio, urgencia médica, olor a gas o cualquier peligro inmediato. No esperes al chat.',
        whenToOpenCase: 'Justo después de llamar al 112 (cuando estés a salvo), o de inmediato por bloqueo en la puerta, fuga activa de agua o alarmas.',
        quickChatPrompt: 'URGENTE: ',
      },
      de: {
        title: 'Sicherheit & Notfälle',
        summary: 'Soforthilfe mit Notruf 112 bei Gas, Rauch, Feuer oder medizinischen Notfällen und Prioritäts-Eskalation.',
        steps: [
          'Bei akuter Gefahr (Feuer, medizinischer Notfall, Gasgeruch oder Bedrohung) verlassen Sie sofort das Apartment und wählen Sie zuerst 112.',
          'Bei Gasgeruch: Keine Lichtschalter oder Elektrogeräte betätigen, Gebäude sofort verlassen und von draußen 112 anrufen.',
          'Bei dauerhaftem Rauch- oder CO-Alarm verlassen Sie umgehend das Apartment an die frische Luft.',
          'Sobald Sie in Sicherheit sind, öffnen Sie einen dringenden Support-Fall, damit unser Team sofort Hausverwaltung und Hilfe koordiniert.',
        ],
        safetyNote: 'Wählen Sie bei Feuer, medizinischen Notfällen, Gasgeruch oder akuter Gefahr sofort 112. Warten Sie nicht auf den Chat.',
        whenToOpenCase: 'Direkt nach dem Notruf 112 (sobald sicher) oder sofort bei Aussperrung, aktivem Wasserleck oder Sicherheitsalarm.',
        quickChatPrompt: 'DRINGEND: ',
      },
    },
  },
];

export function getHelpCenterCopy(locale: UiLocale): HelpCenterCopy {
  return HELP_CENTER_COPY[locale] ?? HELP_CENTER_COPY.en;
}

export function getGuideCopy(guide: HelpGuide, locale: UiLocale): LocalizedGuideCopy {
  return guide.copy[locale] ?? guide.copy.en;
}

export function interpolateCopy(
  template: string,
  params: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, token: string) => {
    if (Object.prototype.hasOwnProperty.call(params, token)) {
      const value = params[token];
      return value !== undefined ? String(value) : match;
    }
    return match;
  });
}

function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function matchesHelpGuide(guide: HelpGuide, rawQuery: string, locale: UiLocale): boolean {
  const query = normalizeSearch(rawQuery);
  if (!query) return true;
  const copy = getGuideCopy(guide, locale);
  const haystack = normalizeSearch(
    [
      copy.title,
      copy.summary,
      copy.whenToOpenCase,
      copy.safetyNote ?? '',
      ...copy.steps,
      ...guide.keywords,
    ].join(' '),
  );
  return query.split(/\s+/).every((token) => haystack.includes(token));
}
