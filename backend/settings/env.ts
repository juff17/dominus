import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { readTextFile, writeAtomic } from '../core/json.ts'
import { logger } from '../core/log.ts'
import { CONF } from '../core/paths.ts'

const log = logger('settings')

export const envFileFor = (root: string, env: Record<string, string | undefined> = process.env): string =>
  env.DOMINUS_ENV_FILE || (existsSync(join(root, '.git')) ? join(root, '.env') : join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'dominus', '.env'))

export const envFile = (): string => envFileFor(join(CONF, '..'))

export const JIRA_KEYS = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_TOKEN_KIND'] as const
export type JiraKey = (typeof JIRA_KEYS)[number]
export const JIRA_NEEDED: readonly JiraKey[] = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN']

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*export\s+/, '').trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = line.slice(eq + 1).trim()
    const q = value[0]
    if ((q === '"' || q === "'") && value.indexOf(q, 1) > 0) value = value.slice(1, value.indexOf(q, 1))
    else value = value.replace(/(^|\s+)#.*$/, '').trim()
    out[key] = value
  }
  return out
}

export type EnvSource = { file?: string; environ?: Record<string, string | undefined>; read?: (file: string) => string | undefined }

export function readEnv({ file = envFile(), environ = process.env, read = f => readTextFile(f, log, 'env file unreadable') }: EnvSource = {}): Record<string, string> {
  const fromFile = parseEnv(read(file) ?? '')
  const out: Record<string, string> = { ...fromFile }
  for (const k of JIRA_KEYS) {
    const v = environ[k]
    if (v) out[k] = v
  }
  return out
}

export function envSet(source: EnvSource = {}): Record<JiraKey, boolean> {
  const env = readEnv(source)
  return Object.fromEntries(JIRA_KEYS.map(k => [k, !!env[k]])) as Record<JiraKey, boolean>
}

export type JiraValues = Partial<Record<JiraKey, string | null>>

export type JiraLoginView = {
  file: string
  site: string
  email: string
  kind: 'scoped' | 'classic'
  isTokenSet: boolean
  fromEnv: JiraKey[]
}

export function jiraLogin(source: EnvSource = {}): JiraLoginView {
  const env = readEnv(source)
  const environ = source.environ ?? process.env
  return {
    file: source.file ?? envFile(),
    site: env.JIRA_SITE ?? '',
    email: env.JIRA_EMAIL ?? '',
    kind: env.JIRA_TOKEN_KIND === 'classic' ? 'classic' : 'scoped',
    isTokenSet: !!env.JIRA_API_TOKEN,
    fromEnv: JIRA_KEYS.filter(k => !!environ[k]),
  }
}

export function envValueProblem(key: JiraKey, value: string): string | null {
  if (/[\r\n\0]/.test(value)) return `${key} can't hold a line break`
  if (value.includes('"') && value.includes("'")) return `${key} can't hold both kinds of quote`
  if (key === 'JIRA_TOKEN_KIND' && value && value !== 'scoped' && value !== 'classic') return 'JIRA_TOKEN_KIND is scoped or classic'
  return null
}

const quoted = (v: string): string => (!/[\s#"']/.test(v) ? v : v.includes('"') ? `'${v}'` : `"${v}"`)

export function setEnvLines(text: string, changes: JiraValues): string {
  const lines = text ? text.replace(/\n$/, '').split('\n') : []
  for (const [key, value] of Object.entries(changes) as [JiraKey, string | null | undefined][]) {
    if (value === undefined) continue
    const line = `${key}=${value ? quoted(value) : ''}`
    const at = lines.findIndex(l => new RegExp(`^\\s*(export\\s+)?${key}\\s*=`).test(l))
    if (at >= 0) lines[at] = line
    else lines.push(line)
  }
  return `${lines.join('\n')}\n`
}

export const exampleFile = (): string => join(CONF, '..', '.env.example')

export function writeEnv(changes: JiraValues, file = envFile(), example = exampleFile()): void {
  for (const [key, value] of Object.entries(changes) as [JiraKey, string | null | undefined][]) {
    if (!JIRA_KEYS.includes(key)) throw new Error(`${key} isn't a Jira key`)
    const problem = value ? envValueProblem(key, value) : null
    if (problem) throw new Error(problem)
  }
  const read = (f: string): string => {
    try {
      return readFileSync(f, 'utf8')
    } catch {
      return ''
    }
  }
  const before = existsSync(file) ? read(file) : read(example)
  writeAtomic(file, setEnvLines(before, changes), 0o600)
  log.info('env written', { path: file, keys: Object.keys(changes).filter(k => changes[k as JiraKey] !== undefined) })
}
