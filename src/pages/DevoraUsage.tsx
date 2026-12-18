import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { apiFetch } from '../api'

interface DevoraUsageSummary {
  attempts: number
  successes: number
  failures: number
  total_tokens: number
  distinct_routes: number
  avg_latency_ms: number
  avg_ttft_ms: number
}

interface DevoraModelUsage {
  route: string | null
  requested_model: string | null
  provider_id: string | null
  model_id: string | null
  attempts: number
  successes: number
  failures: number
  total_tokens: number
  avg_latency_ms: number
  avg_ttft_ms: number
  last_seen: string | null
}

interface DevoraRecentAttempt {
  id: string
  created_at: string
  provider_id: string | null
  model_id: string | null
  route: string | null
  requested_model: string | null
  workspace: string | null
  status: string | null
  status_code: number | null
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  latency_ms: number
  ttft_ms: number | null
  error_message: string | null
}

interface DevoraUsageData {
  summary: DevoraUsageSummary
  by_model: DevoraModelUsage[]
  recent: DevoraRecentAttempt[]
}

type Tab = 'routes' | 'attempts'

const ATTEMPTS_PAGE = 20

/** Live telemetry refresh cadence while the stream is running. */
const LIVE_POLL_MS = 3000

const numberFormat = new Intl.NumberFormat('en-US')
const clockFormat = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const stampFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function formatStamp(value: string | null) {
  if (!value) return '—'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : stampFormat.format(parsed)
}

function formatClock(value: string | null) {
  if (!value) return '—'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : clockFormat.format(parsed)
}

/** 1134 -> 1.1K, 1048576 -> 1M. */
function compactNumber(value: number) {
  if (!Number.isFinite(value) || value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return numberFormat.format(value)
}

function formatDuration(ms: number | null | undefined) {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—'
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms)}ms`
}

function successRate(successes: number, attempts: number) {
  if (!attempts) return 0
  return Math.round((successes / attempts) * 100)
}

/** Rate -> token colour, so every number of the same kind reads the same way. */
function rateColor(rate: number) {
  if (rate >= 95) return 'var(--success-text)'
  if (rate >= 70) return 'var(--warning-text)'
  return 'var(--danger-text)'
}

/**
 * Providers are always rendered by their id (`bjt`, `sop`, `pkt`, …), never a
 * display name — mixing "Bajingan"/"SophNet" with raw ids made the same column
 * read inconsistently. `provider_id` can arrive as `provider/model` on some
 * usage rows, so only the prefix before the slash is the provider.
 */
function providerLabel(id: string | null) {
  if (!id) return 'unknown'
  const slash = id.indexOf('/')
  return slash >= 0 ? id.slice(0, slash) : id
}

/** `bjt/ernie-5.5-flash-preview` -> `ernie-5.5-flash-preview`. */
function modelLabel(row: { provider_id: string | null; model_id: string | null }) {
  const raw = row.model_id ?? ''
  if (!raw) return row.provider_id ?? 'Unknown'
  const slash = raw.indexOf('/')
  return slash >= 0 ? raw.slice(slash + 1) : raw
}

/**
 * Routes are stored as `combos.name` = `<node>--<alias>` because that column is
 * globally UNIQUE while an alias is reusable across nodes. The client-facing id
 * is `<node>/<alias>` — the `--` form is an internal key, never a model id.
 */
function routeLabel(route: string | null) {
  if (!route) return 'Route not recorded'
  if (route.includes('/')) return route
  const sep = route.indexOf('--')
  if (sep > 0) return `${route.slice(0, sep)}/${route.slice(sep + 2)}`
  return route
}

function routeStorageName(route: string | null) {
  return route && route.includes('--') && !route.includes('/') ? route : undefined
}

function splitRoute(route: string | null, fallback: string | null) {
  const id = routeLabel(route ?? fallback)
  const slash = id.indexOf('/')
  if (slash < 0) return { node: null as string | null, alias: id }
  return { node: id.slice(0, slash), alias: id.slice(slash + 1) }
}

/* ── small building blocks ─────────────────────────────────────────── */

function NodeChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="shrink-0 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-primary-text">
      {children}
    </span>
  )
}

function ProviderChip({ id }: { id: string | null }) {
  return (
    <span className="shrink-0 rounded-md border border-line/20 bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-ink">
      {providerLabel(id)}
    </span>
  )
}

function Outcome({ status, code }: { status: string | null; code: number | null }) {
  const normalized = status?.toLowerCase()
  const ok = normalized === 'success' || normalized === 'streaming'
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] font-medium">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ok ? 'bg-success' : 'bg-danger'}`} />
      <span className={ok ? 'text-success-text' : 'text-danger-text'}>{code ?? (ok ? 'ok' : 'err')}</span>
    </span>
  )
}

