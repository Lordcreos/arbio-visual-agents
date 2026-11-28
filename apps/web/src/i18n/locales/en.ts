import { auditEn } from './en/audit';
import { guestEn } from './en/guest';
import { guestCatalogEn } from './en/guest-catalog';
import { guestStatusEn } from './en/guest-status';

export const en = {
  ...auditEn,
  ...guestEn,
  ...guestCatalogEn,
  ...guestStatusEn,
  // App & shell
  'app.name': 'Arbio Visual Agents',
  'app.skip_to_content': 'Skip to main content',
  'app.loading': 'Loading…',
  'app.menu': 'Menu',
  'app.menu_open': 'Open menu',
  'app.menu_close': 'Close menu',
  'app.sign_out': 'Sign out',
  'app.language_label': 'Language',
  'app.theme_label': 'Theme',
  'app.theme_light': 'Light',
  'app.theme_dark': 'Dark',
  'app.theme_system': 'System',
  'app.not_found_title': 'Page not found',
  'app.not_found_description': 'The page you requested does not exist.',
  'app.back_home': 'Back to home',
  'app.signed_in_as': 'Signed in as {{name}} ({{role}})',

  // Locales
  'locales.en': 'English',
  'locales.es': 'Español',
  'locales.de': 'Deutsch',

  // Roles
  'roles.guest': 'Guest',
  'roles.auditor': 'Auditor',
  'roles.admin': 'Admin',

  // Navigation
  'nav.primary_label': 'Primary navigation',
  'nav.guest_home': 'Guest portal',
  'nav.audit_board': 'Auditor console',
  'nav.workspace_label': 'Workspace',
  'nav.concierge_badge': 'Guest Concierge',

  // Login (email OTP only)
  'login.title': 'Sign in',
  'login.subtitle': 'Enter your email to receive a 6-digit sign-in code.',
  'login.hero_title': 'Autonomous guest care for modern European residences.',
  'login.hero_subtitle': 'Seven specialized AI agents resolving guest stays with full human oversight.',
  'login.hero_badge': 'Live multi-agent orchestration',
  'login.hero_sla': '≤20s Triage · ≤60s First reply · 100% Auditable',
  'login.email_label': 'Email',
  'login.email_placeholder': 'you@example.com',
  'login.send_code': 'Send code',
  'login.send_code_in': 'Send code in {{seconds}}s',
  'login.sending_code': 'Sending code…',
  'login.cooldown_active': 'A code was already requested for this email. Wait {{seconds}}s before requesting another.',
  'login.already_have_code': 'I already have the code',
  'login.code_label': '6-digit code',
  'login.code_placeholder': '000000',
  'login.code_hint': 'Enter or paste the 6-digit code sent to your email.',
  'login.code_sent_notice': 'If an account exists for {{email}}, we sent a 6-digit code.',
  'login.code_resent_notice': 'If an account exists for {{email}}, we sent a new 6-digit code.',
  'login.verify_code': 'Verify and sign in',
  'login.verifying_code': 'Verifying…',
  'login.resend': 'Resend code',
  'login.resend_in': 'Resend code in {{seconds}}s',
  'login.change_email': 'Change email',

  // Agents (keys referenced by @arbio/contracts AGENTS)
  'agents.triage.name': 'Triage',
  'agents.triage.role': 'Fast classification, signal linking, and escalation routing',
  'agents.concierge.name': 'Concierge',
  'agents.concierge.role': 'Guest coordinator and primary spokesperson',
  'agents.operations.name': 'Operations',
  'agents.operations.role': 'Maintenance, cleaning, and on-site coordination',
  'agents.stays.name': 'Stays',
  'agents.stays.role': 'Check-in windows, extensions, and unit change proposals',
  'agents.compensation.name': 'Compensation',
  'agents.compensation.role': 'Policy-checked credits, coupons, and refund proposals',
  'agents.verifier.name': 'Verifier',
  'agents.verifier.role': 'Evidence, policy, and closure checklist verification',
  'agents.sentinel.name': 'Sentinel',
  'agents.sentinel.role': 'Background monitoring for anomalies, timers, and KB conflicts',

  // Agent statuses (AGENT_STATUSES)
  'agents.status.idle': 'Idle',
  'agents.status.working': 'Working',
  'agents.status.waiting': 'Waiting',
  'agents.status.awaiting_review': 'Awaiting review',
  'agents.status.human_control': 'Human control',
  'agents.status.blocked': 'Blocked',
  'agents.status.error': 'Error',
  'agents.status.done': 'Done',

  // Guest public case statuses (PUBLIC_CASE_STATUSES)
  'guest.status.received': 'Received',
  'guest.status.triaging': 'Reviewing your request',
  'guest.status.being_handled': 'Being handled',
  'guest.status.awaiting_staff_review': 'Awaiting staff review',
  'guest.status.escalated_to_team': 'Escalated to our team',
  'guest.status.human_agent': 'A team member is assisting you',
  'guest.status.waiting_on_you': 'Waiting for your reply',
  'guest.status.service_requested': 'Service requested',
  'guest.status.service_confirmed': 'Service confirmed',
  'guest.status.verifying': 'Verifying resolution',
  'guest.status.resolved': 'Resolved',
  'guest.status.reopened': 'Reopened',

  // Guest triage labels
  'guest.triage.pending': 'Determining the fastest way to help',
  'guest.triage.assistant': 'Handled by our virtual assistant team',
  'guest.triage.assistant_with_staff_review': 'Handled by our assistant team with staff review',
  'guest.triage.staff_team': 'Handled directly by our staff team',

  // Placeholder pages (WP-P1)
  'guest.home.title': 'Guest portal',
  'guest.home.placeholder': 'Guided issue intake will be mounted here in WP-P2.',
  'guest.case.title': 'Case {{id}}',
  'guest.case.placeholder': 'Guest case status, chat, and benefits will be mounted here in WP-P3.',
  'guest.case.back_to_portal': 'Back to guest portal',
  'audit.board.title': 'Auditor console',
  'audit.board.placeholder': 'Four-agent live cards, Kanban board, and review inbox will be mounted here in WP-P4.',
  'audit.board.agents_heading': 'Agents',
  'audit.case.title': 'Audit case {{id}}',
  'audit.case.placeholder': 'Case timeline, approval decisions, and human takeover controls will be mounted here in WP-P5.',
  'audit.case.back_to_board': 'Back to auditor console',

  // Live feed status
  'feed.status.idle': 'Live feed idle',
  'feed.status.connecting': 'Connecting to live updates…',
  'feed.status.live': 'Live updates connected',
  'feed.status.reconnecting': 'Reconnecting to live updates…',
  'feed.status.error': 'Live updates unavailable',
  'feed.reconnect': 'Reconnect',

  // Errors (API_ERROR_CODES + client errors)
  'errors.unauthorized': 'Your session is missing or expired. Please sign in again.',
  'errors.forbidden': 'You do not have permission to access this resource.',
  'errors.not_found': 'The requested resource could not be found.',
  'errors.conflict': 'This item was updated elsewhere. Reload and try again.',
  'errors.invalid': 'The request could not be processed. Check the details and try again.',
  'errors.rate_limited': 'Too many requests. Please wait a moment and try again.',
  'errors.otp_invalid': 'That code is invalid or has expired. Check the 6 digits or request a new code.',
  'errors.otp_locked': 'Too many wrong codes for this email. Please wait before trying again.',
  'errors.otp_locked_retry': 'Too many wrong codes for this email. Try again in {{seconds}}s.',
  'errors.config_missing': 'Required server configuration is missing.',
  'errors.upstream_failed': 'A required service is temporarily unavailable. Please try again.',
  'errors.internal': 'Something went wrong on our side. Please try again.',
  'errors.network': 'Could not reach the server. Check your connection and try again.',
  'errors.invalid_response': 'Received an unexpected response from the server.',
  'errors.invalid_email': 'Enter a valid email address.',
  'errors.otp_incomplete': 'Enter the 6-digit code.',
  'errors.otp_invalid_or_expired': 'That code is invalid or has expired. Request a new code and try again.',
  'errors.otp_rate_limited': 'Too many code requests. Please wait before trying again.',
  'errors.otp_rate_limited_retry': 'Too many code requests. Please wait {{seconds}}s before trying again.',
  'errors.otp_send_failed': 'Could not send the sign-in code. Please try again.',
  'errors.auth_failed': 'Authentication failed. Please try again.',
  'errors.unknown': 'An unexpected error occurred.',
  'errors.env_missing_title': 'Application configuration is missing',
  'errors.env_missing_description': 'This app requires valid environment variables and cannot run without them.',
  'errors.env_missing_vars': 'Missing or invalid variables: {{vars}}',
  'errors.env_missing_hint': 'Copy .env.example to .env at the repository root and set the required VITE_* values.',
} as const;

export type TranslationKey = keyof typeof en;
export type TranslationDictionary = Record<TranslationKey, string>;
