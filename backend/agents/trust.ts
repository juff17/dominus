import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { isRecord, readJson, readJsonFile, rec, records, writeAtomic } from '../core/json.ts'
import { type Logger, errorMessage, logger, onceLogger } from '../core/log.ts'
import { withFileLock } from '../core/state-file.ts'
import { t } from '../core/text.ts'
import { mainCheckoutOf } from './sandbox.ts'

const log = logger('trust')
const quiet = onceLogger(log)
const CLAUDE_LOCK = { staleMs: 10_000, timeoutMs: 3000 }

export type Brings = { what: string; file: string }
export type Untrusted = { folder: string; brings: Brings[] }

export const isUntrusted = (said: string): boolean => /Workspace not trusted\. Run `claude` in /.test(said)

export const claudeConfig = (env: NodeJS.ProcessEnv = process.env): string => join(env.CLAUDE_CONFIG_DIR || env.HOME || homedir(), '.claude.json')

const real = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function upwards(dir: string): string[] {
  const out = [dir]
  for (let d = dir; d !== dirname(d); d = dirname(d)) out.push(dirname(d))
  return out
}

const repoTop = (dir: string): string | undefined => upwards(dir).find(d => existsSync(join(d, '.git')))

export function trustRoot(dir: string): string {
  const at = real(dir)
  return mainCheckoutOf(at) ?? repoTop(at) ?? at
}

function covering(dir: string): string[] {
  const at = real(dir)
  const top = repoTop(at)
  const up = upwards(at)
  return [...(top ? up.slice(0, up.indexOf(top) + 1) : up), trustRoot(at)]
}

const hasTrust = (projects: Record<string, unknown>, dir: string): boolean => rec(projects[dir]).hasTrustDialogAccepted === true

export function isTrusted(dir: string, file = claudeConfig()): boolean {
  const projects = rec(rec(readJsonFile(file, quiet, 'claude config unreadable')).projects)
  return covering(dir).some(d => hasTrust(projects, d))
}

const HELPERS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'otelHeadersHelper', 'statusLine']
const SETTINGS = ['.claude/settings.json', '.claude/settings.local.json']

const bringing = (kind: 'hooks' | 'mcpServers' | 'allows' | 'helpers' | 'env', n: number, file: string): Brings[] => (n ? [{ what: t(`agents.trust.brings.${kind}`, { n }), file }] : [])

export function bringsOf(root: string): Brings[] {
  const read = (file: string): Record<string, unknown> => rec(readJsonFile(join(root, file), quiet, 'repo settings unreadable'))
  const settings = SETTINGS.flatMap(file => {
    const s = read(file)
    const hooks = Object.values(rec(s.hooks)).flatMap(records).flatMap(m => records(m.hooks))
    const allow = rec(s.permissions).allow
    return [
      ...bringing('hooks', hooks.length, file),
      ...bringing('helpers', HELPERS.filter(k => s[k]).length, file),
      ...bringing('env', Object.keys(rec(s.env)).length, file),
      ...bringing('allows', Array.isArray(allow) ? allow.length : 0, file),
    ]
  })
  return [...settings, ...bringing('mcpServers', Object.keys(rec(read('.mcp.json').mcpServers)).length, '.mcp.json')]
}

export function untrustedOf(dir: string, home = homedir(), file = claudeConfig()): Untrusted | null {
  const folder = trustRoot(dir)
  if (folder === real(home) || isTrusted(dir, file)) return null
  return { folder, brings: bringsOf(folder) }
}

export function trustFolder(dir: string, file = claudeConfig(), say: Pick<Logger, 'info' | 'error'> = log): void {
  const root = trustRoot(dir)
  try {
    withFileLock(
      file,
      () => {
        const r = readJson(file)
        if (!r.found && !r.missing) throw new Error(errorMessage(r.err))
        const config = r.found ? r.value : {}
        if (!isRecord(config) || (config.projects !== undefined && !isRecord(config.projects))) throw new Error(`${file} isn't in a form Dominus knows`)
        const projects = rec(config.projects)
        if (hasTrust(projects, root)) return
        writeAtomic(real(file), `${JSON.stringify({ ...config, projects: { ...projects, [root]: { ...rec(projects[root]), hasTrustDialogAccepted: true } } }, null, 2)}\n`)
      },
      CLAUDE_LOCK,
    )
  } catch (err) {
    say.error('folder not trusted', { path: root, err })
    throw new Error(t('agents.trust.notSaved', { folder: root, err: errorMessage(err) }))
  }
  say.info('folder trusted', { path: root })
}
