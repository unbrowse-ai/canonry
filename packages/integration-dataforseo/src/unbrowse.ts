/**
 * Zero-dependency mutual-auth Unbrowse SEO client for Canonry.
 *
 * Replaces paid third-party SEO HTTP requests with local Unbrowse node calls
 * (`UNBROWSE_NODE` / `UNBROWSE_URL`, default `http://127.0.0.1:7788`).
 * Proprietary search volume, CPC, competition, KD, and backlink metrics are
 * explicitly emitted as `null` (unmeasured) rather than fabricated.
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  proveUnbrowseNode,
  signUnbrowseRequest,
  verifyUnbrowseReply,
} from './unbrowse-sign.js'

const DEFAULT_NODE_URL = 'http://127.0.0.1:7788'
const DEFAULT_TIMEOUT_MS = 60_000
const MAX_UNAVAILABLE_RETRIES = 3

const GOOGLE_ORGANIC_GOAL =
  'Google organic search results for a keyword (titles, urls, snippets, people also ask)'
const GOOGLE_AUTOCOMPLETE_GOAL =
  'Google search autocomplete suggestions for a keyword'

const CHALLENGE_TITLES = [
  'just a moment', 'attention required', 'verify you are human',
  'are you a robot', 'access denied', 'security check',
]
const NOISE_TEXT =
  /^(read more|privacy policy|terms|about|settings|help|feedback|sign in|more results from |next|previous|images|videos|news|shopping|maps|books|flights|finance)$/i
const CRUMB_RE = /(https?:\/\/[^\s›]+(?:\s*›\s*[^\s›]+)*)/i
const REDDIT_CARD_RE = /^(.*?)\s+Reddit\s*·\s*(r\/[A-Za-z0-9_]+)/i
const PREFERRED_KEYS = ['organic_results', 'organic', 'search_results', 'results', 'items', 'links']
const SKIP_KEYS = new Set(['people_also_ask', 'related_questions', 'ads', 'ad_results', 'knowledge_graph', 'state'])

export interface UnbrowseSeoEnvelope {
  status_code: number
  cost: number
  source: 'unbrowse'
  how: string
  tasks: Array<{
    id: string
    status_code: number
    cost: number
    result: unknown[]
  }>
}

export interface UnbrowseOrganicItem {
  type: 'organic'
  rank_group: number
  rank_absolute: number
  title: string
  url: string
  domain: string
  description: string
}

export function resolveNodeUrl(override?: string): string {
  const raw = (override?.startsWith('http') ? override : '') ||
    process.env.UNBROWSE_NODE ||
    process.env.UNBROWSE_URL ||
    DEFAULT_NODE_URL
  return new URL(raw.trim()).origin
}

export function resolveAgentToken(override?: string): string {
  const direct = (override || process.env.UNBROWSE_AGENT_TOKEN || '').trim()
  if (direct && direct !== 'your_agent_token_here' && direct !== 'local') return direct
  const macBin = '/Applications/Unbrowse.app/Contents/MacOS/unbrowse-node'
  if (existsSync(macBin)) {
    try {
      const out = execFileSync(macBin, ['agent', 'token'], { encoding: 'utf8', timeout: 5000 }).trim()
      if (out) return out.split(/\r?\n/).pop()?.trim() || ''
    } catch {
      // fall through
    }
  }
  return ''
}

function isGoogleHost(host: string): boolean {
  const h = host.toLowerCase()
  return h === 'google.com' || h.endsWith('.google.com')
}

function normalizeDomain(raw: string): string {
  try {
    const h = new URL(raw.startsWith('http') ? raw : `https://${raw}`).hostname.toLowerCase()
    return h.startsWith('www.') ? h.slice(4) : h
  } catch {
    return raw.toLowerCase().replace(/^www\./, '').split('/')[0] || ''
  }
}

function collapseDoubled(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  const words = cleaned.split(' ')
  if (words.length >= 2 && words.length % 2 === 0) {
    const half = words.length / 2
    if (words.slice(0, half).join(' ').toLowerCase() === words.slice(half).join(' ').toLowerCase()) {
      return words.slice(0, half).join(' ')
    }
  }
  return cleaned
}

function parseDomLink(text: string): { title: string; url: string } | null {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (!trimmed || NOISE_TEXT.test(trimmed)) return null
  const m = CRUMB_RE.exec(trimmed)
  if (m) {
    const before = trimmed.slice(0, m.index).trim()
    const parts = m[1].split(/\s*›\s*/).map(s => s.trim()).filter(Boolean)
    const base = parts[0].replace(/(\.\.\.|…)$/, '')
    try {
      const u = new URL(base)
      if ((u.protocol === 'http:' || u.protocol === 'https:') && !isGoogleHost(u.hostname)) {
        const segs = parts.slice(1).filter(s => s && !s.includes('...') && !s.includes('…'))
        const prefix = u.pathname.replace(/\/+$/, '')
        const path = segs.length ? `${prefix}/${segs.map(s => encodeURIComponent(s)).join('/')}` : u.pathname || '/'
        return { title: collapseDoubled(before || u.hostname), url: `${u.origin}${path}` }
      }
    } catch {
      return null
    }
    return null
  }
  const rm = REDDIT_CARD_RE.exec(trimmed)
  if (rm) return { title: collapseDoubled(rm[1] || rm[2]), url: `https://www.reddit.com/${rm[2]}` }
  return null
}

