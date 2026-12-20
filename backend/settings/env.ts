import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { readTextFile, writeAtomic } from '../core/json.ts'
import { errCode, errorMessage, logger } from '../core/log.ts'
import { CONF } from '../core/paths.ts'
import { type Keyring, systemKeyring } from './keyring.ts'

const log = logger('settings')

function checkoutOf(root: string): string {
  const link = join(root, '.git')
  if (!statSync(link, { throwIfNoEntry: false })?.isFile()) return root
  const gitdir = /^gitdir: (.+)$/m.exec(readTextFile(link, log, 'worktree link unreadable') ?? '')?.[1]?.trim()
  if (!gitdir) return root
  const linked = resolve(root, gitdir)
  const common = readTextFile(join(linked, 'commondir'), log, 'worktree link unreadable')?.trim()
  if (!common) return root
  const shared = resolve(linked, common)
  return basename(shared) === '.git' ? dirname(shared) : root
}

export const envFileFor = (root: string, env: Record<string, string | undefined> = process.env): string =>
  env.DOMINUS_ENV_FILE || (existsSync(join(root, '.git')) ? join(checkoutOf(root), '.env') : join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'dominus', '.env'))

export const envFile = (): string => envFileFor(join(CONF, '..'))

export const JIRA_KEYS = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_TOKEN_KIND'] as const
export type JiraKey = (typeof JIRA_KEYS)[number]
export const JIRA_NEEDED: readonly JiraKey[] = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN']

export const TOKEN_STORE = 'JIRA_TOKEN_STORE'
export const TOKEN_ACCOUNT = 'jira-api-token'
const TOKEN_LABEL = 'Dominus Jira API token'
const TOKEN_MS = 60_000

let system: Keyring | null | undefined
const keyringNow = (): Keyring | null => (system === undefined ? (system = systemKeyring()) : system)
const held = new Map<string, { token: string; at: number }>()

function tokenFrom(keyring: Keyring | null, file: string): string {
  const kept = held.get(file)
  if (kept && Date.now() - kept.at < TOKEN_MS) return kept.token
  const token = keyring?.get(TOKEN_ACCOUNT) ?? ''
  if (!token) log.warn('jira token not in keyring', { path: file, keyring: !!keyring })
  held.set(file, { token, at: Date.now() })
  return token
}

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

export type EnvSource = { file?: string; environ?: Record<string, string | undefined>; read?: (file: string) => string | undefined; keyring?: Keyring | null; secret?: boolean }

export function readEnv({ file = envFile(), environ = process.env, read = f => readTextFile(f, log, 'env file unreadable'), keyring, secret = true }: EnvSource = {}): Record<string, string> {
  const fromFile = parseEnv(read(file) ?? '')
  const out: Record<string, string> = { ...fromFile }
  if (secret && !fromFile.JIRA_API_TOKEN && fromFile[TOKEN_STORE] === 'keyring' && !environ.JIRA_API_TOKEN) {
    const token = tokenFrom(keyring === undefined ? keyringNow() : keyring, file)
    if (token) out.JIRA_API_TOKEN = token
  }
  for (const k of JIRA_KEYS) {
    const v = environ[k]
    if (v) out[k] = v
  }
  return out
}

export const kibanaKey = (file = envFile(), environ: Record<string, string | undefined> = process.env): string =>
  environ.KIBANA_API_KEY || (parseEnv(readTextFile(file, log, 'env file unreadable') ?? '').KIBANA_API_KEY ?? '')

const inKeyring = (env: Record<string, string>): boolean => !env.JIRA_API_TOKEN && env[TOKEN_STORE] === 'keyring'

export function envSet(source: EnvSource = {}): Record<JiraKey, boolean> {
  const env = readEnv({ ...source, secret: false })
  return Object.fromEntries(JIRA_KEYS.map(k => [k, !!env[k] || (k === 'JIRA_API_TOKEN' && inKeyring(env))])) as Record<JiraKey, boolean>
}

export type JiraValues = Partial<Record<JiraKey, string | null>>

const EnvStore = { Keyring: 'keyring', File: 'file', Env: 'env', None: 'none' } as const
type EnvStore = (typeof EnvStore)[keyof typeof EnvStore]
export const TokenKind = { Scoped: 'scoped', Classic: 'classic' } as const
export type TokenKind = (typeof TokenKind)[keyof typeof TokenKind]
export type JiraLoginView = {
  file: string
  site: string
  email: string
  kind: TokenKind
  isTokenSet: boolean
  fromEnv: JiraKey[]
  store: EnvStore
  hasKeyring: boolean
}

