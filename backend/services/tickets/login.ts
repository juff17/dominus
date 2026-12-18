import { JIRA_KEYS, type JiraKey, type JiraValues, TokenKind, envValueProblem, readEnv, writeEnv } from '../../settings/env.ts'
import { type FetchLike, type LoginCheck, checkLogin, siteUrl } from './jira.ts'

export type LoginIo = {
  file: string
  example?: string
  environ: Record<string, string | undefined>
  fetch: FetchLike
  read?: (file: string) => string | undefined
}

export const SaveRefusal = { Invalid: 'invalid', Refused: 'refused' } as const
export type SaveRefusal = (typeof SaveRefusal)[keyof typeof SaveRefusal]
export type Saved = { ok: true; check: LoginCheck | null } | { ok: false; why: SaveRefusal; err: string; check?: LoginCheck }

export function cleanChanges(changes: JiraValues): JiraValues | string {
  const out: JiraValues = {}
  for (const [key, raw] of Object.entries(changes) as [JiraKey, string | null | undefined][]) {
    if (raw === undefined) continue
    const value = raw === null ? null : key === 'JIRA_SITE' ? siteUrl(raw) : raw.trim()
    const problem = value ? envValueProblem(key, value) : null
    if (problem) return problem
    out[key] = value || null
  }
  return out
}

export function effective(changes: JiraValues, io: Pick<LoginIo, 'file' | 'environ' | 'read'>): Record<string, string> {
  const now = readEnv({ file: io.file, environ: io.environ, ...(io.read ? { read: io.read } : {}) })
  for (const k of JIRA_KEYS) {
    const v = changes[k]
    if (v !== undefined && !io.environ[k]) now[k] = v ?? ''
  }
  return now
}

export async function saveLogin(input: JiraValues, io: LoginIo): Promise<Saved> {
  const changes = cleanChanges(input)
  if (typeof changes === 'string') return { ok: false, why: SaveRefusal.Invalid, err: changes }
  if (!Object.keys(changes).length) return { ok: false, why: SaveRefusal.Invalid, err: 'name at least one Jira value to change' }
  const v = effective(changes, io)
  const complete = !!(v.JIRA_SITE && v.JIRA_EMAIL && v.JIRA_API_TOKEN)
  const settingSomething = Object.values(changes).some(x => !!x)
  let check: LoginCheck | null = null
  if (complete && settingSomething) {
    check = await checkLogin(io.fetch, { site: v.JIRA_SITE, email: v.JIRA_EMAIL, token: v.JIRA_API_TOKEN, kind: v.JIRA_TOKEN_KIND === 'classic' ? TokenKind.Classic : TokenKind.Scoped })
    if (!check.ok) return { ok: false, why: SaveRefusal.Refused, err: check.err, check }
  }
  writeEnv(changes, io.file, io.example)
  return { ok: true, check }
}
