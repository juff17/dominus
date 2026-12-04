// Where the Logs view's environments can be watched from: Docker for local,
// Kubernetes or Elastic for the rest. Only files are read: PATH for kubectl,
// the kubeconfig's, and Claude Code's MCP settings for an Elastic server.
// Nothing reaches a cluster or Elastic, and the skill picks the kube context.

import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import { logger } from '../../core/log.ts'
import { readJsonFile, rec } from '../../core/json.ts'
import { expandHome } from '../../core/paths.ts'
import { onPath } from '../../core/forge.ts'

const log = logger('monitors')

// Where a log watcher can read from; every list of them is this one.
export const SOURCES = ['docker', 'kubernetes', 'elastic'] as const
export type Source = (typeof SOURCES)[number]
export type Remote = Exclude<Source, 'docker'>
export const REMOTES: readonly Remote[] = ['kubernetes', 'elastic']
export const LOCAL = 'local'

// Why a remote source is grayed out; a source missing from it can be used.
export type Blocked = Partial<Record<Remote, 'kubectl' | 'kubeconfig' | 'elastic'>>

// Globs with * and ?.
export const matchesAny = (name: string, patterns: readonly string[]): boolean =>
  patterns.some(p => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(name))

// As kubectl reads them: Settings' file and every one $KUBECONFIG names,
// else ~/.kube/config.
export function kubeconfigs(setting: string, env: string | undefined, home: string): string[] {
  const files = [setting ? expandHome(setting) : '', ...(env ?? '').split(delimiter)].filter(Boolean)
  return files.length ? [...new Set(files)] : [join(home, '.kube', 'config')]
}

const ELASTIC = /elastic|kibana/i

// Servers' names from Claude Code's three scopes: user and local in
// ~/.claude.json (local under the folder's project), project in the folder's
// .mcp.json. A file that is missing or broken has none.
export function mcpServers(claudeJson: string, folder: string): string[] {
  // A broken file is logged: Elastic shows as not set up, which it may be
  // why.
  const names = (file: string, pick: (o: Record<string, unknown>) => unknown): string[] => {
    const servers = pick(rec(readJsonFile(file, log, 'mcp settings unreadable')))
    return servers && typeof servers === 'object' ? Object.keys(servers) : []
  }
  const at = (o: unknown, ...keys: string[]): unknown => keys.reduce<unknown>(
    (x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined),
    o,
  )
  return [
    ...names(claudeJson, o => o.mcpServers),
    ...(folder ? names(claudeJson, o => at(o, 'projects', folder, 'mcpServers')) : []),
    ...(folder ? names(join(folder, '.mcp.json'), o => o.mcpServers) : []),
  ]
}

export type SourcesInput = { path: string | undefined; kubeconfigs: readonly string[]; claudeJson: string; folder: string }

export function blockedSources({ path, kubeconfigs: files, claudeJson, folder }: SourcesInput): Blocked {
  const blocked: Blocked = {}
  if (!onPath('kubectl', path)) blocked.kubernetes = 'kubectl'
  else if (!files.some(f => existsSync(f))) blocked.kubernetes = 'kubeconfig'
  if (!mcpServers(claudeJson, folder).some(n => ELASTIC.test(n))) blocked.elastic = 'elastic'
  return blocked
}
