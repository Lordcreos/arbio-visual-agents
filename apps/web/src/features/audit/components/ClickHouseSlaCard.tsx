import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../../../auth/AuthProvider';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/card';
import { readWebEnvResult } from '../../../config/env';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { resolveIntlLocale } from '../../../lib/format';
import { agentFillStyle, useAgentLabels } from '../lib/agents';

type SupportedLocale = 'en' | 'es' | 'de';

interface AgentObsStat {
  readonly agentId: string;
  readonly runCount: number;
  readonly errorCount: number;
  readonly p95LatencyMs: number | null;
}

interface SlaObservabilityAvailable {
  readonly available: true;
  readonly source: 'clickhouse';
  readonly windowHours: number;
  readonly queriedAt: string;
  readonly totalTriaged: number;
  readonly p50LatencyMs: number | null;
  readonly p95LatencyMs: number | null;
  readonly deadlineMissedCount: number;
  readonly deadlineMissedPct: number;
  readonly withinSlaPct: number;
  readonly byDecision: {
    readonly autonomous: number;
    readonly auditor_approval: number;
    readonly human_escalation: number;
  };
  readonly byDecidedBy: {
    readonly rules: number;
    readonly model: number;
    readonly failsafe: number;
  };
  readonly agentStats: readonly AgentObsStat[];
}

interface SlaObservabilityUnavailable {
  readonly available: false;
  readonly source: 'unavailable';
  readonly reason: string;
  readonly windowHours: number;
  readonly queriedAt: string;
}

type SlaObservabilityPayload = SlaObservabilityAvailable | SlaObservabilityUnavailable;

export interface ClickHouseSlaCardProps {
  readonly apiBaseUrl?: string;
  readonly accessToken?: string | null;
  readonly locale?: SupportedLocale;
  readonly windowHours?: number;
  readonly className?: string;
}

interface CardStrings {
  readonly title: string;
  readonly subtitle: (hours: number) => string;
  readonly poweredBy: string;
  readonly refresh: string;
  readonly loading: string;
  readonly unavailableTitle: string;
  readonly unavailableHint: string;
  readonly retry: string;
  readonly emptyTitle: string;
  readonly emptyHint: string;
  readonly p50Label: string;
  readonly p95Label: string;
  readonly slaTargetOk: string;
  readonly slaTargetBreached: string;
  readonly withinSlaLabel: string;
  readonly missedSuffix: (count: number) => string;
  readonly triagedLabel: string;
  readonly decidedByPrefix: string;
  readonly breakdownHeading: string;
  readonly decisionAutonomous: string;
  readonly decisionAuditor: string;
  readonly decisionEscalated: string;
  readonly sourceRules: string;
  readonly sourceModel: string;
  readonly sourceFailsafe: string;
  readonly agentsHeading: string;
  readonly runsShort: (count: number) => string;
  readonly errorsShort: (count: number) => string;
  readonly noDataValue: string;
}

