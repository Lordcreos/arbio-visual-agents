import type { TranslationDictionary } from './en';
import { auditEs } from './es/audit';
import { guestEs } from './es/guest';
import { guestCatalogEs } from './es/guest-catalog';

export const es: TranslationDictionary = {
  ...auditEs,
  ...guestEs,
  ...guestCatalogEs,
  // App & shell
  'app.name': 'Arbio Visual Agents',
  'app.skip_to_content': 'Saltar al contenido principal',
  'app.loading': 'Cargando…',
  'app.sign_out': 'Cerrar sesión',
  'app.language_label': 'Idioma',
  'app.theme_label': 'Tema',
  'app.theme_light': 'Claro',
  'app.theme_dark': 'Oscuro',
  'app.theme_system': 'Sistema',
  'app.not_found_title': 'Página no encontrada',
  'app.not_found_description': 'La página solicitada no existe.',
  'app.back_home': 'Volver al inicio',
  'app.signed_in_as': 'Sesión iniciada como {{name}} ({{role}})',

  // Locales
  'locales.en': 'English',
  'locales.es': 'Español',
  'locales.de': 'Deutsch',

  // Roles
  'roles.guest': 'Huésped',
  'roles.auditor': 'Auditor',
  'roles.admin': 'Administrador',

  // Navigation
  'nav.primary_label': 'Navegación principal',
  'nav.guest_home': 'Portal del huésped',
  'nav.audit_board': 'Consola de auditoría',

  // Login (email OTP only)
  'login.title': 'Iniciar sesión',
  'login.subtitle': 'Introduce tu correo para recibir un código de acceso de 6 dígitos.',
  'login.email_label': 'Correo electrónico',
  'login.email_placeholder': 'tu@ejemplo.com',
  'login.send_code': 'Enviar código',
  'login.sending_code': 'Enviando código…',
  'login.code_label': 'Código de 6 dígitos',
  'login.code_placeholder': '000000',
  'login.code_hint': 'Introduce o pega el código de 6 dígitos enviado a tu correo.',
  'login.code_sent_notice': 'Si existe una cuenta para {{email}}, hemos enviado un código de 6 dígitos.',
  'login.code_resent_notice': 'Si existe una cuenta para {{email}}, hemos enviado un nuevo código de 6 dígitos.',
  'login.verify_code': 'Verificar e iniciar sesión',
  'login.verifying_code': 'Verificando…',
  'login.resend': 'Reenviar código',
  'login.resend_in': 'Reenviar código en {{seconds}} s',
  'login.change_email': 'Cambiar de correo',

  // Agents
  'agents.triage.name': 'Triaje',
  'agents.triage.role': 'Clasificación rápida, enlace de señales y enrutamiento de escalado',
  'agents.concierge.name': 'Concierge',
  'agents.concierge.role': 'Coordinador del huésped y portavoz principal',
  'agents.operations.name': 'Operaciones',
  'agents.operations.role': 'Mantenimiento, limpieza y coordinación operativa',
  'agents.stays.name': 'Estancias',
  'agents.stays.role': 'Horarios de acceso, extensiones y propuestas de cambio de apartamento',
  'agents.compensation.name': 'Compensación',
  'agents.compensation.role': 'Cupones, descuentos y propuestas de devolución según política',
  'agents.verifier.name': 'Verificador',
  'agents.verifier.role': 'Verificación de evidencias, política y condiciones de cierre',
  'agents.sentinel.name': 'Centinela',
  'agents.sentinel.role': 'Vigilancia en segundo plano de anomalías, temporizadores y conflictos de conocimiento',

  // Agent statuses
  'agents.status.idle': 'Inactivo',
  'agents.status.working': 'Trabajando',
  'agents.status.waiting': 'En espera',
  'agents.status.awaiting_review': 'Pendiente de revisión',
  'agents.status.human_control': 'Control humano',
  'agents.status.blocked': 'Bloqueado',
  'agents.status.error': 'Error',
  'agents.status.done': 'Completado',

  // Guest public case statuses
  'guest.status.received': 'Recibido',
  'guest.status.triaging': 'Evaluando tu solicitud',
  'guest.status.being_handled': 'En curso',
  'guest.status.awaiting_staff_review': 'En revisión por nuestro equipo',
  'guest.status.escalated_to_team': 'Escalado a nuestro equipo',
  'guest.status.human_agent': 'Te atiende una persona del equipo',
  'guest.status.waiting_on_you': 'Esperando tu respuesta',
  'guest.status.service_requested': 'Servicio solicitado',
  'guest.status.service_confirmed': 'Servicio confirmado',
  'guest.status.verifying': 'Verificando la resolución',
  'guest.status.resolved': 'Resuelto',
  'guest.status.reopened': 'Reabierto',

  // Guest triage labels
  'guest.triage.pending': 'Determinando la forma más rápida de ayudarte',
  'guest.triage.assistant': 'Atendido por nuestro equipo de asistentes virtuales',
  'guest.triage.assistant_with_staff_review': 'Atendido por asistentes virtuales con revisión del equipo',
  'guest.triage.staff_team': 'Atendido directamente por nuestro equipo humano',

  // Placeholder pages
  'guest.home.title': 'Portal del huésped',
  'guest.home.placeholder': 'La entrada guiada de incidencias se integrará aquí en WP-P2.',
  'guest.case.title': 'Caso {{id}}',
  'guest.case.placeholder': 'El estado del caso, chat y beneficios del huésped se integrarán aquí en WP-P3.',
  'guest.case.back_to_portal': 'Volver al portal del huésped',
  'audit.board.title': 'Consola de auditoría',
  'audit.board.placeholder': 'Las tarjetas de los 4 agentes, el tablero Kanban y la bandeja de decisiones se integrarán aquí en WP-P4.',
  'audit.board.agents_heading': 'Agentes',
  'audit.case.title': 'Auditoría del caso {{id}}',
  'audit.case.placeholder': 'La cronología, decisiones de aprobación y control humano se integrarán aquí en WP-P5.',
  'audit.case.back_to_board': 'Volver a la consola de auditoría',

  // Live feed status
  'feed.status.idle': 'Actualizaciones en espera',
  'feed.status.connecting': 'Conectando a actualizaciones en vivo…',
  'feed.status.live': 'Actualizaciones en vivo conectadas',
  'feed.status.reconnecting': 'Reconectando a actualizaciones en vivo…',
  'feed.status.error': 'Actualizaciones en vivo no disponibles',
  'feed.reconnect': 'Reconectar',

  // Errors
  'errors.unauthorized': 'Tu sesión falta o ha expirado. Inicia sesión de nuevo.',
  'errors.forbidden': 'No tienes permiso para acceder a este recurso.',
  'errors.not_found': 'No se pudo encontrar el recurso solicitado.',
  'errors.conflict': 'Este elemento se actualizó en otro lugar. Recarga e inténtalo de nuevo.',
  'errors.invalid': 'No se pudo procesar la solicitud. Revisa los datos e inténtalo de nuevo.',
  'errors.rate_limited': 'Demasiadas solicitudes. Espera un momento e inténtalo de nuevo.',
  'errors.otp_invalid': 'Ese código no es válido o ha caducado. Revisa los 6 dígitos o solicita uno nuevo.',
  'errors.otp_locked': 'Demasiados códigos incorrectos para este correo. Espera antes de volver a intentarlo.',
  'errors.otp_locked_retry': 'Demasiados códigos incorrectos para este correo. Inténtalo de nuevo en {{seconds}} s.',
  'errors.config_missing': 'Falta configuración obligatoria del servidor.',
  'errors.upstream_failed': 'Un servicio necesario no está disponible temporalmente. Inténtalo de nuevo.',
  'errors.internal': 'Ocurrió un error interno. Inténtalo de nuevo.',
  'errors.network': 'No se pudo conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.',
  'errors.invalid_response': 'Se recibió una respuesta inesperada del servidor.',
  'errors.invalid_email': 'Introduce un correo electrónico válido.',
  'errors.otp_incomplete': 'Introduce el código de 6 dígitos.',
  'errors.otp_invalid_or_expired': 'Ese código no es válido o ha caducado. Solicita uno nuevo e inténtalo de nuevo.',
  'errors.otp_rate_limited': 'Demasiadas solicitudes de código. Espera antes de intentarlo de nuevo.',
  'errors.otp_send_failed': 'No se pudo enviar el código de acceso. Inténtalo de nuevo.',
  'errors.auth_failed': 'Error de autenticación. Inténtalo de nuevo.',
  'errors.unknown': 'Ocurrió un error inesperado.',
  'errors.env_missing_title': 'Falta la configuración de la aplicación',
  'errors.env_missing_description': 'Esta aplicación requiere variables de entorno válidas y no puede ejecutarse sin ellas.',
  'errors.env_missing_vars': 'Variables faltantes o inválidas: {{vars}}',
  'errors.env_missing_hint': 'Copia .env.example a .env en la raíz del repositorio y configura los valores VITE_* necesarios.',
};