/** Two-tone bar: green share = healthy traffic, red remainder = failed tiers. */
function HealthBar({ successes, failures }: { successes: number; failures: number }) {
  const total = successes + failures
  if (!total) return <div className="h-1.5 w-full rounded-full bg-muted" aria-hidden="true" />
  const pct = (successes / total) * 100
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-danger/35" role="img" aria-label={`${Math.round(pct)}% of attempts succeeded`}>
      <div className="h-full bg-success" style={{ width: `${pct}%` }} />
    </div>
  )
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-[0.08em] text-subtext">{label}</div>
      <div className="mt-0.5 truncate font-mono text-[13px] font-semibold tabular-nums" style={color ? { color } : undefined}>{value}</div>
    </div>
  )
}

/* ── page ──────────────────────────────────────────────────────────── */

export default function DevoraUsage() {
  const [data, setData] = useState<DevoraUsageData | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [syncedAt, setSyncedAt] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [onlyFailures, setOnlyFailures] = useState(false)
  const [tab, setTab] = useState<Tab>('routes')
  const [limit, setLimit] = useState(ATTEMPTS_PAGE)
  // Telemetry streams by default; the toggle only stops the polling loop, the
  // last payload stays on screen so pausing never blanks the page.
  const [live, setLive] = useState(true)

  // Realtime polling: every tick re-fetches in the background. `busyRef` is set
  // synchronously around each fetch so a slow backend can never stack
  // overlapping requests, and because it is a ref the interval effect below
  // never restarts mid-cycle. Pausing clears the timer (last payload stays on
  // screen); resuming restarts it so the next poll fires after one interval.
  const busyRef = useRef(false)

  const load = useCallback(async (refresh = false) => {
    if (busyRef.current) return
    busyRef.current = true
    if (refresh) setRefreshing(true)
    setError('')
    try {
      const response = await apiFetch('/usage/devora')
      if (!response.ok) throw new Error(`Could not load Devora usage (HTTP ${response.status})`)
      const result = await response.json() as DevoraUsageData
      if (!result?.summary || !Array.isArray(result.by_model) || !Array.isArray(result.recent)) {
        throw new Error('Devora usage response was incomplete')
      }
      setData(result)
      setSyncedAt(new Date().toISOString())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load Devora usage')
    } finally {
      busyRef.current = false
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => { void load(true) }, LIVE_POLL_MS)
    return () => window.clearInterval(timer)
  }, [live, load])

  const needle = query.trim().toLowerCase()

  const routes = useMemo(() => {
    const grouped = new Map<string, DevoraModelUsage[]>()
    for (const row of data?.by_model ?? []) {
      const key = JSON.stringify([row.route, row.requested_model])
      const bucket = grouped.get(key) ?? []
      bucket.push(row)
      grouped.set(key, bucket)
    }
    return [...grouped.values()]
      .map(rows => {
        const sorted = [...rows].sort((a, b) => b.total_tokens - a.total_tokens || b.attempts - a.attempts)
        return {
          route: sorted[0]?.route ?? null,
          requestedModel: sorted[0]?.requested_model ?? null,
          rows: sorted,
          attempts: sorted.reduce((sum, r) => sum + r.attempts, 0),
          successes: sorted.reduce((sum, r) => sum + r.successes, 0),
          failures: sorted.reduce((sum, r) => sum + r.failures, 0),
          tokens: sorted.reduce((sum, r) => sum + r.total_tokens, 0),
        }
      })
      .filter(group => !needle || `${group.route ?? ''} ${group.requestedModel ?? ''} ${group.rows.map(r => `${r.provider_id ?? ''} ${r.model_id ?? ''}`).join(' ')}`.toLowerCase().includes(needle))
      .sort((a, b) => b.tokens - a.tokens || (a.route ?? '').localeCompare(b.route ?? ''))
  }, [data, needle])

  const attempts = useMemo(() => {
    const rows = data?.recent ?? []
    const filtered = onlyFailures ? rows.filter(r => r.status?.toLowerCase() === 'error') : rows
    if (!needle) return filtered
    return filtered.filter(r => `${r.route ?? ''} ${r.requested_model ?? ''} ${r.provider_id ?? ''} ${r.model_id ?? ''}`.toLowerCase().includes(needle))
  }, [data, needle, onlyFailures])

  const visibleAttempts = attempts.slice(0, limit)
  const summary = data?.summary
  const rate = summary ? successRate(summary.successes, summary.attempts) : 0
  const filtering = Boolean(needle || onlyFailures)

  const resetFilters = () => { setQuery(''); setOnlyFailures(false) }

  return (
    <div className="pb-10">
      {/* ── Masthead: title, live counters and sync state share one band ── */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-subtext">
            <span className="text-primary-text">Devora</span>
            <span className="text-subtext/50">/</span>
            <span>Router telemetry</span>
          </div>
          <h1 className="mt-1.5 text-[26px] font-semibold leading-tight tracking-tight text-ink sm:text-[30px]">
            Where your custom models actually land
          </h1>
        </div>

        {/* Spans the row on mobile so the Live control stays on the right edge
            instead of hugging the left under the title. */}
        <div className="flex w-full items-center justify-between gap-3 lg:w-auto lg:justify-end">
          <div className="text-right">
            <div className="flex items-center justify-end gap-1.5 text-[10px] uppercase tracking-[0.1em] text-subtext">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  live
                    ? refreshing
                      ? 'bg-success-text animate-pulse'
                      : 'bg-success-text'
                    : 'bg-warning-text'
                }`}
                aria-hidden="true"
              />
              {live ? (refreshing ? 'Syncing' : 'Live') : 'Paused'}
            </div>
            <div className="font-mono text-[12px] tabular-nums text-ink">{syncedAt ? formatClock(syncedAt) : '—'}</div>
          </div>
          <button
            onClick={() => setLive(value => !value)}
            aria-pressed={!live}
            title={live ? 'Stop live telemetry' : 'Resume live telemetry'}
            className={`inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border px-4 text-[13px] font-semibold transition-colors ${
              live
                ? 'border-line/30 bg-surface text-ink hover:bg-muted'
                : 'border-warning/40 bg-warning/10 text-warning-text hover:bg-warning/15'
            }`}
          >
            {live ? (
              <>
                <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M7.2 4.8v10.4M12.8 4.8v10.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
                Pause
              </>
            ) : (
              <>
                <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M7 4.6v10.8a.6.6 0 0 0 .92.5l8.2-5.4a.6.6 0 0 0 0-1L7.92 4.1A.6.6 0 0 0 7 4.6Z" fill="currentColor" />
                </svg>
                Resume
              </>
            )}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger/5 px-4 py-3">
          <span className="text-[13px] text-ink">{error}</span>
          <button onClick={() => void load(true)} className="min-h-8 rounded-md border border-line/25 bg-surface px-3 text-xs font-semibold text-ink hover:bg-muted">Retry</button>
        </div>
      )}

      {/* ── Stat rail ── */}
      <section aria-label="Devora usage summary" className="mt-5 overflow-hidden rounded-xl border border-line/20 bg-surface">
        <div className="grid grid-cols-2 gap-px bg-line/15 md:grid-cols-3 xl:grid-cols-6">
          <div className="bg-surface px-5 py-4">
            <Stat label="Requests" value={compactNumber(summary?.attempts ?? 0)} />
            <div className="mt-1 text-[11px] text-subtext">{numberFormat.format(summary?.distinct_routes ?? 0)} routes live</div>
          </div>

          <div className="bg-surface px-5 py-4">
            <Stat label="Success rate" value={`${rate}%`} color={rateColor(rate)} />
            <div className="mt-1.5"><HealthBar successes={summary?.successes ?? 0} failures={summary?.failures ?? 0} /></div>
            <div className="mt-1 text-[11px] tabular-nums text-subtext">{compactNumber(summary?.successes ?? 0)} ok · {compactNumber(summary?.failures ?? 0)} failed</div>
          </div>

          <div className="bg-surface px-5 py-4">
            <Stat label="Tokens" value={compactNumber(summary?.total_tokens ?? 0)} />
            <div className="mt-1 text-[11px] tabular-nums text-subtext">{numberFormat.format(summary?.total_tokens ?? 0)} total</div>
          </div>

          <div className="bg-surface px-5 py-4">
            <Stat label="Avg latency" value={formatDuration(summary?.avg_latency_ms)} />
            <div className="mt-1 text-[11px] text-subtext">end to end</div>
          </div>

          <div className="bg-surface px-5 py-4">
            <Stat label="Avg TTFT" value={formatDuration(summary?.avg_ttft_ms)} />
            <div className="mt-1 text-[11px] text-subtext">first streamed token</div>
          </div>

          <div className="bg-surface px-5 py-4">
            <Stat label="Upstreams" value={compactNumber(data?.by_model.length ?? 0)} />
            <div className="mt-1 truncate text-[11px] text-subtext">{[...new Set((data?.by_model ?? []).map(r => providerLabel(r.provider_id)))].join(', ') || 'none yet'}</div>
          </div>
        </div>
      </section>

      {/* ── One continuous workspace: toolbar, tabs, content ── */}
      <section className="mt-5 overflow-hidden rounded-xl border border-line/20 bg-surface">
        <div className="flex flex-col gap-3 border-b border-line/15 px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="inline-flex rounded-lg bg-muted/60 p-1">
            {([['routes', 'Routes', routes.length], ['attempts', 'Attempts', attempts.length]] as const).map(([key, label, count]) => (
              <button
                key={key}
                onClick={() => setTab(key as Tab)}
                aria-pressed={tab === key}
                className={`rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${tab === key ? 'bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]' : 'text-subtext hover:text-ink'}`}
              >
                {label}
                <span className="ml-1.5 font-mono text-[11px] tabular-nums opacity-70">{count}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
              <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtext" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="8.8" cy="8.8" r="5.8" stroke="currentColor" strokeWidth="1.5" />
                <path d="m13.2 13.2 4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <input
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Filter by route, model or provider"
                aria-label="Filter Devora routes and attempts"
                className="h-9 w-full rounded-lg border border-line/25 bg-canvas pl-9 pr-3 text-[13px] text-ink placeholder:text-subtext/80 focus:border-primary/50 focus:outline-none focus:ring-2 focus:ring-primary/25"
              />
            </div>

            <button
              onClick={() => setOnlyFailures(value => !value)}
              aria-pressed={onlyFailures}
              className={`h-9 shrink-0 rounded-lg border px-3 text-[12px] font-semibold transition-colors ${onlyFailures ? 'border-danger/40 bg-danger/10 text-danger-text' : 'border-line/25 bg-surface text-ink hover:bg-muted'}`}
            >
              Failed only
            </button>

            {filtering && (
              <button onClick={resetFilters} className="h-9 shrink-0 rounded-lg px-2.5 text-[12px] font-medium text-subtext hover:bg-muted hover:text-ink">Clear</button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="px-6 py-16 text-center text-sm text-subtext">Loading Devora telemetry…</div>
        ) : tab === 'routes' ? (
          routes.length === 0 ? (
            <EmptyState filtered={filtering} title="No Devora traffic yet" body="Routes appear here once your client calls a <node>/<alias> model id." />
          ) : (
            <div className="divide-y divide-line/15">
              {routes.map(group => {
                const groupRate = successRate(group.successes, group.attempts)
                const { node, alias } = splitRoute(group.route, group.requestedModel)
                return (
                  <article key={`${group.route ?? 'legacy'}:${group.requestedModel ?? 'unknown'}`} className="px-4 py-4 transition-colors hover:bg-muted/25 sm:px-5">
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {node && <NodeChip>{node}</NodeChip>}
                          <h3 className="min-w-0 break-all font-mono text-[15px] font-semibold leading-tight text-ink">{alias}</h3>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-subtext">
                          <span>{compactNumber(group.attempts)} attempts</span>
                          <span className="text-subtext/50">·</span>
                          <span className="text-success-text">{compactNumber(group.successes)} ok</span>
                          {group.failures > 0 && (
                            <>
                              <span className="text-subtext/50">·</span>
                              <span className="text-danger-text">{compactNumber(group.failures)} failed</span>
                            </>
                          )}
                          <span className="text-subtext/50">·</span>
                          <span>{compactNumber(group.tokens)} tokens</span>
                          {routeStorageName(group.route) && (
                            <span className="font-mono text-[10px] text-subtext/60" title="Internal combos.name (node--alias)">#{group.route}</span>
                          )}
                        </div>
                      </div>

                      {/* Full width on mobile: when this block wraps below the
                          identity, it must still span the row so the health
                          percentage stays on the right edge instead of drifting
                          back to the left. */}
                      <div className="flex w-full items-center gap-4 sm:w-auto">
                        <div className="min-w-0 flex-1 sm:w-36 sm:flex-none">
                          <HealthBar successes={group.successes} failures={group.failures} />
                          <div className="mt-1 text-right text-[10px] text-subtext">
                            {formatDuration(group.rows[0]?.avg_latency_ms)} · TTFT {formatDuration(group.rows[0]?.avg_ttft_ms)}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-[19px] font-semibold leading-none tabular-nums" style={{ color: rateColor(groupRate) }}>{groupRate}%</div>
                          <div className="mt-1 text-[10px] uppercase tracking-[0.08em] text-subtext">healthy</div>
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2">
                      {group.rows.map((row, index) => {
                        const rowRate = successRate(row.successes, row.attempts)
                        return (
                          <div
                            key={`${row.provider_id ?? 'x'}:${row.model_id ?? 'x'}:${index}`}
                            className="flex min-w-[220px] flex-1 items-center gap-2.5 rounded-lg border border-line/15 bg-canvas/60 px-3 py-2"
                            title={`Last seen ${formatStamp(row.last_seen)}`}
                          >
                            <ProviderChip id={row.provider_id} />
                            <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink">{modelLabel(row)}</code>
                            <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums" style={{ color: rateColor(rowRate) }}>{rowRate}%</span>
                          </div>
                        )
                      })}
                    </div>
                  </article>
                )
              })}
            </div>
          )
        ) : attempts.length === 0 ? (
          <EmptyState filtered={filtering} title="No attempts recorded" body={onlyFailures ? 'Nothing failed in the captured window.' : 'Attempts appear here as soon as Devora routes are called.'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-max min-w-full border-collapse text-left">
              <thead>
                <tr className="text-[10px] uppercase tracking-[0.09em] text-subtext">
                  <th className="whitespace-nowrap border-b border-line/15 px-4 py-2.5 font-semibold">When</th>
                  <th className="whitespace-nowrap border-b border-line/15 px-4 py-2.5 font-semibold">Devora model</th>
                  <th className="whitespace-nowrap border-b border-line/15 px-4 py-2.5 font-semibold">Served by</th>
                  <th className="border-b border-line/15 px-4 py-2.5 text-right font-semibold">Latency</th>
                  <th className="border-b border-line/15 px-4 py-2.5 text-right font-semibold">TTFT</th>
                  <th className="border-b border-line/15 px-4 py-2.5 text-right font-semibold">Tokens</th>
                </tr>
              </thead>
              <tbody>
                {visibleAttempts.map(attempt => {
                  const failed = attempt.status?.toLowerCase() === 'error'
                  const { node, alias } = splitRoute(attempt.route, attempt.requested_model)
                  return (
                    <tr key={attempt.id} className="border-b border-line/10 align-middle transition-colors last:border-0 hover:bg-muted/30">
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] tabular-nums text-subtext" title={formatStamp(attempt.created_at)}>
                        {formatClock(attempt.created_at)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          {node && <NodeChip>{node}</NodeChip>}
                          <span className="font-mono text-[12px] font-medium text-ink">{alias}</span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex w-max items-center gap-2">
                          <Outcome status={attempt.status} code={attempt.status_code} />
                          <ProviderChip id={attempt.provider_id} />
                          <code className="whitespace-nowrap font-mono text-[11px] text-subtext">{modelLabel(attempt)}</code>
                        </div>
                        {failed && attempt.error_message && (
                          <div className="mt-1 truncate text-[10px] leading-snug text-danger-text/90" title={attempt.error_message}>{attempt.error_message}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-[11px] tabular-nums text-ink">{formatDuration(attempt.latency_ms)}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-[11px] tabular-nums text-subtext">{formatDuration(attempt.ttft_ms)}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-[11px] tabular-nums text-ink">
                        {compactNumber(attempt.total_tokens)}
                        {attempt.total_tokens > 0 && (
                          <span className="ml-1 text-[10px] text-subtext">{compactNumber(attempt.prompt_tokens)}→{compactNumber(attempt.completion_tokens)}</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>

            <div className="flex items-center justify-between gap-3 border-t border-line/15 px-4 py-3">
              <span className="text-[11px] tabular-nums text-subtext">Showing {visibleAttempts.length} of {attempts.length}</span>
              {attempts.length > visibleAttempts.length && (
                <button
                  onClick={() => setLimit(value => value + ATTEMPTS_PAGE)}
                  className="min-h-8 rounded-md border border-line/25 bg-surface px-3 text-[12px] font-semibold text-ink hover:bg-muted"
                >
                  Load {Math.min(ATTEMPTS_PAGE, attempts.length - visibleAttempts.length)} more
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

function EmptyState({ filtered, title, body }: { filtered: boolean; title: string; body: string }) {
  return (
    <div className="px-6 py-16 text-center">
      <h3 className="text-sm font-semibold text-ink">{filtered ? 'Nothing matches those filters' : title}</h3>
      <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-subtext">
        {filtered ? 'Broaden the filter or clear it to see the full picture.' : body}
      </p>
    </div>
  )
}