const CARD_COPY: Readonly<Record<SupportedLocale, CardStrings>> = {
  en: {
    title: 'Triage SLA & Agent Observability',
    subtitle: (h) => `Last ${h}h · <= 60s triage SLA`,
    poweredBy: 'Powered by ClickHouse',
    refresh: 'Refresh metrics',
    loading: 'Loading ClickHouse observability metrics…',
    unavailableTitle: 'ClickHouse observability unavailable',
    unavailableHint: 'Live triage continues on Postgres. No metrics are fabricated while the analytical replica is offline.',
    retry: 'Retry',
    emptyTitle: 'No triage decisions in this window',
    emptyHint: 'Submit or replay a guest case to populate real-time SLA latency and agent telemetry.',
    p50Label: 'p50 triage latency',
    p95Label: 'p95 triage latency',
    slaTargetOk: '< 60s SLA',
    slaTargetBreached: '> 60s SLA',
    withinSlaLabel: 'Within 60s SLA',
    missedSuffix: (n) => (n === 0 ? '0 missed' : `${n} missed`),
    triagedLabel: 'Triaged cases',
    decidedByPrefix: 'By engine',
    breakdownHeading: 'Resolution mode split',
    decisionAutonomous: 'Autonomous',
    decisionAuditor: 'Auditor approval',
    decisionEscalated: 'Human escalation',
    sourceRules: 'Rules',
    sourceModel: 'Model',
    sourceFailsafe: 'Failsafe',
    agentsHeading: 'Agent runtime telemetry (p95)',
    runsShort: (n) => `${n} runs`,
    errorsShort: (n) => `${n} err`,
    noDataValue: '—',
  },
  es: {
    title: 'SLA de Triaje y Observabilidad de Agentes',
    subtitle: (h) => `Últimas ${h}h · SLA de triaje <= 60s`,
    poweredBy: 'Powered by ClickHouse',
    refresh: 'Actualizar métricas',
    loading: 'Cargando métricas de observabilidad de ClickHouse…',
    unavailableTitle: 'Observabilidad de ClickHouse no disponible',
    unavailableHint: 'El triaje sigue operando en Postgres. No se inventan cifras mientras la réplica analítica está fuera de línea.',
    retry: 'Reintentar',
    emptyTitle: 'Sin decisiones de triaje en esta ventana',
    emptyHint: 'Envía o reproduce un caso para poblar latencias de SLA y telemetría de agentes.',
    p50Label: 'Latencia p50 triaje',
    p95Label: 'Latencia p95 triaje',
    slaTargetOk: '< 60s SLA',
    slaTargetBreached: '> 60s SLA',
    withinSlaLabel: 'Dentro del SLA (60s)',
    missedSuffix: (n) => (n === 0 ? '0 vencidos' : `${n} vencidos`),
    triagedLabel: 'Casos triados',
    decidedByPrefix: 'Por motor',
    breakdownHeading: 'Distribución por resolución',
    decisionAutonomous: 'Autónomo',
    decisionAuditor: 'Aprobación auditor',
    decisionEscalated: 'Escalado humano',
    sourceRules: 'Reglas',
    sourceModel: 'Modelo',
    sourceFailsafe: 'Failsafe',
    agentsHeading: 'Telemetría de agentes (p95)',
    runsShort: (n) => `${n} ejec.`,
    errorsShort: (n) => `${n} err`,
    noDataValue: '—',
  },
  de: {
    title: 'Triage-SLA & Agenten-Observability',
    subtitle: (h) => `Letzte ${h}h · <= 60s Triage-SLA`,
    poweredBy: 'Powered by ClickHouse',
    refresh: 'Metriken aktualisieren',
    loading: 'ClickHouse-Observability-Metriken werden geladen…',
    unavailableTitle: 'ClickHouse-Observability nicht verfügbar',
    unavailableHint: 'Die Live-Triage läuft weiter über Postgres. Solange die Analytik-Replik offline ist, werden keine Zahlen erfunden.',
    retry: 'Erneut versuchen',
    emptyTitle: 'Keine Triage-Entscheidungen in diesem Zeitraum',
    emptyHint: 'Erstelle oder wiederhole einen Fall, um SLA-Latenzen und Agenten-Telemetrie anzuzeigen.',
    p50Label: 'p50 Triage-Latenz',
    p95Label: 'p95 Triage-Latenz',
    slaTargetOk: '< 60s SLA',
    slaTargetBreached: '> 60s SLA',
    withinSlaLabel: 'Innerhalb 60s SLA',
    missedSuffix: (n) => (n === 0 ? '0 verfehlt' : `${n} verfehlt`),
    triagedLabel: 'Triagierte Fälle',
    decidedByPrefix: 'Nach Engine',
    breakdownHeading: 'Verteilung nach Modus',
    decisionAutonomous: 'Autonom',
    decisionAuditor: 'Auditor-Freigabe',
    decisionEscalated: 'Menschliche Eskalation',
    sourceRules: 'Regeln',
    sourceModel: 'Modell',
    sourceFailsafe: 'Failsafe',
    agentsHeading: 'Agenten-Laufzeit-Telemetrie (p95)',
    runsShort: (n) => `${n} Läufe`,
    errorsShort: (n) => `${n} Fehler`,
    noDataValue: '—',
  },
};

const SLA_DEADLINE_MS = 60_000;