export function jiraLogin(source: EnvSource = {}): JiraLoginView {
  const env = readEnv({ ...source, secret: false })
  const environ = source.environ ?? process.env
  const keyring = source.keyring === undefined ? keyringNow() : source.keyring
  const store = environ.JIRA_API_TOKEN ? 'env' : inKeyring(env) ? 'keyring' : env.JIRA_API_TOKEN ? 'file' : 'none'
  return {
    file: source.file ?? envFile(),
    site: env.JIRA_SITE ?? '',
    email: env.JIRA_EMAIL ?? '',
    kind: env.JIRA_TOKEN_KIND === 'classic' ? TokenKind.Classic : TokenKind.Scoped,
    isTokenSet: store !== EnvStore.None,
    fromEnv: JIRA_KEYS.filter(k => !!environ[k]),
    store,
    hasKeyring: !!keyring,
  }
}

export function envValueProblem(key: JiraKey, value: string): string | null {
  if (/[\r\n\0]/.test(value)) return `${key} can’t hold a line break`
  if (value.includes('"') && value.includes("'")) return `${key} can’t hold both kinds of quote`
  if (key === 'JIRA_TOKEN_KIND' && value && value !== 'scoped' && value !== 'classic') return 'JIRA_TOKEN_KIND is scoped or classic'
  return null
}

const quoted = (v: string): string => (!/[\s#"']/.test(v) ? v : v.includes('"') ? `'${v}'` : `"${v}"`)

export function setEnvLines(text: string, changes: Partial<Record<string, string | null>>): string {
  const lines = text ? text.replace(/\n$/, '').split('\n') : []
  for (const [key, value] of Object.entries(changes) as [string, string | null | undefined][]) {
    if (value === undefined) continue
    const line = `${key}=${value ? quoted(value) : ''}`
    const at = lines.findIndex(l => new RegExp(`^\\s*(export\\s+)?${key}\\s*=`).test(l))
    if (at >= 0) lines[at] = line
    else lines.push(line)
  }
  return `${lines.join('\n')}\n`
}

export const exampleFile = (): string => join(CONF, '..', '.env.example')

export const KeyringMove = { Moved: 'moved', None: 'none', NoKeyring: 'no-keyring', Refused: 'refused' } as const
export type KeyringMove = (typeof KeyringMove)[keyof typeof KeyringMove]
export function moveToKeyring(file = envFile(), keyring: Keyring | null = keyringNow()): KeyringMove {
  const token = parseEnv(readTextFile(file, log, 'env file unreadable') ?? '').JIRA_API_TOKEN
  if (!token) return KeyringMove.None
  if (!keyring) return KeyringMove.NoKeyring
  writeEnv({ JIRA_API_TOKEN: token }, file, exampleFile(), keyring)
  return inKeyring(parseEnv(readTextFile(file, log, 'env file unreadable') ?? '')) ? KeyringMove.Moved : KeyringMove.Refused
}

export function writeEnv(changes: JiraValues, file = envFile(), example = exampleFile(), keyring: Keyring | null = keyringNow()): void {
  for (const [key, value] of Object.entries(changes) as [JiraKey, string | null | undefined][]) {
    if (!JIRA_KEYS.includes(key)) throw new Error(`${key} isn’t a Jira key`)
    const problem = value ? envValueProblem(key, value) : null
    if (problem) throw new Error(problem)
  }
  const read = (f: string): string => {
    try {
      return readFileSync(f, 'utf8')
    } catch (err) {
      if (errCode(err) === 'ENOENT') return ''
      throw new Error(`Couldn’t read ${f}, so nothing was saved: ${errorMessage(err)}`)
    }
  }
  const before = existsSync(file) ? read(file) : read(example)
  const was = parseEnv(before)
  const lines: Partial<Record<string, string | null>> = { ...changes }
  let store = ''
  const token = changes.JIRA_API_TOKEN
  if (token !== undefined) {
    held.delete(file)
    const wasKept = was[TOKEN_STORE] === 'keyring'
    if (token && keyring?.set(TOKEN_ACCOUNT, TOKEN_LABEL, token)) {
      lines.JIRA_API_TOKEN = null
      lines[TOKEN_STORE] = 'keyring'
      store = 'keyring'
    } else {
      if (wasKept) keyring?.clear(TOKEN_ACCOUNT)
      if (TOKEN_STORE in was) lines[TOKEN_STORE] = null
      store = token ? 'file' : 'none'
    }
  }
  writeAtomic(file, setEnvLines(before, lines), 0o600)
  log.info('env written', { path: file, keys: Object.keys(changes).filter(k => changes[k as JiraKey] !== undefined), ...(store ? { store } : {}) })
}
