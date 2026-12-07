// Proxy registry API — talks to the backend (`/admin/api/proxies`).
//
// `scheme` is the protocol spoken *to the proxy*:
//   http   → plain HTTP CONNECT
//   https  → TLS to the proxy (e.g. URnetwork hosted proxies)
//   socks5 → SOCKS5, optional user/pass
//
// Parsing stays client-side so the import modal can preview counts before
// anything is sent; the backend re-validates and dedupes against
// `UNIQUE (host, port)`.

import { fetcher } from './client'

export type ProxyScheme = 'http' | 'https' | 'socks5' | 'socks5h'

export interface ProxyEntry {
  id: string
  scheme: ProxyScheme
  host: string
  port: number
  username: string
  password: string
  label: string | null
  country: string
  city: string
  is_active: boolean
  latency_ms: number | null
  success_rate: number
  used_by: number
  last_checked_at: string | null
  created_at: string
}

export interface ParsedProxy {
  raw: string
  status: 'new' | 'dup' | 'invalid'
  reason?: string
  scheme?: ProxyScheme
  host?: string
  port?: number
  username?: string
  password?: string
}

export interface BulkImportResult {
  added: number
  skipped: number
}

/* ------------------------------------------------------------------ */
/* parsing (client-side preview)                                      */
/* ------------------------------------------------------------------ */

const HOST_RE = /^[a-zA-Z0-9._-]+$/

/** Scheme words that can appear where a username would normally sit. */
const SCHEME_WORDS = new Set(['http', 'https', 'socks5', 'socks5h', 'socks4', 'socks4a'])

function schemeFromWord(word: string): ProxyScheme {
  if (word === 'https') return 'https'
  if (word === 'socks5h') return 'socks5h'
  if (word.startsWith('socks')) return 'socks5'
  return 'http'
}

export function parseProxyLines(text: string, existing: ProxyEntry[]): ParsedProxy[] {
  const seen = new Set(existing.map(p => `${p.host}:${p.port}`))
  const out: ParsedProxy[] = []

  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw) continue

    let rest = raw
    let scheme: ProxyScheme = 'http'
    const schemeMatch = rest.match(/^(https?|socks5h?|socks4a?):\/\//i)
    if (schemeMatch) {
      const s = schemeMatch[1].toLowerCase()
      // `https://` means TLS *to the proxy* (e.g. URnetwork hosted proxies) —
      // it is not interchangeable with plain HTTP CONNECT.
      // `socks5h://` = SOCKS5 with remote DNS (the proxy resolves the name).
      scheme = s === 'https' ? 'https'
        : s === 'socks5h' ? 'socks5h'
        : s.startsWith('socks') ? 'socks5'
        : 'http'
      rest = rest.slice(schemeMatch[0].length)
    }

    let username = ''
    let password = ''
    const at = rest.lastIndexOf('@')
    if (at >= 0) {
      const cred = rest.slice(0, at)
      rest = rest.slice(at + 1)
      const colon = cred.indexOf(':')
      if (colon >= 0) {
        username = cred.slice(0, colon)
        password = cred.slice(colon + 1)
      } else {
        username = cred
      }
    }

    const parts = rest.split(':')
    let host = ''
    let portRaw = ''
    if (parts.length >= 4 && !username) {
      // `host:port:<scheme>:<token>` — some provider exports (and people
      // copy-pasting URnetwork endpoints) put the scheme in the third field.
      // Treat it as the scheme and the token as the credential, not as
      // user=" socks5h" / pass=<token>.
      const third = parts[2].trim().toLowerCase()
      if (SCHEME_WORDS.has(third)) {
        scheme = schemeFromWord(third)
        host = parts[0]
        portRaw = parts[1]
        username = parts.slice(3).join(':')
        password = ''
      } else {
        host = parts[0]
        portRaw = parts[1]
        username = parts[2]
        password = parts.slice(3).join(':')
      }
    } else if (parts.length >= 2) {
      host = parts[0]
      portRaw = parts[1]
    }

    if (!host || !portRaw) {
      out.push({ raw, status: 'invalid', reason: 'missing port' })
      continue
    }

    const port = Number.parseInt(portRaw, 10)
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      out.push({ raw, status: 'invalid', reason: 'bad port' })
      continue
    }
    if (!HOST_RE.test(host)) {
      out.push({ raw, status: 'invalid', reason: 'bad host' })
      continue
    }

    const key = `${host.toLowerCase()}:${port}`
    if (seen.has(key)) {
      out.push({ raw, status: 'dup', scheme, host, port, username, password })
      continue
    }

    seen.add(key)
    out.push({ raw, status: 'new', scheme, host, port, username, password })
  }

  return out
}

/* ------------------------------------------------------------------ */
/* CRUD                                                               */
/* ------------------------------------------------------------------ */

export const listProxies = () => fetcher<ProxyEntry[]>('/proxies')

export const createProxies = (items: ParsedProxy[]) =>
  fetcher<BulkImportResult>('/proxies/bulk', {
    method: 'POST',
    body: JSON.stringify({
      items: items
        .filter(i => i.status === 'new' && i.host && i.port)
        .map(i => ({
          scheme: i.scheme ?? 'http',
          host: i.host,
          port: i.port,
          username: i.username ?? '',
          password: i.password ?? '',
        })),
    }),
  })

export const updateProxy = (id: string, data: { is_active?: boolean; label?: string }) =>
  fetcher<ProxyEntry>(`/proxies/${id}`, { method: 'PATCH', body: JSON.stringify(data) })

export const deleteProxy = (id: string) =>
  fetcher<{ success: boolean }>(`/proxies/${id}`, { method: 'DELETE' })

/** Deletes many rows in one request (the select-all / delete-selected flow). */
export const deleteProxies = (ids: string[]) =>
  fetcher<{ deleted: number }>('/proxies/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  })

/** Dials the proxy for real (backend budget 8s) and records latency + counters. */
export const testProxy = (id: string) =>
  fetcher<ProxyEntry>(`/proxies/${id}/test`, { method: 'POST' })
