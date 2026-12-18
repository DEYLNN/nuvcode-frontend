import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../api'

interface ComboRoute {
  id: string
  name: string
  strategy: string
  tiers: string[]
  is_active: boolean
  min_context: number
  workspace: string
  node: string | null
  alias: string | null
  use_backup: boolean
  created_at: string
  updated_at: string
}

interface ModelItem {
  id: string
  enabled: boolean
  context_length?: number | null
  owned_by?: string
}

type ModelCatalog = Record<string, ModelItem[]>
type Strategy = 'fallback' | 'balanced' | 'round_robin'
interface WorkspaceNode { node: string; route_count: number; created_at: string }

function ctxLabel(value?: number | null) {
  if (!value) return 'ctx unknown'
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M ctx`
  if (value >= 1000) return `${Math.round(value / 1000)}K ctx`
  return `${value} ctx`
}

function strategyLabel(value: string) {
  if (value === 'balanced') return 'Balanced'
  if (value === 'round_robin') return 'Round robin'
  return 'Fallback'
}

async function readJson<T>(response: Response, endpoint: string): Promise<T> {
  const contentType = response.headers.get('content-type') || 'unknown content type'
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new Error(`${endpoint} returned HTTP ${response.status} (${contentType}); expected JSON`)
  }
  const data = await response.json() as { error?: { message?: string }; message?: string }
  if (!response.ok) {
    throw new Error(`${endpoint} returned HTTP ${response.status}: ${data?.error?.message || data?.message || response.statusText}`)
  }
  return data as T
}

export default function DevoraWorkspace() {
  const [routes, setRoutes] = useState<ComboRoute[]>([])
  const [catalog, setCatalog] = useState<ModelCatalog>({})
  const [workspaceNodes, setWorkspaceNodes] = useState<WorkspaceNode[]>([])
  const [backupTiers, setBackupTiers] = useState<string[]>([])
  const [backupSearch, setBackupSearch] = useState('')
  const [backupSaving, setBackupSaving] = useState(false)
  const [creatingNode, setCreatingNode] = useState(false)
  const [nodeDraft, setNodeDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [selectedNode, setSelectedNode] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ComboRoute | null>(null)
  const [node, setNode] = useState('')
  const [alias, setAlias] = useState('')
  const [strategy, setStrategy] = useState<Strategy>('fallback')
  const [selectedTiers, setSelectedTiers] = useState<string[]>([])
  const [modelSearch, setModelSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [routeResponse, modelResponse, nodeResponse, backupResponse] = await Promise.all([
        apiFetch('/combos?workspace=devora'),
        apiFetch('/models/all'),
        apiFetch('/workspace-nodes?workspace=devora'),
        apiFetch('/workspace-backup'),
      ])
      const [routeData, modelData, nodeData, backupData] = await Promise.all([
        readJson<ComboRoute[]>(routeResponse, '/combos?workspace=devora'),
        readJson<ModelCatalog>(modelResponse, '/models/all'),
        readJson<WorkspaceNode[]>(nodeResponse, '/workspace-nodes?workspace=devora'),
        readJson<{ tiers?: string[] }>(backupResponse, '/workspace-backup'),
      ])
      setRoutes(routeData)
      setCatalog(modelData)
      setWorkspaceNodes(nodeData)
      setBackupTiers(Array.isArray(backupData.tiers) ? backupData.tiers : [])
      setSelectedNode(current => {
        const ids = nodeData.map(n => n.node).sort()
        return current && ids.includes(current) ? current : ids[0] ?? null
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load Devora routes')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  // Show every catalogued model, matching the Combos picker. `enabled:false`
  // only means the model is hidden from client /v1/models listings; admins must
  // still be able to route to it, so we surface it with a "disabled" badge
  // instead of hiding it.
  const models = useMemo(() => Object.values(catalog).flat().sort((a, b) => a.id.localeCompare(b.id)), [catalog])
  const ctxById = useMemo(() => Object.fromEntries(models.map(m => [m.id, m.context_length ?? null])) as Record<string, number | null>, [models])
  const nodes = useMemo(() => workspaceNodes.map(n => ({ id: n.node, count: n.route_count })), [workspaceNodes])
  const legacyRoutes = routes.filter(r => !r.node)
  const visibleRoutes = routes.filter(r => selectedNode ? r.node === selectedNode : !r.node)
    .filter(r => !search || `${r.alias ?? ''} ${r.name} ${r.tiers.join(' ')}`.toLowerCase().includes(search.trim().toLowerCase()))
  const activeCount = routes.filter(r => r.is_active).length

  const resetDialog = () => {
    setDialogOpen(false)
    setEditing(null)
    setNode(selectedNode ?? '')
    setAlias('')
    setStrategy('fallback')
    setSelectedTiers([])
    setModelSearch('')
    setError('')
  }

  const createNode = async () => {
    const clean = nodeDraft.trim()
    if (!/^[a-z0-9][a-z0-9-]*$/.test(clean)) {
      setError('Node ID can use lowercase letters, numbers, and hyphens.')
      return
    }
    setError('')
    const response = await apiFetch('/workspace-nodes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace: 'devora', node: clean }),
    })
    const data = await readJson<{ ok: boolean; error?: string }>(response, '/workspace-nodes')
    if (!data.ok) { setError(data.error || 'Could not create node'); return }
    setSelectedNode(clean)
    setNodeDraft('')
    setCreatingNode(false)
    await load()
  }

  const deleteSelectedNode = async () => {
    if (!selectedNode) return
    const response = await apiFetch(`/workspace-nodes/${encodeURIComponent(selectedNode)}?workspace=devora`, { method: 'DELETE' })
    const data = await readJson<{ ok: boolean; error?: string }>(response, '/workspace-nodes')
    if (!data.ok) { setError(data.error || 'Could not delete node'); return }
    setSelectedNode(null)
    await load()
  }

  const openNewRoute = () => {
    setEditing(null)
    setNode(selectedNode ?? '')
    setAlias('')
    setStrategy('fallback')
    setSelectedTiers([])
    setModelSearch('')
    setError('')
    setDialogOpen(true)
  }

  const openEdit = (route: ComboRoute) => {
    setEditing(route)
    setNode(route.node ?? '')
    setAlias(route.alias ?? route.name)
    setStrategy(route.strategy as Strategy)
    setSelectedTiers(route.tiers)
    setModelSearch('')
    setError('')
    setDialogOpen(true)
  }

  const toggleTier = (id: string) => {
    setSelectedTiers(current => current.includes(id) ? current.filter(x => x !== id) : [...current, id])
  }

  const moveTier = (index: number, direction: -1 | 1) => {
    setSelectedTiers(current => {
      const nextIndex = index + direction
      if (nextIndex < 0 || nextIndex >= current.length) return current
      const next = [...current]
      ;[next[index], next[nextIndex]] = [next[nextIndex], next[index]]
      return next
    })
  }

  const saveRoute = async () => {
    const cleanNode = node.trim()
    const cleanAlias = alias.trim()
    if (!cleanNode || !cleanAlias || selectedTiers.length === 0) {
      setError('Enter a node and model name, then select at least one route tier.')
      return
    }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(cleanNode)) {
      setError('Node ID can use lowercase letters, numbers, and hyphens.')
      return
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(cleanAlias)) {
      setError('Model name can use letters, numbers, dots, underscores, colons, and hyphens.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const response = await apiFetch(editing ? `/combos/${editing.id}` : '/combos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanAlias,
          alias: cleanAlias,
          node: cleanNode,
          workspace: 'devora',
          strategy,
          tiers: selectedTiers,
          use_backup: editing?.use_backup ?? true,
        }),
      })
      const data = await readJson<{ ok: boolean; error?: string }>(response, editing ? `/combos/${editing.id}` : '/combos')
      if (!data.ok) throw new Error(data.error || 'Could not save model route')
      setSelectedNode(cleanNode)
      resetDialog()
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save model route')
    } finally {
      setSaving(false)
    }
  }

  const saveBackup = async (next: string[]) => {
    setBackupSaving(true)
    setError('')
    try {
      const response = await apiFetch('/workspace-backup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tiers: next }),
      })
      const data = await readJson<{ ok: boolean; tiers: string[]; error?: string }>(response, '/workspace-backup')
      if (!data.ok) throw new Error(data.error || 'Could not save backup models')
      setBackupTiers(data.tiers)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save backup models')
    } finally { setBackupSaving(false) }
  }

  const toggleBackupTier = (id: string) => {
    const next = backupTiers.includes(id) ? backupTiers.filter(x => x !== id) : [...backupTiers, id]
    void saveBackup(next)
  }

  const moveBackupTier = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction
    if (nextIndex < 0 || nextIndex >= backupTiers.length) return
    const next = [...backupTiers]
    ;[next[index], next[nextIndex]] = [next[nextIndex], next[index]]
    void saveBackup(next)
  }

  const toggleRouteBackup = async (route: ComboRoute) => {
    const response = await apiFetch(`/combos/${route.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: route.name, alias: route.alias, node: route.node, workspace: 'devora', strategy: route.strategy, tiers: route.tiers, use_backup: !route.use_backup }),
    })
    const data = await readJson<{ ok: boolean; error?: string }>(response, `/combos/${route.id}`)
    if (!data.ok) { setError(data.error || 'Could not update backup setting'); return }
    await load()
  }

  const deleteRoute = async (route: ComboRoute) => {
    if (!window.confirm(`Delete ${route.node ?? 'legacy'}/${route.alias ?? route.name}?`)) return
    await apiFetch(`/combos/${route.id}`, { method: 'DELETE' })
    await load()
  }

  const toggleRoute = async (route: ComboRoute) => {
    await apiFetch(`/combos/${route.id}/toggle`, { method: 'POST' })
    await load()
  }

  const copyModelId = async (route: ComboRoute) => {
    const value = route.node && route.alias ? `${route.node}/${route.alias}` : `combo/${route.name}`
    try {
      await navigator.clipboard.writeText(value)
      setCopied(route.id)
      window.setTimeout(() => setCopied(''), 1400)
    } catch {
      setError('Clipboard access is unavailable in this browser.')
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mono-brutal text-[10px] uppercase tracking-[0.2em] text-primary-text font-bold">Workspace / model routing</div>
          <h1 className="heading-brutal mt-1 text-3xl uppercase tracking-tight">DEVORA</h1>
          <p className="mt-1 text-sm text-subtext">Manage model IDs and the provider tiers behind them.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => { setCreatingNode(true); setError('') }} className="brutal-btn bg-surface px-4 py-2 text-sm font-bold text-ink">+ New node</button>
          <button onClick={openNewRoute} disabled={!selectedNode} className="brutal-btn bg-[#ff3d81] px-4 py-2 text-sm font-bold text-on-accent disabled:opacity-40">+ Add model</button>
        </div>
      </header>

      <section className="grid grid-cols-3 gap-3">
        <div className="brutal-card px-4 py-3"><div className="mono-brutal text-[9px] uppercase tracking-wider text-subtext">Nodes</div><div className="mt-1 text-2xl font-black text-ink">{nodes.length}</div></div>
        <div className="brutal-card px-4 py-3"><div className="mono-brutal text-[9px] uppercase tracking-wider text-subtext">Model IDs</div><div className="mt-1 text-2xl font-black text-ink">{routes.length}</div></div>
        <div className="brutal-card px-4 py-3"><div className="mono-brutal text-[9px] uppercase tracking-wider text-subtext">Active</div><div className="mt-1 text-2xl font-black text-success-text">{activeCount}</div></div>
      </section>

      {error && !dialogOpen && <div className="brutal-card border-danger-text px-4 py-3 text-sm text-danger-text">{error}</div>}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[230px_minmax(0,1fr)]">
        <aside className="space-y-4">
          <section className="brutal-card h-fit p-3">
          <div className="flex items-center justify-between px-2 pb-3">
            <span className="mono-brutal text-[10px] uppercase tracking-widest font-bold text-subtext">Nodes</span>
            <span className="mono-brutal text-[10px] text-subtext">{nodes.length}</span>
          </div>
          {creatingNode && <div className="mb-3 space-y-2 rounded-lg border-2 border-primary/40 bg-primary/5 p-2">
            <label className="block mono-brutal text-[9px] uppercase text-subtext">New node ID</label>
            <input autoFocus value={nodeDraft} onChange={e => setNodeDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void createNode(); if (e.key === 'Escape') setCreatingNode(false) }} placeholder="devora-03" className="w-full rounded border-2 border-line bg-surface px-2 py-2 text-xs text-ink" />
            <div className="flex justify-end gap-1"><button onClick={() => setCreatingNode(false)} className="rounded px-2 py-1 text-[10px] text-subtext">Cancel</button><button onClick={() => void createNode()} className="rounded bg-primary px-2 py-1 text-[10px] font-bold text-white">Create</button></div>
          </div>}
          {error && !dialogOpen && <div className="mb-2 rounded border border-danger-text/40 px-2 py-1.5 text-[10px] text-danger-text">{error}</div>}
          <div className="space-y-1">
            {nodes.map(item => (
              <button key={item.id} onClick={() => setSelectedNode(item.id)} className={`flex w-full items-center justify-between rounded-lg border-2 px-3 py-2.5 text-left transition-colors ${selectedNode === item.id ? 'border-primary bg-primary/10 text-primary-text' : 'border-transparent text-ink hover:border-line hover:bg-muted'}`}>
                <span className="truncate font-bold">{item.id}</span><span className="ml-2 mono-brutal text-[10px] text-subtext">{item.count}</span>
              </button>
            ))}
            {legacyRoutes.length > 0 && <button onClick={() => setSelectedNode(null)} className={`mt-2 flex w-full items-center justify-between rounded-lg border-2 px-3 py-2.5 text-left ${selectedNode === null ? 'border-line bg-muted text-ink' : 'border-transparent text-subtext hover:bg-muted'}`}><span>Unassigned</span><span className="mono-brutal text-[10px]">{legacyRoutes.length}</span></button>}
            {nodes.length === 0 && <p className="px-2 py-4 text-xs text-subtext">No nodes yet. Create a node and add its first model ID.</p>}
          </div>
          </section>
          <section className="brutal-card overflow-hidden">
            <div className="border-b-2 border-line px-3 py-3"><div className="mono-brutal text-[10px] uppercase tracking-widest font-bold text-ink">Global backup</div><p className="mt-1 text-[10px] text-subtext">Fallback ladder after a route’s primary tiers fail. Shared by Devora routes with backup enabled.</p></div>
            <div className="space-y-2 p-3">
              {backupTiers.length === 0 ? <p className="text-xs text-subtext">No backup models selected.</p> : backupTiers.map((tier, i) => <div key={tier} className="flex items-center gap-2 rounded border border-line bg-muted px-2 py-2"><span className="w-7 mono-brutal text-[10px] font-bold text-primary-text">B{i+1}</span><span className="min-w-0 flex-1 truncate mono-brutal text-[10px] text-ink">{tier}</span><button disabled={i===0||backupSaving} onClick={()=>moveBackupTier(i,-1)} aria-label="Move backup up" className="px-1 text-ink disabled:opacity-30">↑</button><button disabled={i===backupTiers.length-1||backupSaving} onClick={()=>moveBackupTier(i,1)} aria-label="Move backup down" className="px-1 text-ink disabled:opacity-30">↓</button><button disabled={backupSaving} onClick={()=>toggleBackupTier(tier)} aria-label={`Remove ${tier} from backups`} className="px-1 text-danger-text">×</button></div>)}
              <input value={backupSearch} onChange={e=>setBackupSearch(e.target.value)} placeholder="Search backup model…" className="w-full rounded border-2 border-line bg-surface px-2.5 py-2 text-xs text-ink" />
              <div className="max-h-56 space-y-1 overflow-y-auto">{models.filter(m=>!backupTiers.includes(m.id)&&(!backupSearch||m.id.toLowerCase().includes(backupSearch.toLowerCase()))).slice(0,80).map(m=><button key={m.id} disabled={backupSaving} onClick={()=>toggleBackupTier(m.id)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50"><span className="mono-brutal text-primary-text">+</span><span className="min-w-0 flex-1 truncate mono-brutal text-[9px] text-ink">{m.id}</span></button>)}</div>
            </div>
          </section>
        </aside>

        <main className="min-w-0 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div><div className="mono-brutal text-[10px] uppercase tracking-wider text-subtext">Selected node</div><h2 className="mt-0.5 text-xl font-black text-ink">{selectedNode ?? 'Unassigned routes'}</h2></div>
            {selectedNode && (workspaceNodes.find(n => n.node === selectedNode)?.route_count ?? 0) === 0 && <button onClick={() => void deleteSelectedNode()} className="rounded border-2 border-line px-3 py-2 text-xs font-bold text-danger-text hover:bg-danger-text/10">Delete empty node</button>}
            <label className="relative block sm:w-72"><span className="sr-only">Search model IDs</span><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Filter model IDs..." className="w-full rounded-lg border-2 border-line bg-surface px-3 py-2.5 pr-9 text-sm text-ink placeholder:text-subtext focus:outline-none focus:ring-2 focus:ring-primary"/><span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-subtext">⌕</span></label>
          </div>

          {loading ? <div className="brutal-card p-8 text-center text-sm text-subtext">Loading workspace…</div> : visibleRoutes.length === 0 ? (
            <div className="brutal-card border-dashed p-10 text-center"><div className="text-sm font-bold text-ink">{search ? 'No matching model IDs' : 'No model IDs on this node yet'}</div><p className="mt-1 text-xs text-subtext">{search ? 'Try another filter.' : 'Add a model ID and select the provider tiers that should serve it.'}</p>{!search && selectedNode && <button onClick={openNewRoute} className="brutal-btn mt-4 bg-[#ff3d81] px-4 py-2 text-sm font-bold text-on-accent">+ Add model ID</button>}</div>
          ) : (
            <div className="space-y-3">
              {visibleRoutes.map(route => {
                const publicId = route.node && route.alias ? `${route.node}/${route.alias}` : `combo/${route.name}`
                return <article key={route.id} className={`brutal-card overflow-hidden ${!route.is_active ? 'opacity-65' : ''}`}>
                  <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full border-2 border-line ${route.is_active ? 'bg-[#3ddc97]' : 'bg-muted'}`} />
                      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="break-all text-base font-black text-ink">{route.alias ?? route.name}</h3><span className="rounded border border-line bg-muted px-2 py-0.5 mono-brutal text-[9px] text-subtext">{strategyLabel(route.strategy)}</span></div><button onClick={() => void copyModelId(route)} className="mt-1 break-all text-left mono-brutal text-xs text-primary-text hover:underline" title="Copy model ID">{publicId}{copied === route.id ? ' · copied' : ' · copy'}</button></div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
                      <span className="mono-brutal text-[10px] text-subtext">{route.tiers.length} tiers</span>
                      <button onClick={() => void toggleRouteBackup(route)} title={route.use_backup ? 'Disable global backup for this route' : 'Enable global backup for this route'} className={`rounded border-2 border-line px-2.5 py-1.5 text-[10px] font-bold ${route.use_backup ? 'bg-primary/10 text-primary-text' : 'bg-muted text-subtext'}`}>BACKUP {route.use_backup ? 'ON' : 'OFF'}</button>
                      <button onClick={() => void toggleRoute(route)} title={route.is_active ? 'Pause route' : 'Activate route'} className={`rounded border-2 border-line px-2.5 py-1.5 text-[10px] font-bold ${route.is_active ? 'bg-[#3ddc97]/15 text-success-text' : 'bg-muted text-subtext'}`}>{route.is_active ? 'ACTIVE' : 'PAUSED'}</button>
                      <button onClick={() => openEdit(route)} className="rounded border-2 border-line px-2.5 py-1.5 text-xs font-bold text-ink hover:bg-muted">Edit</button>
                      <button onClick={() => void deleteRoute(route)} aria-label={`Delete ${publicId}`} className="rounded border-2 border-line px-2.5 py-1.5 text-xs font-bold text-danger-text hover:bg-danger-text/10">Delete</button>
                    </div>
                  </div>
                  <div className="border-t-2 border-line bg-muted/50 px-4 py-3">
                    <div className="mb-2 mono-brutal text-[9px] uppercase tracking-wider text-subtext">Routing tiers</div>
                    <div className="flex flex-wrap gap-2">{route.tiers.map((tier, index) => <div key={`${route.id}-${tier}`} className={`flex min-w-0 max-w-full items-center gap-2 rounded border px-2.5 py-1.5 ${index === 0 ? 'border-[#3ddc97] bg-[#3ddc97]/10' : 'border-line bg-surface'}`}><span className="mono-brutal text-[9px] font-bold text-subtext">T{index + 1}</span><span className="truncate mono-brutal text-[10px] text-ink">{tier}</span><span className="shrink-0 mono-brutal text-[9px] text-subtext">{ctxLabel(ctxById[tier])}</span></div>)}</div>
                  </div>
                </article>
              })}
            </div>
          )}
        </main>
      </div>

      {dialogOpen && <div className="fixed inset-0 z-50 flex items-stretch justify-center overflow-hidden overscroll-contain bg-black/55 sm:items-center sm:overflow-y-auto sm:p-4" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) resetDialog() }}>
        <section role="dialog" aria-modal="true" aria-labelledby="route-dialog-title" className="flex h-[100dvh] max-h-[100dvh] w-full max-w-3xl flex-col overflow-hidden border-2 border-line bg-surface shadow-2xl sm:my-auto sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:rounded-xl">
          <header className="flex shrink-0 items-start justify-between gap-3 border-b-2 border-line px-3 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5 sm:pt-4"><div><div className="mono-brutal text-[9px] uppercase tracking-widest text-primary-text">Devora workspace</div><h2 id="route-dialog-title" className="mt-1 text-lg font-black text-ink">{editing ? 'Edit model route' : 'Create model route'}</h2><p className="mt-0.5 text-xs text-subtext">One public ID can route through an ordered provider chain.</p></div><button onClick={resetDialog} aria-label="Close" className="rounded border-2 border-line px-2 py-1 text-subtext hover:bg-muted">×</button></header>
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto overscroll-contain p-3 sm:gap-5 sm:p-5 lg:grid-cols-[minmax(0,1fr)_minmax(280px,0.9fr)]">
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><label className="block"><span className="mb-1 block mono-brutal text-[10px] uppercase text-subtext">Node ID</span><input value={node} onChange={e => setNode(e.target.value)} disabled={!!editing} placeholder="devora-01" className="w-full rounded-lg border-2 border-line bg-surface px-3 py-2.5 text-sm text-ink disabled:opacity-60"/></label><label className="block"><span className="mb-1 block mono-brutal text-[10px] uppercase text-subtext">Public model name</span><input value={alias} onChange={e => setAlias(e.target.value)} placeholder="deepseek-v4-flash" className="w-full rounded-lg border-2 border-line bg-surface px-3 py-2.5 text-sm text-ink"/></label></div>
              <div className="rounded-lg border-2 border-line bg-muted px-3 py-2"><div className="mono-brutal text-[9px] uppercase text-subtext">Client model ID</div><code className="mt-1 block break-all text-sm font-bold text-primary-text">{node.trim() || 'node'}/{alias.trim() || 'model-name'}</code></div>
              <div><div className="mb-2 mono-brutal text-[10px] uppercase text-subtext">Routing strategy</div><div className="grid grid-cols-3 gap-2">{(['fallback','balanced','round_robin'] as Strategy[]).map(value => <button key={value} onClick={() => setStrategy(value)} className={`rounded-lg border-2 px-2 py-2 text-xs font-bold ${strategy === value ? 'border-primary bg-primary/10 text-primary-text' : 'border-line bg-surface text-subtext hover:bg-muted'}`}>{strategyLabel(value)}</button>)}</div></div>
              <div className="rounded-lg border-2 border-line p-3"><div className="flex items-center justify-between"><div><div className="mono-brutal text-[10px] uppercase font-bold text-ink">Selected tiers</div><div className="mt-0.5 text-[10px] text-subtext">Click models in order; first tier is primary for fallback.</div></div><span className="mono-brutal text-xs font-bold text-primary-text">{selectedTiers.length}</span></div><div className="mt-3 space-y-1.5">{selectedTiers.map((tier, i) => <div key={tier} className="flex min-w-0 items-center gap-2 rounded border border-line bg-muted px-2 py-2"><span className="w-6 shrink-0 mono-brutal text-[10px] font-bold text-subtext">T{i + 1}</span><span className="min-w-0 flex-1 truncate mono-brutal text-[10px] text-ink">{tier}</span><span className="shrink-0 mono-brutal text-[9px] text-subtext">{ctxLabel(ctxById[tier])}</span><button disabled={i === 0} onClick={() => moveTier(i,-1)} aria-label="Move tier up" className="rounded px-1 text-ink disabled:opacity-30">↑</button><button disabled={i === selectedTiers.length - 1} onClick={() => moveTier(i,1)} aria-label="Move tier down" className="rounded px-1 text-ink disabled:opacity-30">↓</button><button onClick={() => toggleTier(tier)} aria-label="Remove tier" className="rounded px-1 text-danger-text">×</button></div>)}{selectedTiers.length === 0 && <div className="py-4 text-center text-xs text-subtext">Choose one or more models from the catalogue.</div>}</div></div>
            </div>
            <div className="flex h-[min(38dvh,22rem)] min-h-52 max-h-80 flex-col rounded-lg border-2 border-line lg:h-auto lg:min-h-0 lg:max-h-[calc(100dvh-12rem)]"><div className="shrink-0 border-b-2 border-line p-3"><div className="flex items-center gap-2"><span className="font-bold text-sm text-ink">Provider catalogue</span><span className="mono-brutal text-[10px] text-subtext">{models.length}</span></div><input value={modelSearch} onChange={e => setModelSearch(e.target.value)} placeholder="Search provider/model..." className="mt-2 w-full rounded border-2 border-line bg-surface px-2.5 py-2 text-xs text-ink"/></div><div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">{models.filter(m => !modelSearch || m.id.toLowerCase().includes(modelSearch.toLowerCase())).map(m => { const active = selectedTiers.includes(m.id); return <button key={m.id} onClick={() => toggleTier(m.id)} className={`flex w-full items-center gap-2 rounded border px-2.5 py-2 text-left ${active ? 'border-primary bg-primary/10' : 'border-transparent hover:border-line hover:bg-muted'}`}><span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${active ? 'border-primary bg-primary text-white' : 'border-line text-transparent'}`}>✓</span><span className="min-w-0 flex-1 truncate mono-brutal text-[10px] text-ink">{m.id}</span>{!m.enabled && <span className="shrink-0 mono-brutal text-[8px] font-bold uppercase text-danger-text" title="Hidden from client /v1/models listings, still routable">disabled</span>}<span className="shrink-0 mono-brutal text-[9px] text-subtext">{ctxLabel(m.context_length)}</span></button>})}</div></div>
          </div>
          {error && <div className="mx-3 mb-2 shrink-0 rounded border-2 border-danger-text/40 bg-danger-text/5 px-3 py-2 text-xs text-danger-text sm:mx-5">{error}</div>}
          <footer className="flex shrink-0 justify-end gap-2 border-t-2 border-line bg-surface px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:py-4"><button onClick={resetDialog} className="brutal-btn bg-surface px-4 py-2 text-sm font-bold text-ink">Cancel</button><button onClick={() => void saveRoute()} disabled={saving || !node.trim() || !alias.trim() || selectedTiers.length === 0} className="brutal-btn bg-[#ff3d81] px-5 py-2 text-sm font-bold text-on-accent disabled:opacity-50">{saving ? 'Saving…' : editing ? 'Save changes' : 'Create route'}</button></footer>
        </section>
      </div>}
    </div>
  )
}
