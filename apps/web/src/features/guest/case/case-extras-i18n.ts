import type { UiLocale } from '@arbio/contracts';
import type { I18nContextValue } from '../../../i18n';
import {
  interpolateMediaLabel,
  type PhotoGalleryLabels,
  type PhotoLightboxLabels,
} from '../../media';

const CASE_EXTRAS_EN = {
  // Chat photo upload
  'photo.attach_button': 'Attach photo',
  'photo.attach_button_limit': 'Photo limit reached ({{count}}/{{max}})',
  'photo.file_input_label': 'Attach photos to message',
  'photo.drop_overlay': 'Drop photos here to attach',
  'photo.pending_list_label': 'Pending photos ({{count}}/{{max}})',
  'photo.counter': '{{count}}/{{max}}',
  'photo.remove': 'Remove {{name}}',
  'photo.uploading': 'Uploading photos…',
  'photo.upload_failed': 'Could not upload photos.',
  'photo.upload_partial_text_sent': 'Your message was sent, but the photos could not be uploaded.',
  'photo.retry_upload': 'Retry upload',
  'photo.dismiss': 'Dismiss notice',
  'photo.send_photos': 'Send photos',
  'photo.error_unsupported_type': '{{name}} is not a supported format (JPG, PNG, WebP, or HEIC).',
  'photo.error_too_large': '{{name}} exceeds the {{maxSizeMb}} MB limit.',
  'photo.error_empty_file': '{{name}} is empty and could not be attached.',
  'photo.error_too_many_files': 'You can attach up to {{maxFiles}} photos total.',

  // Quick-reply chips
  'quick_replies.label': 'Quick replies',
  'quick_replies.timing': 'Any update on timing?',
  'quick_replies.attach_photo': 'Attach a photo',
  'quick_replies.speak_human': "I'd like to speak with a person",

  // Case pass & resolution tracks
  'pass.details_drawer_title': 'Case details & evidence',
  'pass.details_drawer_photos_one': '{{count}} photo',
  'pass.details_drawer_photos_many': '{{count}} photos',
  'pass.tracks_heading': 'Resolution tracks',
  'pass.track_1_prefix': 'Track 1:',
  'pass.track_2_prefix': 'Track 2:',

  // Case photo gallery & lightbox
  'gallery.title': 'Attached evidence',
  'gallery.count': '{{count}}/{{max}}',
  'gallery.upload_more': 'Upload more',
  'gallery.section_label': 'Case photos',
  'gallery.open_photo': 'Inspect photo {{index}} of {{total}}',
  'gallery.ai_reviewed': 'AI-reviewed',
  'gallery.expired_link': 'Photo link expired',
  'gallery.refresh_link': 'Refresh',
  'gallery.refreshing': 'Refreshing…',
  'gallery.empty': 'No photos attached yet.',
  'gallery.photo_alt': 'Case photo {{index}}',
  'lightbox.dialog_label': 'Photo viewer',
  'lightbox.close': 'Close photo viewer',
  'lightbox.previous': 'Previous photo',
  'lightbox.next': 'Next photo',
  'lightbox.open_in_new_tab': 'Open in new tab',
  'lightbox.download': 'Download',
  'lightbox.refresh_link': 'Refresh image',
  'lightbox.load_error': 'Unable to load this photo. Its signed link may have expired.',
  'lightbox.counter': '{{current}} / {{total}}',

  // Timeline helpers
  'timeline.repeat_count': '{{text}} (×{{count}})',

  // Real-time browser voice call (Gradium WS)
  'voice.provider_live': '{{provider}} Live',
  'voice.status.connecting': 'Connecting voice…',
  'voice.status.active': 'Connected',
  'voice.status.listening': 'Listening',
  'voice.status.processing': 'Thinking…',
  'voice.status.speaking': 'Speaking',
  'voice.status.muted': 'Muted',
  'voice.status.ended': 'Call ended',
  'voice.status.takeover': 'Human specialist joined',
  'voice.controls.mute': 'Mute',
  'voice.controls.unmute': 'Unmute',
  'voice.controls.interrupt': 'Interrupt',
  'voice.controls.done_speaking': 'Send turn',
  'voice.controls.hangup': 'Hang up',
  'voice.controls.close': 'Close',
  'voice.controls.call_again': 'Call again',
  'voice.transcript.region_label': 'Live voice transcript',
  'voice.transcript.empty': 'Speak naturally — live captions will appear here.',
  'voice.transcript.speaker_guest': 'You',
  'voice.transcript.speaker_concierge': 'Concierge',
  'voice.transcript.live_badge': 'Live',
  'voice.metrics.latency': '{{ms}} ms',
  'voice.metrics.latency_aria': 'Voice response latency {{ms}} milliseconds',
  'voice.takeover.title': 'Human specialist in charge',
  'voice.takeover.hint': 'Voice call closed so you can continue directly in chat below.',
  'voice.mic_denied': 'Microphone permission was denied. Allow mic access in your browser settings to call, or continue typing in chat.',
  'voice.mic_unavailable': 'No microphone is available in this browser context. You can keep using chat.',
  'voice.ws_failed': 'Could not establish a live voice connection. Please try again or continue in chat.',
  'voice.connection_lost': 'Voice connection closed unexpectedly. Your transcript is saved in chat.',
  'voice.ended.timeout': 'Call ended due to inactivity. Your transcript is in chat.',
  'voice.ended.max_duration': 'Maximum call duration reached. You can start a new call or continue in chat.',
  'voice.ended.hangup': 'Call ended. Your transcript is available in chat.',
  'voice.waveform_label': 'Live voice level',
  'voice.dismiss_notice': 'Dismiss notice',
} as const;

