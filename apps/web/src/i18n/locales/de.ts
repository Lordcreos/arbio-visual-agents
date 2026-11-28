import type { TranslationDictionary } from './en';
import { auditDe } from './de/audit';
import { guestDe } from './de/guest';
import { guestCatalogDe } from './de/guest-catalog';

export const de: TranslationDictionary = {
  ...auditDe,
  ...guestDe,
  ...guestCatalogDe,
  // App & shell
  'app.name': 'Arbio Visual Agents',
  'app.skip_to_content': 'Zum Hauptinhalt springen',
  'app.loading': 'Wird geladen…',
  'app.sign_out': 'Abmelden',
  'app.language_label': 'Sprache',
  'app.theme_label': 'Design',
  'app.theme_light': 'Hell',
  'app.theme_dark': 'Dunkel',
  'app.theme_system': 'System',
  'app.not_found_title': 'Seite nicht gefunden',
  'app.not_found_description': 'Die angeforderte Seite existiert nicht.',
  'app.back_home': 'Zurück zur Startseite',
  'app.signed_in_as': 'Angemeldet als {{name}} ({{role}})',

  // Locales
  'locales.en': 'English',
  'locales.es': 'Español',
  'locales.de': 'Deutsch',

  // Roles
  'roles.guest': 'Gast',
  'roles.auditor': 'Prüfer',
  'roles.admin': 'Administrator',

  // Navigation
  'nav.primary_label': 'Hauptnavigation',
  'nav.guest_home': 'Gästeportal',
  'nav.audit_board': 'Prüfkonsole',

  // Login (email OTP only)
  'login.title': 'Anmelden',
  'login.subtitle': 'Gib deine E-Mail-Adresse ein, um einen 6-stelligen Anmeldecode zu erhalten.',
  'login.email_label': 'E-Mail',
  'login.email_placeholder': 'du@beispiel.de',
  'login.send_code': 'Code senden',
  'login.sending_code': 'Code wird gesendet…',
  'login.code_label': '6-stelliger Code',
  'login.code_placeholder': '000000',
  'login.code_hint': 'Gib den 6-stelligen Code aus deiner E-Mail ein oder füge ihn ein.',
  'login.code_sent_notice': 'Falls ein Konto für {{email}} existiert, haben wir einen 6-stelligen Code gesendet.',
  'login.code_resent_notice': 'Falls ein Konto für {{email}} existiert, haben wir einen neuen 6-stelligen Code gesendet.',
  'login.verify_code': 'Code prüfen und anmelden',
  'login.verifying_code': 'Wird geprüft…',
  'login.resend': 'Code erneut senden',
  'login.resend_in': 'Code erneut senden in {{seconds}} s',
  'login.change_email': 'E-Mail ändern',

  // Agents
  'agents.triage.name': 'Triage',
  'agents.triage.role': 'Schnelle Einstufung, Signalverknüpfung und Eskalationsrouting',
  'agents.concierge.name': 'Concierge',
  'agents.concierge.role': 'Gästekoordination und Hauptansprechpartner',
  'agents.operations.name': 'Betrieb',
  'agents.operations.role': 'Wartung, Reinigung und Koordination vor Ort',
  'agents.stays.name': 'Aufenthalte',
  'agents.stays.role': 'Zugangszeiten, Verlängerungen und Wohnungswechsel-Vorschläge',
  'agents.compensation.name': 'Kulanz',
  'agents.compensation.role': 'Richtliniengeprüfte Gutscheine, Rabatte und Erstattungsvorschläge',
  'agents.verifier.name': 'Prüfagent',
  'agents.verifier.role': 'Prüfung von Nachweisen, Richtlinien und Abschlusskriterien',
  'agents.sentinel.name': 'Wächter',
  'agents.sentinel.role': 'Hintergrundüberwachung für Anomalien, Timer und Wissenskonflikte',

  // Agent statuses
  'agents.status.idle': 'Bereit',
  'agents.status.working': 'Aktiv',
  'agents.status.waiting': 'Wartend',
  'agents.status.awaiting_review': 'Prüfung ausstehend',
  'agents.status.human_control': 'Menschliche Kontrolle',
  'agents.status.blocked': 'Blockiert',
  'agents.status.error': 'Fehler',
  'agents.status.done': 'Erledigt',

  // Guest public case statuses
  'guest.status.received': 'Eingegangen',
  'guest.status.triaging': 'Anfrage wird geprüft',
  'guest.status.being_handled': 'In Bearbeitung',
  'guest.status.awaiting_staff_review': 'Wartet auf Teamprüfung',
  'guest.status.escalated_to_team': 'An unser Team weitergeleitet',
  'guest.status.human_agent': 'Ein Teammitglied hilft dir weiter',
  'guest.status.waiting_on_you': 'Wartet auf deine Antwort',
  'guest.status.service_requested': 'Service angefragt',
  'guest.status.service_confirmed': 'Service bestätigt',
  'guest.status.verifying': 'Lösung wird geprüft',
  'guest.status.resolved': 'Gelöst',
  'guest.status.reopened': 'Wieder geöffnet',

  // Guest triage labels
  'guest.triage.pending': 'Schnellster Lösungsweg wird ermittelt',
  'guest.triage.assistant': 'Bearbeitet durch unser virtuelles Assistententeam',
  'guest.triage.assistant_with_staff_review': 'Bearbeitet durch unser Assistententeam mit Teamprüfung',
  'guest.triage.staff_team': 'Direkt bearbeitet durch unser Team',

  // Placeholder pages
  'guest.home.title': 'Gästeportal',
  'guest.home.placeholder': 'Die geführte Problemmeldung wird hier in WP-P2 eingebunden.',
  'guest.case.title': 'Fall {{id}}',
  'guest.case.placeholder': 'Fallstatus, Chat und Kulanzleistungen für Gäste werden hier in WP-P3 eingebunden.',
  'guest.case.back_to_portal': 'Zurück zum Gästeportal',
  'audit.board.title': 'Prüfkonsole',
  'audit.board.placeholder': 'Die vier Agentenkarten, das Kanban-Board und die Entscheidungsliste werden hier in WP-P4 eingebunden.',
  'audit.board.agents_heading': 'Agenten',
  'audit.case.title': 'Prüffall {{id}}',
  'audit.case.placeholder': 'Zeitachse, Freigabeentscheidungen und Übernahmesteuerung werden hier in WP-P5 eingebunden.',
  'audit.case.back_to_board': 'Zurück zur Prüfkonsole',

  // Live feed status
  'feed.status.idle': 'Live-Updates inaktiv',
  'feed.status.connecting': 'Verbindung zu Live-Updates wird hergestellt…',
  'feed.status.live': 'Live-Updates verbunden',
  'feed.status.reconnecting': 'Verbindung zu Live-Updates wird wiederhergestellt…',
  'feed.status.error': 'Live-Updates nicht verfügbar',
  'feed.reconnect': 'Erneut verbinden',

  // Errors
  'errors.unauthorized': 'Deine Sitzung fehlt oder ist abgelaufen. Bitte melde dich erneut an.',
  'errors.forbidden': 'Du hast keine Berechtigung für diese Ressource.',
  'errors.not_found': 'Die angeforderte Ressource wurde nicht gefunden.',
  'errors.conflict': 'Dieser Eintrag wurde anderweitig geändert. Bitte neu laden und erneut versuchen.',
  'errors.invalid': 'Die Anfrage konnte nicht verarbeitet werden. Bitte Eingaben prüfen.',
  'errors.rate_limited': 'Zu viele Anfragen. Bitte warte kurz und versuche es erneut.',
  'errors.otp_invalid': 'Dieser Code ist ungültig oder abgelaufen. Prüfe die 6 Ziffern oder fordere einen neuen Code an.',
  'errors.otp_locked': 'Zu viele falsche Codes für diese E-Mail-Adresse. Bitte warte kurz und versuche es erneut.',
  'errors.otp_locked_retry': 'Zu viele falsche Codes für diese E-Mail-Adresse. Versuche es in {{seconds}} s erneut.',
  'errors.config_missing': 'Erforderliche Serverkonfiguration fehlt.',
  'errors.upstream_failed': 'Ein erforderlicher Dienst ist vorübergehend nicht erreichbar. Bitte erneut versuchen.',
  'errors.internal': 'Auf unserer Seite ist ein Fehler aufgetreten. Bitte erneut versuchen.',
  'errors.network': 'Server nicht erreichbar. Bitte Verbindung prüfen und erneut versuchen.',
  'errors.invalid_response': 'Unerwartete Antwort vom Server erhalten.',
  'errors.invalid_email': 'Gib eine gültige E-Mail-Adresse ein.',
  'errors.otp_incomplete': 'Gib den 6-stelligen Code ein.',
  'errors.otp_invalid_or_expired': 'Dieser Code ist ungültig oder abgelaufen. Fordere einen neuen Code an und versuche es erneut.',
  'errors.otp_rate_limited': 'Zu viele Code-Anfragen. Bitte warte kurz und versuche es erneut.',
  'errors.otp_send_failed': 'Der Anmeldecode konnte nicht gesendet werden. Bitte versuche es erneut.',
  'errors.auth_failed': 'Anmeldung fehlgeschlagen. Bitte erneut versuchen.',
  'errors.unknown': 'Ein unerwarteter Fehler ist aufgetreten.',
  'errors.env_missing_title': 'Anwendungskonfiguration fehlt',
  'errors.env_missing_description': 'Diese Anwendung benötigt gültige Umgebungsvariablen und startet ohne sie nicht.',
  'errors.env_missing_vars': 'Fehlende oder ungültige Variablen: {{vars}}',
  'errors.env_missing_hint': 'Kopiere .env.example nach .env im Projektstamm und setze die erforderlichen VITE_*-Werte.',
};
