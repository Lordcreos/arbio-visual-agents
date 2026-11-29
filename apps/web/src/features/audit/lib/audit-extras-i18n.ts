import type { UiLocale } from '@arbio/contracts';
import { useI18n, type TranslationParams } from '../../../i18n';

const EN = {
  'toolbar.region_label': 'Filter and search cases',
  'toolbar.search_label': 'Search cases',
  'toolbar.search_placeholder': 'Search ref, guest, unit, category, type…',
  'toolbar.clear_search': 'Clear search',
  'toolbar.filters_label': 'Quick filters',
  'toolbar.filter_all': 'All',
  'toolbar.filter_needs_decision': 'Needs decision',
  'toolbar.filter_escalated': 'Escalated / Human',
  'toolbar.filter_urgent': 'Urgent / High',
  'toolbar.filter_changed': 'Changed',
  'toolbar.showing_count': 'Showing {{shown}} of {{total}} cases',
  'toolbar.reset_filters': 'Reset filters',
  'toolbar.empty_filtered_title': 'No cases match your current filters',
  'toolbar.empty_filtered_hint': 'Try clearing your search query or resetting back to all cases.',

  'photo.heading': 'Photo evidence',
  'photo.header_badge_one': '{{count}} photo',
  'photo.header_badge_many': '{{count}} photos',
  'photo.provenance_callout': 'AI observation from guest photo — unverified fact',
  'photo.provenance_note':
    'Generated automatically from guest-submitted images. Verify independently before approving payouts or commitments.',
  'photo.open_lightbox': 'Open photo {{index}} of {{total}} in full view',
  'photo.preview_unavailable': 'Preview unavailable',
  'photo.lightbox_title': 'Guest photo evidence',
  'photo.lightbox_counter': 'Photo {{current}} of {{total}}',
  'photo.lightbox_prev': 'Previous photo',
  'photo.lightbox_next': 'Next photo',
  'photo.lightbox_close': 'Close photo viewer',
  'photo.vision_heading': 'AI vision analysis',
  'photo.analysis_pending': 'Visual analysis queued — waiting for AI observation',
  'photo.case_summary_label': 'Case visual summary',
  'photo.scene_label': 'Scene',
  'photo.observations_label': 'Observations',
  'photo.issues_label': 'Detected issues',
  'photo.no_issues': 'No visible issues flagged in this photo',
  'photo.consistency_label': 'Guest claim consistency',
  'photo.consistency.yes': 'Consistent',
  'photo.consistency.partly': 'Partly consistent',
  'photo.consistency.no': 'Inconsistent',
  'photo.consistency.unclear': 'Unclear',
  'photo.severity.low': 'Low',
  'photo.severity.medium': 'Medium',
  'photo.severity.high': 'High',
  'photo.safety_hazard': 'Potential safety hazard flagged',
  'photo.prompt_injection_warning': 'Text inside image isolated as untrusted data',
  'photo.issue_type.cleanliness': 'Cleanliness',
  'photo.issue_type.damage': 'Damage',
  'photo.issue_type.mould': 'Mould',
  'photo.issue_type.pest': 'Pest',
  'photo.issue_type.water_leak': 'Water leak',
  'photo.issue_type.appliance': 'Appliance',
  'photo.issue_type.safety_hazard': 'Safety hazard',
  'photo.issue_type.other': 'Other',
  'photo.model_meta': 'Model: {{model}}',
  'photo.confidence_meta': 'Confidence: {{percent}}',
  'photo.uploaded_alt': 'Guest photo {{index}}',

  'quick_reply.label': 'Quick replies',
  'quick_reply.hint': 'Click to populate message — review before sending',
  'quick_reply.takeover.label': 'Taken over',
  'quick_reply.takeover.body': "I've taken over your case and am reviewing everything now.",
  'quick_reply.photo.label': 'Request photo',
  'quick_reply.photo.body': 'Could you share a photo of the issue so our technician brings the right parts?',
  'quick_reply.technician.label': 'Technician dispatched',
  'quick_reply.technician.body': "Our technician has been dispatched — I'll confirm the exact arrival window shortly.",
  'quick_reply.reviewing.label': 'Reviewing stay details',
  'quick_reply.reviewing.body':
    "Thank you for your patience. I'm reviewing your stay details and will confirm the next step shortly.",
} as const;

export type AuditExtraKey = keyof typeof EN;
export type AuditExtraDictionary = Readonly<Record<AuditExtraKey, string>>;