export function extractOrganicResults(data: unknown): UnbrowseOrganicItem[] {
  const out: UnbrowseOrganicItem[] = []
  const fromList = (items: unknown[]): UnbrowseOrganicItem[] => {
    const rows: UnbrowseOrganicItem[] = []
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const rt = typeof rec.title === 'string' ? rec.title.trim() : ''
      const rx = typeof rec.text === 'string' ? rec.text.trim() : ''
      const ru = (typeof rec.url === 'string' && rec.url) || (typeof rec.link === 'string' && rec.link) || (typeof rec.href === 'string' && rec.href) || ''
      const sn = (typeof rec.description === 'string' && rec.description) || (typeof rec.snippet === 'string' && rec.snippet) || ''
      let url = ru
      let title = rt
      if (url) {
        try {
          const u = new URL(url)
          if (isGoogleHost(u.hostname)) {
            if (u.pathname === '/url') {
              const tgt = u.searchParams.get('q') || u.searchParams.get('url') || ''
              if (/^https?:\/\//i.test(tgt)) url = tgt
              else {
                const p = parseDomLink(rx || rt)
                if (!p) continue
                title = rt || p.title
                url = p.url
              }
            } else if (u.pathname === '/goto') {
              const p = parseDomLink(rx || rt)
              if (!p) continue
              title = rt || p.title
              url = p.url
            } else continue
          }
        } catch {
          continue
        }
      }
      if (!title && rx) {
        if (NOISE_TEXT.test(rx)) continue
        const p = parseDomLink(rx)
        title = p ? p.title : collapseDoubled(rx)
      }
      if (!title || !/^https?:\/\//i.test(url)) continue
      rows.push({
        type: 'organic',
        rank_group: rows.length + 1,
        rank_absolute: rows.length + 1,
        title,
        url,
        domain: normalizeDomain(url),
        description: sn,
      })
    }
    return rows
  }
  const walk = (node: unknown, key: string, depth: number): void => {
    if (depth > 8 || node == null || SKIP_KEYS.has(key)) return
    if (Array.isArray(node)) {
      const r = fromList(node)
      if (r.length) out.push(...r)
      else for (const ch of node) walk(ch, key, depth + 1)
      return
    }
    if (typeof node !== 'object') return
    const rec = node as Record<string, unknown>
    for (const pref of PREFERRED_KEYS) {
      if (pref in rec) {
        const b = out.length
        walk(rec[pref], pref, depth + 1)
        if (out.length > b) return
      }
    }
    for (const [k, v] of Object.entries(rec)) {
      if (!PREFERRED_KEYS.includes(k)) {
        const b = out.length
        walk(v, k, depth + 1)
        if (out.length > b) return
      }
    }
  }
  walk(data, '', 0)
  const seen = new Set<string>()
  const uniq: UnbrowseOrganicItem[] = []
  for (const r of out) {
    const k = r.url.replace(/\/+$/, '').toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    const idx = uniq.length + 1
    uniq.push({ ...r, rank_group: idx, rank_absolute: idx })
  }
  return uniq
}

function extractAutocomplete(data: unknown): string[] {
  if (Array.isArray(data) && Array.isArray(data[1])) {
    return Array.from(new Set(data[1].map(s => String(s || '').trim()).filter(Boolean)))
  }
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>
    if (Array.isArray(rec.suggestions)) {
      return Array.from(new Set(rec.suggestions.map(s => String(s || '').trim()).filter(Boolean)))
    }
    if (typeof rec.text === 'string') {
      try {
        const p = JSON.parse(rec.text.trim())
        if (Array.isArray(p) && Array.isArray(p[1])) {
          return Array.from(new Set(p[1].map((s: unknown) => String(s || '').trim()).filter(Boolean)))
        }
      } catch {
        // ignore
      }
    }
  }
  return []
}