export type CaseExtraKey = keyof typeof CASE_EXTRAS_EN;
type CaseExtraDictionary = Record<CaseExtraKey, string>;

const CASE_EXTRAS_ES: CaseExtraDictionary = {
  'photo.attach_button': 'Adjuntar foto',
  'photo.attach_button_limit': 'Límite de fotos alcanzado ({{count}}/{{max}})',
  'photo.file_input_label': 'Adjuntar fotos al mensaje',
  'photo.drop_overlay': 'Suelta las fotos aquí para adjuntarlas',
  'photo.pending_list_label': 'Fotos pendientes ({{count}}/{{max}})',
  'photo.counter': '{{count}}/{{max}}',
  'photo.remove': 'Quitar {{name}}',
  'photo.uploading': 'Subiendo fotos…',
  'photo.upload_failed': 'No se pudieron subir las fotos.',
  'photo.upload_partial_text_sent': 'Tu mensaje se envió, pero no se pudieron subir las fotos.',
  'photo.retry_upload': 'Reintentar subida',
  'photo.dismiss': 'Cerrar aviso',
  'photo.send_photos': 'Enviar fotos',
  'photo.error_unsupported_type': '{{name}} no tiene un formato compatible (JPG, PNG, WebP o HEIC).',
  'photo.error_too_large': '{{name}} supera el límite de {{maxSizeMb}} MB.',
  'photo.error_empty_file': '{{name}} está vacío y no se pudo adjuntar.',
  'photo.error_too_many_files': 'Puedes adjuntar hasta {{maxFiles}} fotos en total.',

  'quick_replies.label': 'Respuestas rápidas',
  'quick_replies.timing': '¿Alguna novedad sobre el horario?',
  'quick_replies.attach_photo': 'Adjuntar una foto',
  'quick_replies.speak_human': 'Me gustaría hablar con una persona',

  'pass.details_drawer_title': 'Detalles y pruebas del caso',
  'pass.details_drawer_photos_one': '{{count}} foto',
  'pass.details_drawer_photos_many': '{{count}} fotos',
  'pass.tracks_heading': 'Seguimiento de resolución',
  'pass.track_1_prefix': 'Vía 1:',
  'pass.track_2_prefix': 'Vía 2:',

  'gallery.title': 'Pruebas adjuntas',
  'gallery.count': '{{count}}/{{max}}',
  'gallery.upload_more': 'Subir más',
  'gallery.section_label': 'Fotos del caso',
  'gallery.open_photo': 'Ver foto {{index}} de {{total}}',
  'gallery.ai_reviewed': 'Revisada por IA',
  'gallery.expired_link': 'Enlace de foto caducado',
  'gallery.refresh_link': 'Actualizar',
  'gallery.refreshing': 'Actualizando…',
  'gallery.empty': 'Aún no hay fotos adjuntas.',
  'gallery.photo_alt': 'Foto del caso {{index}}',
  'lightbox.dialog_label': 'Visor de fotos',
  'lightbox.close': 'Cerrar visor de fotos',
  'lightbox.previous': 'Foto anterior',
  'lightbox.next': 'Siguiente foto',
  'lightbox.open_in_new_tab': 'Abrir en pestaña nueva',
  'lightbox.download': 'Descargar',
  'lightbox.refresh_link': 'Actualizar imagen',
  'lightbox.load_error': 'No se pudo cargar esta foto. Es posible que su enlace haya caducado.',
  'lightbox.counter': '{{current}} / {{total}}',

  'timeline.repeat_count': '{{text}} (×{{count}})',

  'voice.provider_live': '{{provider}} en vivo',
  'voice.status.connecting': 'Conectando llamada…',
  'voice.status.active': 'Conectado',
  'voice.status.listening': 'Escuchando',
  'voice.status.processing': 'Pensando…',
  'voice.status.speaking': 'Hablando',
  'voice.status.muted': 'Silenciado',
  'voice.status.ended': 'Llamada finalizada',
  'voice.status.takeover': 'Un especialista se unió',
  'voice.controls.mute': 'Silenciar',
  'voice.controls.unmute': 'Activar micro',
  'voice.controls.interrupt': 'Interrumpir',
  'voice.controls.done_speaking': 'Enviar turno',
  'voice.controls.hangup': 'Colgar',
  'voice.controls.close': 'Cerrar',
  'voice.controls.call_again': 'Llamar de nuevo',
  'voice.transcript.region_label': 'Transcripción en vivo',
  'voice.transcript.empty': 'Habla con naturalidad — la transcripción en vivo aparecerá aquí.',
  'voice.transcript.speaker_guest': 'Tú',
  'voice.transcript.speaker_concierge': 'Concierge',
  'voice.transcript.live_badge': 'En vivo',
  'voice.metrics.latency': '{{ms}} ms',
  'voice.metrics.latency_aria': 'Latencia de respuesta de voz {{ms}} milisegundos',
  'voice.takeover.title': 'Un especialista humano está a cargo',
  'voice.takeover.hint': 'La llamada se cerró para que puedas continuar directamente en el chat de abajo.',
  'voice.mic_denied': 'Se denegó el permiso del micrófono. Actívalo en tu navegador para llamar o sigue escribiendo en el chat.',
  'voice.mic_unavailable': 'No hay micrófono disponible en este navegador. Puedes seguir usando el chat.',
  'voice.ws_failed': 'No se pudo establecer la conexión de voz en vivo. Inténtalo de nuevo o sigue en el chat.',
  'voice.connection_lost': 'La conexión de voz se cerró inesperadamente. Tu transcripción queda guardada en el chat.',
  'voice.ended.timeout': 'La llamada terminó por inactividad. Tu transcripción está en el chat.',
  'voice.ended.max_duration': 'Se alcanzó la duración máxima de la llamada. Puedes iniciar otra o seguir en el chat.',
  'voice.ended.hangup': 'Llamada finalizada. Tu transcripción está disponible en el chat.',
  'voice.waveform_label': 'Nivel de voz en vivo',
  'voice.dismiss_notice': 'Cerrar aviso',
};

