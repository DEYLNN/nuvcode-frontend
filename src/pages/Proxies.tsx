import { useMemo, useRef, useState, useEffect } from 'react'
import {
  listProxies, createProxies, deleteProxy, deleteProxies, updateProxy, testProxy, parseProxyLines,
} from '../api/proxies'
import type { ProxyEntry, ParsedProxy, ProxyScheme } from '../api/proxies'
import { useAsync } from '../hooks/useAsync'
import { Loading } from '../components/Loading'
import { ErrorBox } from '../components/ErrorBox'
import Modal from '../components/Modal'

type Filter = 'all' | ProxyScheme

function maskPassword(pw: string): string {
  return pw ? `${pw.slice(0, 2)}${'*'.repeat(4)}` : ''
}

/**
 * Backend timestamps are naive UTC strings ("2026-12-07T04:22:52") — the same
 * format every other table uses. `new Date("...")` parses that as *local* time,
 * so a fresh check would read "7h ago" on a UTC+7 browser. Treat anything
 * without a timezone designator as UTC.
 */
function parseTs(iso: string): number {
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/.test(iso)
  return new Date(hasTz ? iso : `${iso}Z`).getTime()
}

function relTime(iso: string | null): string {
  if (!iso) return 'never'
  const diff = Date.now() - parseTs(iso)
  // Small clock skew between box and browser should not render "-1m ago".
  if (diff < 60_000) return 'just now'
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export default function Proxies() {
  const { data, loading, error, refetch } = useAsync(listProxies, [])
  const [rows, setRows] = useState<ProxyEntry[] | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [open, setOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  // Mirror the store into local state so test/toggle/delete never flash the
  // full-page loader (the shared useAsync flips `loading` on every refetch).
  useEffect(() => {
    if (data) setRows(data)
  }, [data])

  const refresh = async () => {
    const next = await listProxies()
    setRows(next)
  }

  const notify = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast(null), 2400)
  }

  const items = useMemo(() => rows ?? [], [rows])

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items.filter(p => {
      if (filter !== 'all' && !(filter === 'socks5' ? p.scheme.startsWith('socks') : p.scheme === filter)) return false
      if (!q) return true
      return `${p.host} ${p.city} ${p.country} ${p.scheme} ${p.username}`.toLowerCase().includes(q)
    })
  }, [items, search, filter])

  const stats = useMemo(() => {
    const active = items.filter(p => p.is_active).length
    const latencies = items.map(p => p.latency_ms).filter((n): n is number => n !== null)
    const avg = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0
    const failing = items.filter(p => p.latency_ms !== null && p.success_rate < 90).length
    return { total: items.length, active, avg, failing }
  }, [items])

  // Drop ids that no longer exist after a delete/refetch.
  useEffect(() => {
    setSelected(prev => {
      if (prev.size === 0) return prev
      const live = new Set(items.map(p => p.id))
      const next = new Set([...prev].filter(id => live.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [items])

  const allVisibleSelected = visible.length > 0 && visible.every(p => selected.has(p.id))

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllVisible = () => {
    setSelected(prev => {
      if (allVisibleSelected) {
        const next = new Set(prev)
        visible.forEach(p => next.delete(p.id))
        return next
      }
      const next = new Set(prev)
      visible.forEach(p => next.add(p.id))
      return next
    })
  }

  const handleDeleteSelected = async () => {
    const ids = [...selected]
    if (ids.length === 0) return
    if (!confirm(`Delete ${ids.length} selected prox${ids.length > 1 ? 'ies' : 'y'}?`)) return
    const res = await deleteProxies(ids)
    setSelected(new Set())
    await refresh()
    notify(`${res.deleted} deleted`)
  }

  const handleTest = async (id: string) => {
    setBusyId(id)
    try {
      const row = await testProxy(id)
      notify(row.latency_ms !== null ? `${row.host} — ${row.latency_ms}ms` : `${row.host} unreachable`)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'test failed')
    } finally {
      setBusyId(null)
      await refresh()
    }
  }

  const handleToggle = async (p: ProxyEntry) => {
    await updateProxy(p.id, { is_active: !p.is_active })
    await refresh()
  }

  const handleDelete = async (p: ProxyEntry) => {
    if (!confirm(`Delete proxy ${p.host}:${p.port}?`)) return
    await deleteProxy(p.id)
    await refresh()
    notify('Proxy removed')
  }

  const handleSaved = (count: number) => {
    setOpen(false)
    void refresh()
    notify(`${count} prox${count > 1 ? 'ies' : 'y'} added`)
  }

  if (loading && !rows) return <Loading />
  if (error && !rows) return <ErrorBox message={error} onRetry={refetch} />

  return (
    <div className="relative">
      <div className="space-y-5">
        {/* header */}
        <div>
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <h1 className="heading-brutal text-3xl tracking-tight">PROXIES</h1>
              <p className="text-sm font-medium text-subtext">
                {stats.total} proxies · {stats.active} active
                {stats.failing > 0 && <> · {stats.failing} failing</>}
              </p>
            </div>
            <button onClick={() => setOpen(true)}
              className="brutal-btn bg-[#ff3d81] text-on-accent px-3 sm:px-4 py-2 text-sm font-bold whitespace-nowrap">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                <path d="M12 6v12M6 12h12" />
              </svg>
              <span className="hidden sm:inline">Add Proxy</span>
            </button>
          </div>

          {/* stats */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
            <StatTile label="Total" value={String(stats.total)} />
            <StatTile label="Active" value={String(stats.active)} suffix={`/ ${stats.total}`} />
            <StatTile label="Avg latency" value={String(stats.avg)} suffix="ms" />
            <StatTile label="Failing" value={String(stats.failing)} tone={stats.failing > 0 ? 'danger' : undefined} />
          </div>

          {/* toolbar */}
          <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
            <input type="text" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search host, country, user..."
              className="flex-1 px-4 py-2.5 border-2 border-line rounded-lg font-mono text-sm bg-surface placeholder:text-subtext/70 focus:outline-none focus:ring-2 focus:ring-primary transition-all" />
            <div className="flex gap-1.5">
              {(['all', 'http', 'https', 'socks5'] as Filter[]).map(f => (
                <button key={f} onClick={() => setFilter(f)}
                  className={`brutal-btn px-3 py-2 text-xs font-bold uppercase tracking-wide ${
                    filter === f ? 'bg-ink text-canvas' : 'bg-surface text-ink'
                  }`}>
                  {f}
                </button>
              ))}
              <button onClick={toggleSelectAllVisible} disabled={visible.length === 0}
                className="brutal-btn bg-surface text-ink px-3 py-2 text-xs font-bold uppercase tracking-wide disabled:opacity-40">
                {allVisibleSelected ? 'Deselect all' : 'Select all'}
              </button>
            </div>
          </div>
        </div>

        {/* selection bar */}
        {selected.size > 0 && (
          <div className="panel-brutal px-4 py-2.5 flex items-center gap-2.5 flex-wrap">
            <span className="mono-brutal text-xs font-bold">{selected.size} selected</span>
            <button onClick={() => setSelected(new Set())}
              className="brutal-btn bg-surface text-ink px-3 py-1.5 text-xs font-bold">Clear</button>
            <button onClick={handleDeleteSelected}
              className="brutal-btn bg-[#ff6b5e] text-white px-3 py-1.5 text-xs font-bold ml-auto">
              Delete selected
            </button>
          </div>
        )}

        {/* grid */}
        {visible.length === 0 ? (
          <div className="panel-brutal p-12 text-center text-sm font-mono text-subtext">
            {items.length === 0 ? 'No proxies yet — add your first one.' : 'No proxies match this filter.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {visible.map(p => (
              <ProxyCard
                key={p.id}
                proxy={p}
                busy={busyId === p.id}
                selected={selected.has(p.id)}
                onSelect={() => toggleSelect(p.id)}
                onTest={() => handleTest(p.id)}
                onToggle={() => handleToggle(p)}
                onDelete={() => handleDelete(p)}
              />
            ))}
          </div>
        )}
      </div>

      {open && (
        <AddProxyModal
          existing={items}
          onClose={() => setOpen(false)}
          onSaved={handleSaved}
        />
      )}

      {toast && (
        <div className="fixed left-1/2 bottom-5 -translate-x-1/2 z-[60] bg-ink text-canvas border-2 border-line rounded-lg px-4 py-2 font-mono text-xs shadow-[4px_4px_0_0_var(--shadow)]">
          {toast}
        </div>
      )}
    </div>
  )
}

function StatTile({ label, value, suffix, tone }: {
  label: string
  value: string
  suffix?: string
  tone?: 'danger'
}) {
  return (
    <div className="panel-brutal px-3.5 py-2.5">
      <div className="mono-brutal text-[10px] uppercase tracking-widest text-subtext">{label}</div>
      <div className={`heading-brutal text-2xl leading-tight ${tone === 'danger' ? 'text-danger-text' : 'text-ink'}`}>
        {value}
        {suffix && <span className="font-[Space_Grotesk] text-[11px] font-bold tracking-normal text-subtext ml-1">{suffix}</span>}
      </div>
    </div>
  )
}

function ProxyCard({ proxy: p, busy, selected, onSelect, onTest, onToggle, onDelete }: {
  proxy: ProxyEntry
  busy: boolean
  selected: boolean
  onSelect: () => void
  onTest: () => void
  onToggle: () => void
  onDelete: () => void
}) {
  const unchecked = p.latency_ms === null && p.success_rate === 0
  const degraded = p.success_rate > 0 && p.success_rate < 90
  const down = p.latency_ms === null && p.success_rate > 0
  const status = !p.is_active ? 'off' : unchecked ? 'new' : down ? 'down' : degraded ? 'degraded' : 'live'
  const dotCls = { live: 'bg-[#3ddc97]', degraded: 'bg-[#ffd23f]', down: 'bg-[#ff6b5e]', off: 'bg-muted', new: 'bg-muted' }[status]
  const cardCls = `brutal-card p-4 relative group ${!p.is_active ? 'opacity-60' : ''} ${
    selected ? 'outline outline-[3px] outline-[#ff3d81]' : ''
  }`

  return (
    <div className={cardCls}>
      <button onClick={onSelect} aria-pressed={selected} title={selected ? 'Deselect' : 'Select'}
        className={`absolute -top-2 -left-2 z-10 w-5 h-5 rounded-md border-2 border-line flex items-center justify-center text-[11px] font-bold leading-none transition-colors ${
          selected ? 'bg-[#3ddc97] text-ink' : 'bg-surface text-transparent hover:text-subtext'
        }`}>
        ✓
      </button>
      <button onClick={onDelete} title="Delete"
        className="absolute -top-2 -right-2 z-10 w-5 h-5 rounded-full bg-[#ff6b5e] hover:bg-[#ff6b5e]/80 flex items-center justify-center text-[11px] text-white border-2 border-line opacity-0 group-hover:opacity-100 transition-opacity">
        ×
      </button>

      <div className="flex items-center justify-between gap-2 mb-2">
        <span className={`mono-brutal text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 border-2 border-line rounded ${
          p.scheme === 'http' ? 'bg-[#c8a2ff] text-ink'
            : p.scheme === 'https' ? 'bg-[#3ddc97] text-ink'
            : 'bg-[#ffd23f] text-ink'
        }`}>{p.scheme}</span>
        <span className="mono-brutal text-[10px] text-subtext flex items-center gap-1.5">
          <span className={`w-2 h-2 rounded-full border border-line ${dotCls}`} />
          {status}
        </span>
      </div>

      <div className="mono-brutal text-sm font-bold text-ink break-all leading-snug">
        {p.host}:{p.port}
      </div>
      <div className="mono-brutal text-[10px] text-subtext mt-0.5 truncate">
        {p.username ? `${p.username} : ${maskPassword(p.password)}` : 'no auth'}
      </div>

      <div className="flex items-center gap-1.5 mt-2 mono-brutal text-[10px] text-subtext">
        {p.country && (
          <span className="px-1 border border-line rounded bg-muted text-ink font-bold">{p.country}</span>
        )}
        <span className="truncate">{p.city || (unchecked ? 'unverified' : 'geo unknown')}</span>
        <span>·</span>
        <span>{p.latency_ms === null ? '—' : `${p.latency_ms}ms`}</span>
      </div>

      <div className="mt-2.5 h-1.5 border border-line rounded-full bg-muted overflow-hidden">
        <div
          className={`h-full ${down ? 'bg-[#ff6b5e]' : degraded ? 'bg-[#ffd23f]' : 'bg-[#3ddc97]'}`}
          style={{ width: `${Math.min(100, p.success_rate)}%` }}
        />
      </div>

      <div className="mt-2.5 pt-2.5 border-t-2 border-dashed border-line/40 flex items-center justify-between gap-2">
        <span className="mono-brutal text-[10px] text-subtext truncate">
          {p.success_rate}% · used by {p.used_by} · {relTime(p.last_checked_at)}
        </span>
        <div className="flex gap-1.5 shrink-0">
          <button onClick={onTest} disabled={busy} title="Test now"
            className="brutal-btn bg-surface px-1.5 py-1 disabled:opacity-50">
            {busy ? (
              <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            ) : (
              <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                <path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" />
              </svg>
            )}
          </button>
          <button onClick={onToggle} title={p.is_active ? 'Disable' : 'Enable'}
            className="brutal-btn bg-surface px-1.5 py-1">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
              {p.is_active
                ? <><path d="M18 12a6 6 0 01-6 6H8a6 6 0 010-12h1" /><circle cx="16" cy="12" r="2" /></>
                : <><path d="M9 12l2 2 4-4" /><circle cx="12" cy="12" r="9" /></>}
            </svg>
          </button>
        </div>
      </div>
    </div>
  )
}

function AddProxyModal({ existing, onClose, onSaved }: {
  existing: ProxyEntry[]
  onClose: () => void
  onSaved: (count: number) => void
}) {
  const [tab, setTab] = useState<'paste' | 'file'>('paste')
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [fileLines, setFileLines] = useState(0)
  const [hot, setHot] = useState(false)
  const [saving, setSaving] = useState(false)
  const fileInput = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (tab === 'paste') fileInput.current?.blur()
  }, [tab])

  const parsed: ParsedProxy[] = useMemo(() => parseProxyLines(text, existing), [text, existing])
  const counts = useMemo(() => ({
    ok: parsed.filter(p => p.status === 'new').length,
    dup: parsed.filter(p => p.status === 'dup').length,
    bad: parsed.filter(p => p.status === 'invalid').length,
  }), [parsed])

  const readFile = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      const content = String(reader.result ?? '')
      setText(content)
      setFileName(file.name)
      setFileLines(content.split(/\r?\n/).filter(l => l.trim()).length)
      setTab('file')
    }
    reader.readAsText(file)
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setHot(false)
    const file = e.dataTransfer.files?.[0]
    if (file) readFile(file)
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const res = await createProxies(parsed)
      onSaved(res.added)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={true} onClose={onClose} maxWidth="max-w-xl">
      <div className="space-y-4">
        <div className="flex items-center gap-3 pb-3 border-b-2 border-line">
          <div className="w-8 h-8 rounded-lg bg-[#c8a2ff] border-2 border-line flex items-center justify-center">
            <svg className="w-4 h-4 text-ink" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
              <path d="M12 6v12M6 12h12" />
            </svg>
          </div>
          <div>
            <h2 className="text-sm font-bold text-ink">Add Proxies</h2>
            <p className="text-[10px] mono-brutal text-subtext">bulk import — one proxy per line</p>
          </div>
        </div>

        <div className="flex border-2 border-line rounded-lg overflow-hidden">
          <button onClick={() => setTab('paste')}
            className={`flex-1 flex items-center justify-center gap-2 py-2 text-xs font-bold ${tab === 'paste' ? 'bg-ink text-canvas' : 'bg-surface text-subtext'}`}>
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path d="M9 4h6v3H9zM7 4h2v3h6V4h2a2 2 0 012 2v14H5V6a2 2 0 012-2z" />
            </svg>
            Paste lines
          </button>
          <button onClick={() => setTab('file')}
            className={`flex-1 flex items-center justify-center gap-2 py-2 text-xs font-bold border-l-2 border-line ${tab === 'file' ? 'bg-ink text-canvas' : 'bg-surface text-subtext'}`}>
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path d="M12 16V4m0 0l-4 4m4-4l4 4" /><path d="M4 16v3a2 2 0 002 2h12a2 2 0 002-2v-3" />
            </svg>
            Upload .txt
          </button>
        </div>

        {tab === 'paste' ? (
          <>
            <textarea value={text} onChange={e => setText(e.target.value)} spellCheck={false}
              placeholder={'http://user:pass@1.2.3.4:8080\nsocks5://5.6.7.8:1080\n9.10.11.12:3128\n13.14.15.16:8080:user:pass'}
              className="w-full min-h-[108px] px-3 py-2.5 border-2 border-line rounded-lg bg-canvas font-mono text-[11px] leading-relaxed resize-y focus:outline-none focus:ring-2 focus:ring-primary" />
            <div className="flex gap-2 mt-2 p-2.5 border-2 border-dashed border-line/40 rounded-lg bg-muted">
              <svg className="w-3.5 h-3.5 shrink-0 mt-0.5 text-subtext" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="9" /><path d="M12 8h.01M11 12h1v4h1" />
              </svg>
              <div className="mono-brutal text-[10px] text-subtext leading-relaxed">
                Formats: <code className="bg-surface border border-line/40 rounded px-1">host:port</code> ·{' '}
                <code className="bg-surface border border-line/40 rounded px-1">host:port:user:pass</code> ·{' '}
                <code className="bg-surface border border-line/40 rounded px-1">scheme://user:pass@host:port</code>.
                Default scheme is <b>http</b>; use <b>https://</b> for TLS-to-proxy endpoints and
                <b> socks5h://</b> when the proxy should resolve DNS.
                Duplicates and blank lines are skipped.
              </div>
            </div>
          </>
        ) : (
          <>
            <div
              onDragOver={e => { e.preventDefault(); setHot(true) }}
              onDragLeave={() => setHot(false)}
              onDrop={handleDrop}
              onClick={() => fileInput.current?.click()}
              className={`border-2 border-dashed border-line rounded-xl px-4 py-7 text-center cursor-pointer transition-colors ${hot ? 'bg-muted' : 'bg-canvas hover:bg-muted'}`}>
              <svg className="w-6 h-6 mx-auto mb-1.5" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24">
                <path d="M12 16V4m0 0l-4 4m4-4l4 4" /><path d="M4 16v3a2 2 0 002 2h12a2 2 0 002-2v-3" />
              </svg>
              <b className="text-sm block">Drop a .txt file here</b>
              <span className="mono-brutal text-[10px] text-subtext">or click to browse — one proxy per line</span>
              <input ref={fileInput} type="file" accept=".txt,text/plain" className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) readFile(f) }} />
            </div>
            <div className="flex gap-2 mt-2 p-2.5 border-2 border-dashed border-line/40 rounded-lg bg-muted">
              <div className="mono-brutal text-[10px] text-subtext">
                {fileName ? `${fileName} · ${fileLines} lines read` : 'Nothing loaded yet — the file is read locally, then parsed below.'}
              </div>
            </div>
          </>
        )}

        {/* parse summary */}
        <div className="flex items-center gap-2 flex-wrap mono-brutal text-[10px]">
          <span className="border-2 border-line rounded-full px-2 py-0.5 font-bold bg-muted">{parsed.length} lines</span>
          {counts.ok > 0 && <span className="border-2 border-line rounded-full px-2 py-0.5 font-bold bg-[#3ddc97] text-ink">{counts.ok} valid</span>}
          {counts.dup > 0 && <span className="border-2 border-line rounded-full px-2 py-0.5 font-bold bg-[#ffd23f] text-ink">{counts.dup} duplicate</span>}
          {counts.bad > 0 && <span className="border-2 border-line rounded-full px-2 py-0.5 font-bold bg-[#ff6b5e] text-white">{counts.bad} invalid</span>}
        </div>

        {parsed.length > 0 && (
          <div className="border-2 border-line rounded-lg overflow-hidden max-h-32 overflow-y-auto">
            {parsed.slice(0, 40).map((row, i) => (
              <div key={`${row.raw}-${i}`} className="flex items-center gap-2 px-2.5 py-1.5 mono-brutal text-[10px] border-t border-line/15 first:border-t-0">
                <span className={`px-1.5 py-0.5 border rounded text-[9px] font-bold uppercase ${
                  row.status === 'new' ? 'bg-[#3ddc97] border-line' :
                  row.status === 'dup' ? 'bg-[#ffd23f] border-line' : 'bg-[#ff6b5e] border-line text-white'
                }`}>{row.status}</span>
                <span className="flex-1 truncate">{row.raw}</span>
                {row.reason && <span className="text-subtext shrink-0">{row.reason}</span>}
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <span className="mr-auto mono-brutal text-[10px] text-subtext">
            {counts.ok > 0 ? `${counts.ok} ready to import` : 'Nothing parsed yet'}
          </span>
          <button onClick={onClose} className="brutal-btn bg-surface text-ink px-4 py-2 text-sm font-bold">Cancel</button>
          <button onClick={handleSave} disabled={counts.ok === 0 || saving}
            className="brutal-btn bg-[#ff3d81] text-on-accent px-5 py-2 text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed">
            {saving ? 'Saving...' : `Add ${counts.ok || ''} prox${counts.ok === 1 ? 'y' : 'ies'}`.trim()}
          </button>
        </div>
      </div>
    </Modal>
  )
}
