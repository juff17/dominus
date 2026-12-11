import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { readTextFile } from '../core/json.ts'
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