const CASE_EXTRAS_DE: CaseExtraDictionary = {
  'photo.attach_button': 'Foto anhängen',
  'photo.attach_button_limit': 'Fotolimit erreicht ({{count}}/{{max}})',
  'photo.file_input_label': 'Fotos zur Nachricht anhängen',
  'photo.drop_overlay': 'Fotos hier ablegen, um sie anzuhängen',
  'photo.pending_list_label': 'Ausgewählte Fotos ({{count}}/{{max}})',
  'photo.counter': '{{count}}/{{max}}',
  'photo.remove': '{{name}} entfernen',
  'photo.uploading': 'Fotos werden hochgeladen…',
  'photo.upload_failed': 'Fotos konnten nicht hochgeladen werden.',
  'photo.upload_partial_text_sent': 'Deine Nachricht wurde gesendet, aber die Fotos konnten nicht hochgeladen werden.',
  'photo.retry_upload': 'Upload wiederholen',
  'photo.dismiss': 'Hinweis schließen',
  'photo.send_photos': 'Fotos senden',
  'photo.error_unsupported_type': '{{name}} hat kein unterstütztes Format (JPG, PNG, WebP oder HEIC).',
  'photo.error_too_large': '{{name}} überschreitet das Limit von {{maxSizeMb}} MB.',
  'photo.error_empty_file': '{{name}} ist leer und konnte nicht angehängt werden.',
  'photo.error_too_many_files': 'Du kannst insgesamt bis zu {{maxFiles}} Fotos anhängen.',

  'quick_replies.label': 'Schnellantworten',
  'quick_replies.timing': 'Gibt es ein Update zur Uhrzeit?',
  'quick_replies.attach_photo': 'Foto anhängen',
  'quick_replies.speak_human': 'Ich möchte mit einer Person sprechen',

  'pass.details_drawer_title': 'Falldetails & Nachweise',
  'pass.details_drawer_photos_one': '{{count}} Foto',
  'pass.details_drawer_photos_many': '{{count}} Fotos',
  'pass.tracks_heading': 'Lösungswege',
  'pass.track_1_prefix': 'Spur 1:',
  'pass.track_2_prefix': 'Spur 2:',

  'gallery.title': 'Angehängte Nachweise',
  'gallery.count': '{{count}}/{{max}}',
  'gallery.upload_more': 'Mehr hochladen',
  'gallery.section_label': 'Fallfotos',
  'gallery.open_photo': 'Foto {{index}} von {{total}} ansehen',
  'gallery.ai_reviewed': 'Von KI geprüft',
  'gallery.expired_link': 'Fotolink abgelaufen',
  'gallery.refresh_link': 'Aktualisieren',
  'gallery.refreshing': 'Wird aktualisiert…',
  'gallery.empty': 'Noch keine Fotos angehängt.',
  'gallery.photo_alt': 'Fallfoto {{index}}',
  'lightbox.dialog_label': 'Fotoansicht',
  'lightbox.close': 'Fotoansicht schließen',
  'lightbox.previous': 'Vorheriges Foto',
  'lightbox.next': 'Nächstes Foto',
  'lightbox.open_in_new_tab': 'In neuem Tab öffnen',
  'lightbox.download': 'Herunterladen',
  'lightbox.refresh_link': 'Bild aktualisieren',
  'lightbox.load_error': 'Dieses Foto konnte nicht geladen werden. Der Link ist möglicherweise abgelaufen.',
  'lightbox.counter': '{{current}} / {{total}}',

  'timeline.repeat_count': '{{text}} (×{{count}})',

  'voice.provider_live': '{{provider}} Live',
  'voice.status.connecting': 'Verbindung wird hergestellt…',
  'voice.status.active': 'Verbunden',
  'voice.status.listening': 'Hört zu',
  'voice.status.processing': 'Denkt nach…',
  'voice.status.speaking': 'Spricht',
  'voice.status.muted': 'Stumm',
  'voice.status.ended': 'Anruf beendet',
  'voice.status.takeover': 'Teammitglied übernimmt',
  'voice.controls.mute': 'Stumm',
  'voice.controls.unmute': 'Mikro an',
  'voice.controls.interrupt': 'Unterbrechen',
  'voice.controls.done_speaking': 'Fertig',
  'voice.controls.hangup': 'Auflegen',
  'voice.controls.close': 'Schließen',
  'voice.controls.call_again': 'Erneut anrufen',
  'voice.transcript.region_label': 'Live-Transkript',
  'voice.transcript.empty': 'Sprich einfach los — die Live-Untertitel erscheinen hier.',
  'voice.transcript.speaker_guest': 'Du',
  'voice.transcript.speaker_concierge': 'Concierge',
  'voice.transcript.live_badge': 'Live',
  'voice.metrics.latency': '{{ms}} ms',
  'voice.metrics.latency_aria': 'Sprachlatenz {{ms}} Millisekunden',
  'voice.takeover.title': 'Ein Teammitglied übernimmt',
  'voice.takeover.hint': 'Der Anruf wurde beendet, damit du direkt im Chat weiterchatten kannst.',
  'voice.mic_denied': 'Mikrofonberechtigung wurde verweigert. Erlaube den Zugriff im Browser oder schreibe einfach im Chat weiter.',
  'voice.mic_unavailable': 'In diesem Browser ist kein Mikrofon verfügbar. Du kannst weiterhin den Chat nutzen.',
  'voice.ws_failed': 'Live-Sprachverbindung konnte nicht hergestellt werden. Bitte versuche es erneut oder nutze den Chat.',
  'voice.connection_lost': 'Die Sprachverbindung wurde unerwartet getrennt. Dein Verlauf ist im Chat gespeichert.',
  'voice.ended.timeout': 'Anruf wegen Inaktivität beendet. Dein Verlauf steht im Chat.',
  'voice.ended.max_duration': 'Maximale Anrufdauer erreicht. Du kannst neu anrufen oder im Chat weitermachen.',
  'voice.ended.hangup': 'Anruf beendet. Dein Verlauf ist im Chat verfügbar.',
  'voice.waveform_label': 'Live-Sprachpegel',
  'voice.dismiss_notice': 'Hinweis schließen',
};

