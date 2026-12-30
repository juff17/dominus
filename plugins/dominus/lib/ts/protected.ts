import contract from '../contract.json' with { type: 'json' }
import { lstatSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { type FileName, file as contractFile, fileEntry } from './contract.ts'
import { logger } from './log.ts'
import { hasCode, joinPath, lexists, resolve } from './pypath.ts'

const LOG = logger('approval_guard')

export const TEST_ENV_REASON =
  "A test environment's secrets are used by name only: an agent never reads the files that hold them. Run the " +
  "command that needs them as dominus-env -- <command>, and in the browser type the secret's name."

export const TEST_ENV_WORD = /\btest-env-secrets\b|\bdominus\/environment-secrets\.json\b|\$\{?(?:DOMINUS_TEST_ENV|PLAYWRIGHT_MCP_SECRETS_FILE)\b/

export function protectedFiles(name: FileName, reads = false): string[] {
  try {
    const env: Record<string, string | undefined> = { ...process.env }
    const found = [contractFile(name, env)]
    const override = fileEntry(name).override
    if (override) {
      const moved = env[override]
      delete env[override]
      if (moved) found.push(contractFile(name, env))
    }
    delete env.XDG_STATE_HOME
    delete env.XDG_RUNTIME_DIR
    const fallback = contractFile(name, env)
    if (!reads || lexists(fallback)) found.push(fallback)
    return [...new Set(found.map(resolve))]
  } catch (e) {
    if (!hasCode(e)) throw e
    LOG.warn('contract unreadable', { err: e })
    return []
  }
}

function idsIn(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch (e) {
    if (!hasCode(e)) throw e
    LOG.debug('test environments not listed', { err: e })
    return []
  }
}

const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false

export function testEnvFiles(): string[] {
  const config = process.env.XDG_CONFIG_HOME || joinPath(process.env.HOME || homedir(), '.config')
  const runs = protectedFiles('testEnvs', true)
  const held = runs.flatMap(dir => idsIn(dir).flatMap(id => ['values.json', 'secrets.env'].map(name => `${dir}/${id}/${name}`)))
  const linked = protectedFiles('testEnvSlots', true)
    .flatMap(dir => idsIn(dir).map(id => `${dir}/${id}/secrets.env`))
    .filter(isLink)
  const saved = joinPath(config, 'dominus/environment-secrets.json')
  return [...(lexists(saved) ? [resolve(saved)] : []), ...runs, ...held, ...linked]
}

const HEADER_SCRIPT = /\bmcp-headers(?:\.ts)?(?![\w.-])/
const PLAIN_PATH = String.raw`(?:[\w./~][\w./~-]*|'[\w./~][\w./~-]*'|"[\w./~][\w./~-]*")`
const PLAIN_COUNT = String.raw`(?:-[nc] ?\d+|-\d+)`
const LINE_RANGE = String.raw`(?:\d+(?:,\d+)?p|'\d+(?:,\d+)?p'|"\d+(?:,\d+)?p")`
const PLAIN_READ = new RegExp(`^ *(?:cat|(?:head|tail)(?: +${PLAIN_COUNT})?|sed +-n +${LINE_RANGE})(?: +${PLAIN_PATH})+ *$`)
const MCP_PORT = contract.ports.mcp
export const mcpWords = (command: string, env = process.env): RegExp[] => {
  const ports = [String(MCP_PORT.default), env[MCP_PORT.env] ?? ''].filter(p => /^\d{2,5}$/.test(p))
  return [...(PLAIN_READ.test(command) ? [] : [HEADER_SCRIPT]), new RegExp(`(?:127(?:\\.\\d+){3}|localhost|0\\.0\\.0\\.0|\\[::1?\\])[:/](?:${ports.join('|')})\\b|\\$\\{?${MCP_PORT.env}\\b`)]
}