const ES: AuditExtraDictionary = {
  'toolbar.region_label': 'Filtrar y buscar casos',
  'toolbar.search_label': 'Buscar casos',
  'toolbar.search_placeholder': 'Buscar ref., huésped, apartamento, categoría, tipo…',
  'toolbar.clear_search': 'Limpiar búsqueda',
  'toolbar.filters_label': 'Filtros rápidos',
  'toolbar.filter_all': 'Todos',
  'toolbar.filter_needs_decision': 'Requiere decisión',
  'toolbar.filter_escalated': 'Escalado / Humano',
  'toolbar.filter_urgent': 'Urgente / Alta',
  'toolbar.filter_changed': 'Con cambios',
  'toolbar.showing_count': 'Mostrando {{shown}} de {{total}} casos',
  'toolbar.reset_filters': 'Restablecer filtros',
  'toolbar.empty_filtered_title': 'Ningún caso coincide con los filtros actuales',
  'toolbar.empty_filtered_hint': 'Prueba a limpiar la búsqueda o restablecer todos los filtros.',

  'photo.heading': 'Evidencia fotográfica',
  'photo.header_badge_one': '{{count}} foto',
  'photo.header_badge_many': '{{count}} fotos',
  'photo.provenance_callout': 'Observación de IA a partir de foto del huésped — hecho no verificado',
  'photo.provenance_note':
    'Generada automáticamente a partir de imágenes enviadas por el huésped. Verifica de forma independiente antes de aprobar pagos o compromisos.',
  'photo.open_lightbox': 'Abrir foto {{index}} de {{total}} a tamaño completo',
  'photo.preview_unavailable': 'Vista previa no disponible',
  'photo.lightbox_title': 'Evidencia fotográfica del huésped',
  'photo.lightbox_counter': 'Foto {{current}} de {{total}}',
  'photo.lightbox_prev': 'Foto anterior',
  'photo.lightbox_next': 'Foto siguiente',
  'photo.lightbox_close': 'Cerrar visor de fotos',
  'photo.vision_heading': 'Análisis visual de IA',
  'photo.analysis_pending': 'Análisis visual en cola — esperando observación de IA',
  'photo.case_summary_label': 'Resumen visual del caso',
  'photo.scene_label': 'Escena',
  'photo.observations_label': 'Observaciones',
  'photo.issues_label': 'Incidencias detectadas',
  'photo.no_issues': 'No se detectaron incidencias visibles en esta foto',
  'photo.consistency_label': 'Coherencia con el reporte del huésped',
  'photo.consistency.yes': 'Coherente',
  'photo.consistency.partly': 'Parcialmente coherente',
  'photo.consistency.no': 'No coherente',
  'photo.consistency.unclear': 'Poco claro',
  'photo.severity.low': 'Baja',
  'photo.severity.medium': 'Media',
  'photo.severity.high': 'Alta',
  'photo.safety_hazard': 'Posible riesgo de seguridad detectado',
  'photo.prompt_injection_warning': 'Texto en la imagen aislado como dato no fiable',
  'photo.issue_type.cleanliness': 'Limpieza',
  'photo.issue_type.damage': 'Daños',
  'photo.issue_type.mould': 'Moho',
  'photo.issue_type.pest': 'Plagas',
  'photo.issue_type.water_leak': 'Fuga de agua',
  'photo.issue_type.appliance': 'Electrodoméstico',
  'photo.issue_type.safety_hazard': 'Riesgo de seguridad',
  'photo.issue_type.other': 'Otro',
  'photo.model_meta': 'Modelo: {{model}}',
  'photo.confidence_meta': 'Confianza: {{percent}}',
  'photo.uploaded_alt': 'Foto del huésped {{index}}',

  'quick_reply.label': 'Respuestas rápidas',
  'quick_reply.hint': 'Pulsa para rellenar el mensaje — revisa antes de enviar',
  'quick_reply.takeover.label': 'Asumí el caso',
  'quick_reply.takeover.body': 'He asumido tu caso personalmente y estoy revisando todos los detalles ahora mismo.',
  'quick_reply.photo.label': 'Pedir foto',
  'quick_reply.photo.body': '¿Podrías compartir una foto del problema para que nuestro técnico lleve las piezas adecuadas?',
  'quick_reply.technician.label': 'Técnico asignado',
  'quick_reply.technician.body': 'Nuestro técnico ya ha sido asignado; te confirmaré la franja exacta de llegada en breve.',
  'quick_reply.reviewing.label': 'Revisando estancia',
  'quick_reply.reviewing.body':
    'Gracias por tu paciencia. Estoy revisando los detalles de tu estancia y te confirmaré el siguiente paso en breve.',
};