const CASE_EXTRAS_BY_LOCALE: Readonly<Record<UiLocale, CaseExtraDictionary>> = {
  en: CASE_EXTRAS_EN,
  es: CASE_EXTRAS_ES,
  de: CASE_EXTRAS_DE,
};

/**
 * Distinct milestone keys emitted by the API in `PublicTimelineItem.summary.key` that are not yet
 * present in the shared `i18n/locales/*` dictionaries. Keeping them mapped here ensures distinct
 * milestones remain human-readable instead of collapsing into generic "Case updated" entries.
 */
const EXTRA_TIMELINE_MILESTONES_EN = {
  'guest.updates.service_requested': 'Visit requested',
  'guest.updates.service_requested_kind': '{{kind}} requested',
  'guest.updates.compensation_issued': 'Goodwill gesture issued',
  'guest.updates.refund_requested': 'Refund requested',
  'guest.updates.human_requested': 'Requested to speak with our team',
  'guest.updates.case_reopened': 'Case reopened',
  'guest.updates.resolution_confirmed': 'Resolution confirmed',
  'guest.updates.resolution_still_broken': 'Reported issue still ongoing',
} as const;

type ExtraTimelineKey = keyof typeof EXTRA_TIMELINE_MILESTONES_EN;
type ExtraTimelineDictionary = Record<ExtraTimelineKey, string>;