function formatLatency(ms: number | null, intlLocale: string, fallback: string): string {
  if (ms === null || !Number.isFinite(ms)) return fallback;
  if (ms < 1_000) {
    return `${new Intl.NumberFormat(intlLocale).format(Math.round(ms))} ms`;
  }
  const seconds = ms / 1_000;
  return `${new Intl.NumberFormat(intlLocale, {
    minimumFractionDigits: seconds < 10 ? 2 : 1,
    maximumFractionDigits: seconds < 10 ? 2 : 1,
  }).format(seconds)} s`;
}

function resolveApiBaseUrl(explicitBaseUrl?: string): string {
  if (explicitBaseUrl !== undefined) {
    return explicitBaseUrl.replace(/\/+$/, '');
  }
  const envResult = readWebEnvResult();
  return envResult.ok ? envResult.env.apiBaseUrl : '';
}

function isSlaPayload(value: unknown): value is SlaObservabilityPayload {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec['available'] === 'boolean' &&
    (rec['source'] === 'clickhouse' || rec['source'] === 'unavailable')
  );
}

/**
 * Self-contained ClickHouse Triage SLA & Agent Observability card.
 * Drops directly into `AuditBoardScreen` Operations tab with `<ClickHouseSlaCard />`.
 * Uses semantic Obsidian Atelier / Atelier Alabaster CSS tokens only (zero raw hex colors).
 */
