import { useEffect, useMemo, useState } from 'react'
import { listProxies } from '../api/proxies'
import type { ProxyEntry } from '../api/proxies'
import {
  getProviderProxySettings, saveProviderProxySettings,
} from '../api/provider-proxies'
import type { ProxyMode } from '../api/provider-proxies'

/**
 * Per-provider egress switch. OFF by default so existing behaviour never
 * changes silently — when ON, every request for this provider leaves through
 * one of the selected proxies.
 */
export default function ProviderProxySwitch({ providerId, accent }: {
  providerId: string
  accent: string
}) {
  const [mode, setMode] = useState<ProxyMode>('off')
  const [picked, setPicked] = useState<string[]>([])
  const [rows, setRows] = useState<ProxyEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [dirty, setDirty] = useState(false)

  useEffect(() => {
    let alive = true
    Promise.all([getProviderProxySettings(providerId), listProxies()])
      .then(([settings, proxies]) => {
        if (!alive) return
        setMode(settings.mode)
        setPicked(settings.proxies)
        setRows(proxies)
      })
      .catch(e => alive && setMsg(e instanceof Error ? e.message : 'load failed'))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [providerId])

  const active = useMemo(() => rows.filter(p => p.is_active), [rows])

  const mutate = (nextMode: ProxyMode, nextPicked: string[]) => {
    setMode(nextMode)
    setPicked(nextPicked)
    setDirty(true)
    setMsg('')
  }

  const togglePick = (id: string) => {
    // Picking a proxy must NOT silently flip the switch — the toggle is the
    // only thing that turns egress on. Selection while OFF is just stored.
    mutate(mode, picked.includes(id) ? picked.filter(p => p !== id) : [...picked, id])
  }

  const move = (id: string, dir: -1 | 1) => {
    const idx = picked.indexOf(id)
    const next = [...picked]
    const target = idx + dir
    if (idx < 0 || target < 0 || target >= next.length) return
    ;[next[idx], next[target]] = [next[target], next[idx]]
    mutate(mode, next)
  }

  const handleSwitch = () => {
    // Default ON mode is `fallback`: it uses the whole active pool, so the
    // switch works without hand-picking anything.
    const next = mode === 'off' ? 'ordered' : 'off'
    mutate(next, next === 'ordered' ? active.map(p => p.id) : picked)
  }

  const pickMode = (m: ProxyMode) => {
    // Fallback/Random always cover every active proxy; Custom keeps the
    // hand-picked list so the operator can narrow it down.
    mutate(m, m === 'custom' ? picked : active.map(p => p.id))
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const next = await saveProviderProxySettings(providerId, { mode, proxies: picked })
      setMode(next.mode)
      setPicked(next.proxies)
      setDirty(false)
      setMsg(next.mode === 'off' ? 'Saved — direct connection' : `Saved — ${next.mode} through ${next.proxies.length} proxy`)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'save failed')
    } finally {
      setSaving(false)
    }
  }

  const on = mode !== 'off'
  const wholePool = mode === 'ordered' || mode === 'random'
  const ready = !on || wholePool || picked.length > 0

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-sm font-bold text-ink">Route requests through a proxy</div>
          <p className="text-[11px] mono-brutal text-subtext mt-1">
            {on
              ? 'Every request for this provider leaves through the proxies below. No direct fallback.'
              : 'Direct connection. Keys reach the upstream from this server’s IP.'}
          </p>
        </div>
        <button onClick={handleSwitch} disabled={loading} aria-pressed={on} title={on ? 'Turn off' : 'Turn on'}
          className={`brutal-btn px-2 py-1.5 shrink-0 ${on ? 'bg-[#3ddc97] text-ink' : 'bg-surface text-ink'}`}>
          <span className={`inline-block w-8 h-4 rounded-full border-2 border-line relative transition-colors ${on ? 'bg-[#3ddc97]' : 'bg-muted'}`}>
            <span className={`absolute top-0.5 w-2.5 h-2.5 rounded-full bg-line transition-all ${on ? 'left-4' : 'left-0.5'}`} />
          </span>
          <span className="mono-brutal text-[10px] font-bold">{on ? 'ON' : 'OFF'}</span>
        </button>
      </div>

      {on && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mono-brutal text-[10px] uppercase tracking-widest text-subtext">Mode</span>
            {([['ordered', 'Fallback'], ['random', 'Random'], ['custom', 'Custom']] as [ProxyMode, string][]).map(([m, label]) => (
              <button key={m} onClick={() => pickMode(m)}
                className={`brutal-btn px-3 py-1 text-[11px] font-bold uppercase ${mode === m ? 'bg-ink text-canvas' : 'bg-surface text-ink'}`}>
                {label}
              </button>
            ))}
            <span className="mono-brutal text-[10px] text-subtext">
              {mode === 'ordered'
                ? 'auto: tier 1 → tier 2 … on connection failure'
                : mode === 'random'
                  ? 'picks one at random, rotates on failure'
                  : 'manual: urutan hasil pilih 1-1 (↑↓ buat geser)'}
            </span>
          </div>

          {wholePool ? (
            <div className="border-2 border-line rounded-lg px-3 py-2.5 bg-muted flex flex-wrap items-center gap-2">
              <span className="mono-brutal text-[11px] font-bold">{active.length} proxy aktif</span>
              <span className="mono-brutal text-[10px] text-subtext">
                dipakai otomatis — pindah ke Custom kalau mau pilih manual
              </span>
            </div>
          ) : (
          <div className="border-2 border-line rounded-lg overflow-hidden">
            <div className="max-h-56 overflow-y-auto">
              {active.length === 0 && (
                <div className="px-3 py-4 mono-brutal text-[11px] text-subtext text-center">
                  No active proxies. Add one on the Proxies page first.
                </div>
              )}
              {active.map(p => {
              const idx = picked.indexOf(p.id)
              return (
                <div key={p.id} className="flex items-center gap-2 px-2.5 py-2 border-t border-line/15 first:border-t-0">
                  <button onClick={() => togglePick(p.id)} aria-pressed={idx >= 0}
                    className={`w-4 h-4 shrink-0 rounded border-2 border-line flex items-center justify-center text-[10px] font-bold ${
                      idx >= 0 ? 'bg-[#3ddc97] text-ink' : 'bg-surface text-transparent'
                    }`}>✓</button>
                  <span className={`mono-brutal text-[10px] font-bold uppercase px-1 border border-line rounded ${
                    p.scheme === 'http' ? 'bg-[#c8a2ff]' : p.scheme === 'https' ? 'bg-[#3ddc97]' : 'bg-[#ffd23f]'
                  }`}>{p.scheme}</span>
                  <span className="mono-brutal text-[11px] flex-1 truncate">{p.host}:{p.port}</span>
                  <span className="mono-brutal text-[10px] text-subtext shrink-0">
                    {p.latency_ms === null ? '—' : `${p.latency_ms}ms`}
                  </span>
                  {idx >= 0 && (
                    <span className="flex gap-1 shrink-0">
                      <button onClick={() => move(p.id, -1)} disabled={idx === 0}
                        className="brutal-btn bg-surface px-1 py-0.5 text-[10px] disabled:opacity-30">↑</button>
                      <button onClick={() => move(p.id, 1)} disabled={idx === picked.length - 1}
                        className="brutal-btn bg-surface px-1 py-0.5 text-[10px] disabled:opacity-30">↓</button>
                      <span className="mono-brutal text-[10px] font-bold w-4 text-center">{idx + 1}</span>
                    </span>
                  )}
                </div>
              )
            })}
            </div>
          </div>
          )}

          {picked.length === 0 && !wholePool && (
            <p className="mono-brutal text-[10px] text-danger-text">
              Pick at least one proxy — the switch can’t be saved without an egress.
            </p>
          )}
        </>
      )}

      <div className="flex items-center justify-end gap-3">
        {msg && <span className="mono-brutal text-[10px] text-subtext mr-auto">{msg}</span>}
        <button onClick={handleSave} disabled={saving || !dirty || !ready}
          className="brutal-btn text-on-accent px-4 py-1.5 text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed"
          style={{ backgroundColor: accent }}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}