const EXTRA_TIMELINE_MILESTONES_ES: ExtraTimelineDictionary = {
  'guest.updates.service_requested': 'Visita solicitada',
  'guest.updates.service_requested_kind': '{{kind}} solicitada',
  'guest.updates.compensation_issued': 'Compensación emitida',
  'guest.updates.refund_requested': 'Reembolso solicitado',
  'guest.updates.human_requested': 'Solicitaste hablar con nuestro equipo',
  'guest.updates.case_reopened': 'Caso reabierto',
  'guest.updates.resolution_confirmed': 'Resolución confirmada',
  'guest.updates.resolution_still_broken': 'Reportaste que el problema sigue',
};

const EXTRA_TIMELINE_MILESTONES_DE: ExtraTimelineDictionary = {
  'guest.updates.service_requested': 'Termin angefragt',
  'guest.updates.service_requested_kind': '{{kind}} angefragt',
  'guest.updates.compensation_issued': 'Kulanzgutschrift ausgestellt',
  'guest.updates.refund_requested': 'Erstattung angefragt',
  'guest.updates.human_requested': 'Gespräch mit unserem Team angefragt',
  'guest.updates.case_reopened': 'Fall wieder geöffnet',
  'guest.updates.resolution_confirmed': 'Lösung bestätigt',
  'guest.updates.resolution_still_broken': 'Gemeldet, dass das Problem noch besteht',
};