export function ClickHouseSlaCard({
  apiBaseUrl,
  accessToken: accessTokenProp,
  locale: localeProp,
  windowHours = 24,
  className,
}: ClickHouseSlaCardProps) {
  const auth = useAuth();
  const i18n = useI18n();
  const { name: agentName, code: agentCode } = useAgentLabels();

  const resolvedLocale: SupportedLocale =
    localeProp ?? (i18n.locale === 'es' || i18n.locale === 'de' ? i18n.locale : 'en');
  const copy = CARD_COPY[resolvedLocale];
  const intlLocale = resolveIntlLocale(resolvedLocale);
  const resolvedToken = accessTokenProp !== undefined ? accessTokenProp : auth.accessToken;
  const resolvedBase = resolveApiBaseUrl(apiBaseUrl);

  const [data, setData] = useState<SlaObservabilityPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!resolvedToken) {
      setLoading(false);
      setData({
        available: false,
        source: 'unavailable',
        reason: 'missing_session',
        windowHours,
        queriedAt: new Date().toISOString(),
      });
      return;
    }

    const controller = new AbortController();
    const isInitial = reloadTick === 0;
    if (isInitial) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }

    const endpoint = `${resolvedBase}/api/audit/analytics/sla?windowHours=${encodeURIComponent(String(windowHours))}`;

    fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${resolvedToken}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          return {
            available: false as const,
            source: 'unavailable' as const,
            reason: `http_${response.status}`,
            windowHours,
            queriedAt: new Date().toISOString(),
          };
        }
        const json: unknown = await response.json();
        if (!isSlaPayload(json)) {
          return {
            available: false as const,
            source: 'unavailable' as const,
            reason: 'invalid_payload',
            windowHours,
            queriedAt: new Date().toISOString(),
          };
        }
        return json;
      })
      .then((payload) => {
        if (!controller.signal.aborted) {
          setData(payload);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setData({
            available: false,
            source: 'unavailable',
            reason: 'network_error',
            windowHours,
            queriedAt: new Date().toISOString(),
          });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      });

    return () => controller.abort();
  }, [resolvedBase, resolvedToken, windowHours, reloadTick]);

  const fmtInt = (n: number) => new Intl.NumberFormat(intlLocale).format(n);
  const fmtPct = (n: number) =>
    `${new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(n)}%`;

  const triggerRefresh = () => setReloadTick((n) => n + 1);

  const p95WithinSla =
    data?.available && data.p95LatencyMs !== null ? data.p95LatencyMs < SLA_DEADLINE_MS : true;

  return (
    <Card
      className={cn('flex min-w-0 flex-col gap-4 p-4 sm:p-5', className)}
      aria-label={copy.title}
    >
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/75 pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/80 bg-surface-sunken text-accent-text"
          >
            <Database className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col">
            <h2 className="truncate text-[15px] leading-snug font-semibold tracking-[-0.018em] text-text">
              {copy.title}
            </h2>
            <p className="truncate text-[12px] text-text-muted">
              {copy.subtitle(data?.windowHours ?? windowHours)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="accent" className="font-code text-[11px] font-semibold">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
            <span>{copy.poweredBy}</span>
          </Badge>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={triggerRefresh}
            disabled={loading || refreshing}
            aria-label={copy.refresh}
            className="min-h-11 px-3"
          >
            <RefreshCw
              className={cn(
                'size-3.5 shrink-0',
                refreshing && 'animate-spin motion-reduce:animate-none',
              )}
              aria-hidden="true"
            />
            <span className="hidden sm:inline">{copy.refresh}</span>
          </Button>
        </div>
      </div>

      {/* Loading state */}
      {loading && (
        <div
          role="status"
          aria-live="polite"
          className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        >
          <span className="sr-only">{copy.loading}</span>
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-[74px] rounded-xl border border-border/70 bg-surface-sunken/70 animate-pulse motion-reduce:animate-none"
            />
          ))}
        </div>
      )}

      {/* Honest unavailable state — never fabricates metrics */}
      {!loading && (!data || !data.available) && (
        <div
          role="status"
          className="flex flex-col items-start justify-between gap-3 rounded-xl border border-border/80 bg-surface-sunken/60 p-4 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-changed/30 bg-changed-tint text-changed-text"
            >
              <AlertTriangle className="size-4" />
            </span>
            <div className="flex flex-col gap-0.5">
              <p className="text-[13.5px] font-semibold text-text">{copy.unavailableTitle}</p>
              <p className="text-[12.5px] text-text-muted">{copy.unavailableHint}</p>
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={triggerRefresh}
            className="min-h-11 shrink-0 px-3.5"
          >
            {copy.retry}
          </Button>
        </div>
      )}

      {/* Empty state when ClickHouse is online with 0 rows in window */}
      {!loading && data?.available && data.totalTriaged === 0 && data.agentStats.length === 0 && (
        <div className="flex flex-col gap-1 rounded-xl border border-border/75 bg-surface-sunken/50 px-4 py-5 text-center">
          <p className="text-[13.5px] font-semibold text-text">{copy.emptyTitle}</p>
          <p className="text-[12.5px] text-text-muted">{copy.emptyHint}</p>
        </div>
      )}

      {/* Populated ClickHouse observability metrics */}
      {!loading && data?.available && (data.totalTriaged > 0 || data.agentStats.length > 0) && (
        <div className="flex min-w-0 flex-col gap-4">
          {/* 4-metric SLA strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {/* p50 */}
            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border/80 bg-surface-sunken/55 p-3">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-text-muted">
                <Clock className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
                <span className="truncate">{copy.p50Label}</span>
              </span>
              <span className="font-code text-[22px] leading-none font-semibold tracking-[-0.03em] text-text tabular-nums">
                {formatLatency(data.p50LatencyMs, intlLocale, copy.noDataValue)}
              </span>
            </div>

            {/* p95 + <60s SLA check */}
            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border/80 bg-surface-sunken/55 p-3">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-text-muted">
                <Clock className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
                <span className="truncate">{copy.p95Label}</span>
              </span>
              <div className="flex flex-wrap items-baseline justify-between gap-1.5">
                <span className="font-code text-[22px] leading-none font-semibold tracking-[-0.03em] text-text tabular-nums">
                  {formatLatency(data.p95LatencyMs, intlLocale, copy.noDataValue)}
                </span>
                {data.p95LatencyMs !== null && (
                  <Badge
                    variant={p95WithinSla ? 'success' : 'changed'}
                    className="font-code text-[10.5px] font-semibold"
                  >
                    {p95WithinSla ? (
                      <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                    )}
                    <span>{p95WithinSla ? copy.slaTargetOk : copy.slaTargetBreached}</span>
                  </Badge>
                )}
              </div>
            </div>

            {/* % within SLA */}
            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border/80 bg-surface-sunken/55 p-3">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-text-muted">
                <ShieldCheck className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                <span className="truncate">{copy.withinSlaLabel}</span>
              </span>
              <div className="flex flex-wrap items-baseline justify-between gap-1.5">
                <span
                  className={cn(
                    'font-code text-[22px] leading-none font-semibold tracking-[-0.03em] tabular-nums',
                    data.deadlineMissedCount === 0 ? 'text-success' : 'text-changed-text',
                  )}
                >
                  {data.totalTriaged > 0 ? fmtPct(data.withinSlaPct) : copy.noDataValue}
                </span>
                <span className="font-code text-[11px] font-medium text-text-muted tabular-nums">
                  {copy.missedSuffix(data.deadlineMissedCount)}
                </span>
              </div>
            </div>

            {/* Total triaged + decidedBy split */}
            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border/80 bg-surface-sunken/55 p-3">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-text-muted">
                <Cpu className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
                <span className="truncate">{copy.triagedLabel}</span>
              </span>
              <div className="flex flex-wrap items-baseline justify-between gap-1.5">
                <span className="font-code text-[22px] leading-none font-semibold tracking-[-0.03em] text-text tabular-nums">
                  {fmtInt(data.totalTriaged)}
                </span>
                <span className="truncate font-code text-[10.5px] text-text-muted tabular-nums">
                  {copy.sourceRules} {fmtInt(data.byDecidedBy.rules)} · {copy.sourceModel}{' '}
                  {fmtInt(data.byDecidedBy.model)} · {copy.sourceFailsafe}{' '}
                  {fmtInt(data.byDecidedBy.failsafe)}
                </span>
              </div>
            </div>
          </div>

          {/* Decision breakdown bar */}
          {data.totalTriaged > 0 && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className="font-medium text-text-muted">{copy.breakdownHeading}</span>
                <div className="flex flex-wrap items-center gap-3 font-code text-[11px] text-text-muted tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-success" />
                    <span>
                      {copy.decisionAutonomous}: {fmtInt(data.byDecision.autonomous)}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-changed" />
                    <span>
                      {copy.decisionAuditor}: {fmtInt(data.byDecision.auditor_approval)}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
                    <span>
                      {copy.decisionEscalated}: {fmtInt(data.byDecision.human_escalation)}
                    </span>
                  </span>
                </div>
              </div>

              <div
                role="img"
                aria-label={`${copy.decisionAutonomous} ${data.byDecision.autonomous}, ${copy.decisionAuditor} ${data.byDecision.auditor_approval}, ${copy.decisionEscalated} ${data.byDecision.human_escalation}`}
                className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-sunken"
              >
                {data.byDecision.autonomous > 0 && (
                  <div
                    className="h-full bg-success transition-all duration-200"
                    style={{
                      width: `${(data.byDecision.autonomous / data.totalTriaged) * 100}%`,
                    }}
                  />
                )}
                {data.byDecision.auditor_approval > 0 && (
                  <div
                    className="h-full bg-changed transition-all duration-200"
                    style={{
                      width: `${(data.byDecision.auditor_approval / data.totalTriaged) * 100}%`,
                    }}
                  />
                )}
                {data.byDecision.human_escalation > 0 && (
                  <div
                    className="h-full bg-accent transition-all duration-200"
                    style={{
                      width: `${(data.byDecision.human_escalation / data.totalTriaged) * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>
          )}

          {/* Per-agent latency & run chips */}
          {data.agentStats.length > 0 && (
            <div className="flex flex-col gap-2 border-t border-border/70 pt-3">
              <span className="text-[12px] font-medium text-text-muted">{copy.agentsHeading}</span>
              <ul className="flex flex-wrap items-center gap-2">
                {data.agentStats.map((stat) => (
                  <li
                    key={stat.agentId}
                    className="inline-flex items-center gap-2 rounded-xl border border-border/80 bg-surface-sunken/60 px-2.5 py-1.5 text-[11.5px]"
                  >
                    <span
                      aria-hidden="true"
                      style={agentFillStyle(stat.agentId)}
                      className="size-2 shrink-0 rounded-full"
                    />
                    <span className="font-code font-semibold text-text">
                      {agentCode(stat.agentId)}
                    </span>
                    <span className="sr-only">{agentName(stat.agentId)}</span>
                    <span className="font-code text-text-muted tabular-nums">
                      {copy.runsShort(stat.runCount)}
                    </span>
                    <span className="font-code text-text tabular-nums">
                      {formatLatency(stat.p95LatencyMs, intlLocale, copy.noDataValue)}
                    </span>
                    {stat.errorCount > 0 && (
                      <Badge variant="changed" className="px-1.5 py-0 font-code text-[10px]">
                        {copy.errorsShort(stat.errorCount)}
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
