import { errorMessage, type Logger } from '../../core/log.ts'
import { steadyClock } from '../../core/steady.ts'
import { type Result, Why } from './tracker.ts'

export type TicketIcon = { type: string; bytes: Buffer }

type IconFetch = (
  url: string,
  init: { headers: Record<string, string>; redirect: 'manual'; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }>

const CLOUD_API = 'api.atlassian.com'
const FOLDERS = ['/images/icons/', '/secure/viewavatar', '/rest/api/2/universal_avatar/view/', '/rest/api/3/universal_avatar/view/']
const TYPES = ['image/svg+xml', 'image/png', 'image/gif', 'image/jpeg', 'image/webp']
const MOST_BYTES = 200_000
const KEPT_MOST = 200
const AGAIN_MS = 60_000

export function iconPath(url: string, site: string): string | undefined {
  if (!url || !URL.canParse(url, site)) return undefined
  const at = new URL(url, site)
  const isCloud = at.host === CLOUD_API
  if (!isCloud && at.host !== new URL(site).host) return undefined
  const path = isCloud ? at.pathname.replace(/^\/ex\/jira\/[^/]+(?=\/)/, '') : at.pathname
  if (/%(2f|5c)/i.test(path)) return undefined
  return FOLDERS.some(f => path.startsWith(f)) ? `${path}${at.search}` : undefined
}

export function ticketIcons({ fetch, log, now = Date.now, timeoutMs = 10_000 }: { fetch: IconFetch; log: Pick<Logger, 'debug' | 'warn'>; now?: () => number; timeoutMs?: number }) {
  const passed = steadyClock(now)
  const kept = new Map<string, { until: number; read: Promise<Result<TicketIcon>> }>()

  async function read(url: string): Promise<Result<TicketIcon>> {
    const started = now()
    try {
      const r = await fetch(url, { headers: { Accept: 'image/*' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const type = (r.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
      if (!TYPES.includes(type)) throw new Error(`not an image: ${type || 'no type'}`)
      if (Number(r.headers.get('content-length') ?? 0) > MOST_BYTES) throw new Error('too big')
      const bytes = Buffer.from(await r.arrayBuffer())
      if (bytes.length > MOST_BYTES) throw new Error('too big')
      log.debug('ticket icon fetched', { path: new URL(url).pathname, ms: now() - started, bytes: bytes.length })
      return { ok: true, value: { type, bytes } }
    } catch (err) {
      const why = errorMessage(err)
      log.warn('ticket icon not fetched', { path: new URL(url).pathname, ms: now() - started, err: why })
      return { ok: false, why: Why.Failed, err: why }
    }
  }

  return (site: string, asked: string): Promise<Result<TicketIcon>> => {
    const path = site ? iconPath(asked, site) : undefined
    if (!path) return Promise.resolve({ ok: false, why: Why.Missing, err: 'not an icon of the tracker’s site' })
    const url = new URL(path, site).href
    const was = kept.get(url)
    if (was && passed() < was.until) return was.read
    const entry = { until: Number.POSITIVE_INFINITY, read: read(url) }
    kept.delete(url)
    kept.set(url, entry)
    const [oldest] = kept.keys()
    if (kept.size > KEPT_MOST && oldest !== undefined) kept.delete(oldest)
    return entry.read.then(r => {
      if (!r.ok) entry.until = passed() + AGAIN_MS
      return r
    })
  }
}