const DE: AuditExtraDictionary = {
  'toolbar.region_label': 'Fälle filtern und suchen',
  'toolbar.search_label': 'Fälle suchen',
  'toolbar.search_placeholder': 'Ref., Gast, Apartment, Kategorie, Typ suchen…',
  'toolbar.clear_search': 'Suche leeren',
  'toolbar.filters_label': 'Schnellfilter',
  'toolbar.filter_all': 'Alle',
  'toolbar.filter_needs_decision': 'Entscheidung nötig',
  'toolbar.filter_escalated': 'Eskaliert / Mensch',
  'toolbar.filter_urgent': 'Dringend / Hoch',
  'toolbar.filter_changed': 'Geändert',
  'toolbar.showing_count': '{{shown}} von {{total}} Fällen angezeigt',
  'toolbar.reset_filters': 'Filter zurücksetzen',
  'toolbar.empty_filtered_title': 'Keine Fälle entsprechen den aktuellen Filtern',
  'toolbar.empty_filtered_hint': 'Leere deine Suche oder setze die Filter zurück, um alle Fälle anzuzeigen.',

  'photo.heading': 'Fotonachweise',
  'photo.header_badge_one': '{{count}} Foto',
  'photo.header_badge_many': '{{count}} Fotos',
  'photo.provenance_callout': 'KI-Beobachtung aus Gastfoto — unbestätigte Tatsache',
  'photo.provenance_note':
    'Automatisch aus vom Gast gesendeten Bildern erzeugt. Vor Auszahlungen oder Zusagen unabhängig prüfen.',
  'photo.open_lightbox': 'Foto {{index}} von {{total}} in Vollansicht öffnen',
  'photo.preview_unavailable': 'Vorschau nicht verfügbar',
  'photo.lightbox_title': 'Gast-Fotonachweis',
  'photo.lightbox_counter': 'Foto {{current}} von {{total}}',
  'photo.lightbox_prev': 'Vorheriges Foto',
  'photo.lightbox_next': 'Nächstes Foto',
  'photo.lightbox_close': 'Fotoansicht schließen',
  'photo.vision_heading': 'KI-Bildanalyse',
  'photo.analysis_pending': 'Bildanalyse in Warteschlange — warte auf KI-Beobachtung',
  'photo.case_summary_label': 'Visuelle Fallzusammenfassung',
  'photo.scene_label': 'Szene',
  'photo.observations_label': 'Beobachtungen',
  'photo.issues_label': 'Erkannte Probleme',
  'photo.no_issues': 'Keine sichtbaren Probleme auf diesem Foto erkannt',
  'photo.consistency_label': 'Übereinstimmung mit Gastangabe',
  'photo.consistency.yes': 'Übereinstimmend',
  'photo.consistency.partly': 'Teilweise übereinstimmend',
  'photo.consistency.no': 'Nicht übereinstimmend',
  'photo.consistency.unclear': 'Unklar',
  'photo.severity.low': 'Niedrig',
  'photo.severity.medium': 'Mittel',
  'photo.severity.high': 'Hoch',
  'photo.safety_hazard': 'Mögliches Sicherheitsrisiko markiert',
  'photo.prompt_injection_warning': 'Text im Bild als nicht vertrauenswürdige Daten isoliert',
  'photo.issue_type.cleanliness': 'Sauberkeit',
  'photo.issue_type.damage': 'Schaden',
  'photo.issue_type.mould': 'Schimmel',
  'photo.issue_type.pest': 'Schädlinge',
  'photo.issue_type.water_leak': 'Wasserleck',
  'photo.issue_type.appliance': 'Gerät',
  'photo.issue_type.safety_hazard': 'Sicherheitsrisiko',
  'photo.issue_type.other': 'Sonstiges',
  'photo.model_meta': 'Modell: {{model}}',
  'photo.confidence_meta': 'Konfidenz: {{percent}}',
  'photo.uploaded_alt': 'Gastfoto {{index}}',

  'quick_reply.label': 'Schnellantworten',
  'quick_reply.hint': 'Klicken zum Einfügen — vor dem Senden prüfen',
  'quick_reply.takeover.label': 'Fall übernommen',
  'quick_reply.takeover.body': 'Ich habe Ihren Fall persönlich übernommen und prüfe gerade alle Details.',
  'quick_reply.photo.label': 'Foto anfragen',
  'quick_reply.photo.body':
    'Könnten Sie bitte ein Foto des Problems teilen, damit unser Techniker die passenden Teile mitbringt?',
  'quick_reply.technician.label': 'Techniker beauftragt',
  'quick_reply.technician.body':
    'Unser Techniker ist bereits beauftragt — ich bestätige Ihnen das genaue Zeitfenster in Kürze.',
  'quick_reply.reviewing.label': 'Aufenthalt prüfen',
  'quick_reply.reviewing.body':
    'Vielen Dank für Ihre Geduld. Ich prüfe Ihre Aufenthaltsdaten und melde mich in Kürze mit dem nächsten Schritt.',
};

export const AUDIT_EXTRAS_DICTIONARIES: Readonly<Record<UiLocale, AuditExtraDictionary>> = {
  en: EN,
  es: ES,
  de: DE,
};

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (match, token: string) => {
    if (Object.prototype.hasOwnProperty.call(params, token)) {
      const value = params[token];
      return value !== undefined ? String(value) : match;
    }
    return match;
  });
}

export function translateAuditExtra(
  locale: UiLocale,
  key: AuditExtraKey,
  params?: TranslationParams,
): string {
  const dict = AUDIT_EXTRAS_DICTIONARIES[locale] ?? AUDIT_EXTRAS_DICTIONARIES.en;
  return interpolate(dict[key], params);
}

export function useAuditExtrasI18n() {
  const { locale } = useI18n();
  return {
    locale,
    tx: (key: AuditExtraKey, params?: TranslationParams) => translateAuditExtra(locale, key, params),
  };
}