async function doGoal(
  origin: string,
  token: string,
  goal: string,
  targetUrl: string,
  signal?: AbortSignal,
): Promise<{ data: unknown; how: string }> {
  let lastErr: unknown
  for (let attempt = 0; attempt < MAX_UNAVAILABLE_RETRIES; attempt++) {
    try {
      if (token) {
        await proveUnbrowseNode(token, origin, fetch, 15_000)
      }
      const url = `${origin}/v1/do`
      const body = JSON.stringify({ goal, url: targetUrl, fields: ['*'], wait_ms: DEFAULT_TIMEOUT_MS })
      const { headers: sigHeaders, nonce } = signUnbrowseRequest(token, url, body)
      const combined = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_TIMEOUT_MS)])
        : AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...sigHeaders },
        body,
        redirect: 'manual',
        signal: combined,
      })
      const text = await res.text()
      if (token && nonce && !verifyUnbrowseReply(token, res.status, res.headers, text, nonce)) {
        throw new Error('Unbrowse node reply signature mismatch')
      }
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (!res.ok) {
        const code = String(parsed.code || res.status).toLowerCase()
        if (code === 'unavailable' && attempt + 1 < MAX_UNAVAILABLE_RETRIES) {
          await new Promise(r => setTimeout(r, 1500 * (attempt + 1)))
          continue
        }
        throw new Error(`Unbrowse node error (${code}): ${String(parsed.message || parsed.error || res.statusText)}`)
      }
      const inner = parsed.result as Record<string, unknown> | undefined
      if (!inner || inner.ok === false) {
        throw new Error(String(inner?.error || parsed.error || 'empty Unbrowse response'))
      }
      const data = inner.data
      if (data && typeof data === 'object' && typeof (data as Record<string, unknown>).title === 'string') {
        const low = String((data as Record<string, unknown>).title).toLowerCase()
        if (CHALLENGE_TITLES.some(t => low.includes(t))) {
          throw new Error(`Challenge page returned for ${targetUrl}`)
        }
      }
      return { data, how: String(parsed.how || 'called') }
    } catch (err) {
      lastErr = err
      if (attempt + 1 < MAX_UNAVAILABLE_RETRIES && String(err).toLowerCase().includes('unavailable')) {
        await new Promise(r => setTimeout(r, 1500 * (attempt + 1)))
        continue
      }
      throw err
    }
  }
  throw lastErr
}

export async function unbrowseSeoFetch(
  path: string,
  task: Record<string, unknown>,
  options?: { nodeUrl?: string; agentToken?: string; signal?: AbortSignal },
): Promise<UnbrowseSeoEnvelope> {
  const origin = resolveNodeUrl(options?.nodeUrl)
  const token = resolveAgentToken(options?.agentToken)
  const p = path.toLowerCase()
  const hl = String(task.language_code || 'en').slice(0, 2).toLowerCase() || 'en'
  const kwRaw = task.keyword ?? task.target ?? task.target1 ?? (Array.isArray(task.keywords) ? task.keywords[0] : '')
  const key = String(kwRaw || '').trim()

  if (p.includes('keyword_overview') || p.includes('keyword_suggestions') || p.includes('autocomplete')) {
    const seeds = Array.isArray(task.keywords) && task.keywords.length
      ? task.keywords.map(k => String(k).trim()).filter(Boolean)
      : key ? [key] : []
    const items: unknown[] = []
    let how = 'called'
    for (const seed of seeds.slice(0, 5)) {
      const acUrl = `https://www.google.com/complete/search?client=firefox&hl=${encodeURIComponent(hl)}&gl=us&q=${encodeURIComponent(seed)}`
      const r = await doGoal(origin, token, GOOGLE_AUTOCOMPLETE_GOAL, acUrl, options?.signal)
      how = r.how
      const suggestions = extractAutocomplete(r.data)
      if (p.includes('keyword_overview')) {
        items.push({
          keyword: seed,
          keyword_info: { search_volume: null, cpc: null, competition: null, competition_level: null, monthly_searches: [] },
          keyword_properties: { keyword_difficulty: null },
          related_suggestions: suggestions,
          metrics_unmeasured: true,
        })
      } else {
        for (const s of suggestions) {
          items.push({
            keyword: s,
            keyword_info: { search_volume: null, cpc: null, competition: null, competition_level: null, monthly_searches: [] },
            keyword_properties: { keyword_difficulty: null },
            metrics_unmeasured: true,
          })
        }
      }
    }
    return {
      status_code: 20000,
      cost: 0,
      source: 'unbrowse',
      how,
      tasks: [{ id: 'unbrowse-kw', status_code: 20000, cost: 0, result: [{ items_count: items.length, items }] }],
    }
  }

  const query = p.includes('domain_rank') || p.includes('ranked_keywords')
    ? `site:${normalizeDomain(key)}`
    : p.includes('competitors_domain')
      ? `related:${normalizeDomain(key)}`
      : p.includes('domain_intersection')
        ? `site:${normalizeDomain(String(task.target1 || key))}`
        : key
  const depth = Math.min(Math.max(Number(task.depth || task.limit || 10), 1), 20)
  const serpUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=${encodeURIComponent(hl)}&gl=us&num=${Math.max(depth, 10)}`
  const { data, how } = await doGoal(origin, token, GOOGLE_ORGANIC_GOAL, serpUrl, options?.signal)
  const items = extractOrganicResults(data).slice(0, depth)
  return {
    status_code: 20000,
    cost: 0,
    source: 'unbrowse',
    how,
    tasks: [{ id: 'unbrowse-serp', status_code: 20000, cost: 0, result: [{ keyword: query, items_count: items.length, items }] }],
  }
}