const EXTRA_TIMELINE_BY_LOCALE: Readonly<Record<UiLocale, ExtraTimelineDictionary>> = {
  en: EXTRA_TIMELINE_MILESTONES_EN,
  es: EXTRA_TIMELINE_MILESTONES_ES,
  de: EXTRA_TIMELINE_MILESTONES_DE,
};

const PUBLIC_EXTRA_TIMELINE_KEYS = new Set<string>([
  'guest.updates.service_requested',
  'guest.updates.compensation_issued',
  'guest.updates.refund_requested',
  'guest.updates.human_requested',
  'guest.updates.case_reopened',
  'guest.updates.resolution_confirmed',
  'guest.updates.resolution_still_broken',
]);

export function hasExtraTimelineKey(key: string): boolean {
  return PUBLIC_EXTRA_TIMELINE_KEYS.has(key);
}

export function translateExtraTimelineKey(
  i18n: Pick<I18nContextValue, 'locale' | 'tDynamic'>,
  key: string,
  params: Readonly<Record<string, string | number>> = {},
): string | null {
  if (!PUBLIC_EXTRA_TIMELINE_KEYS.has(key)) return null;
  const dict = EXTRA_TIMELINE_BY_LOCALE[i18n.locale] ?? EXTRA_TIMELINE_BY_LOCALE.en;

  if (key === 'guest.updates.service_requested') {
    const rawKind = params.kind ?? params.service;
    if (typeof rawKind === 'string' && rawKind.trim().length > 0) {
      const resolvedKind = i18n.tDynamic(
        `guest.service.kind.${rawKind}`,
        undefined,
        'guest.service.kind.other',
      );
      return interpolateMediaLabel(dict['guest.updates.service_requested_kind'], {
        kind: resolvedKind,
      });
    }
  }

  const template = dict[key as ExtraTimelineKey];
  return interpolateMediaLabel(template, params);
}

export function tCaseExtra(
  locale: UiLocale,
  key: CaseExtraKey,
  params?: Readonly<Record<string, string | number>>,
): string {
  const dict = CASE_EXTRAS_BY_LOCALE[locale] ?? CASE_EXTRAS_BY_LOCALE.en;
  const template = dict[key];
  return params ? interpolateMediaLabel(template, params) : template;
}

export function getCaseGalleryLabels(locale: UiLocale): PhotoGalleryLabels {
  return {
    galleryLabel: tCaseExtra(locale, 'gallery.section_label'),
    openPhoto: tCaseExtra(locale, 'gallery.open_photo'),
    aiReviewed: tCaseExtra(locale, 'gallery.ai_reviewed'),
    expiredLink: tCaseExtra(locale, 'gallery.expired_link'),
    refreshLink: tCaseExtra(locale, 'gallery.refresh_link'),
    refreshing: tCaseExtra(locale, 'gallery.refreshing'),
    empty: tCaseExtra(locale, 'gallery.empty'),
    photoAlt: tCaseExtra(locale, 'gallery.photo_alt'),
  };
}

export function getCaseLightboxLabels(locale: UiLocale): PhotoLightboxLabels {
  return {
    dialogLabel: tCaseExtra(locale, 'lightbox.dialog_label'),
    close: tCaseExtra(locale, 'lightbox.close'),
    previous: tCaseExtra(locale, 'lightbox.previous'),
    next: tCaseExtra(locale, 'lightbox.next'),
    openInNewTab: tCaseExtra(locale, 'lightbox.open_in_new_tab'),
    download: tCaseExtra(locale, 'lightbox.download'),
    refreshLink: tCaseExtra(locale, 'lightbox.refresh_link'),
    refreshing: tCaseExtra(locale, 'gallery.refreshing'),
    loadError: tCaseExtra(locale, 'lightbox.load_error'),
    aiReviewed: tCaseExtra(locale, 'gallery.ai_reviewed'),
    counter: tCaseExtra(locale, 'lightbox.counter'),
    photoAlt: tCaseExtra(locale, 'gallery.photo_alt'),
  };
}
