import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import { logger } from '../../core/log.ts'
import { readJsonFile, rec } from '../../core/json.ts'
import { expandHome } from '../../core/paths.ts'
import { onPath } from '../../core/forge.ts'

const log = logger('monitors')

export const SOURCES = ['docker', 'kubernetes', 'elastic'] as const
export type Source = (typeof SOURCES)[number]
export type Remote = Exclude<Source, 'docker'>
export const LOCAL = 'local'

export type Blocked = Partial<Record<Remote, 'kubectl' | 'kubeconfig' | 'elastic'>>

export const matchesAny = (name: string, patterns: readonly string[]): boolean =>
  patterns.some(p => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(name))

export function kubeconfigs(setting: string, env: string | undefined, home: string): string[] {
  const files = [setting ? expandHome(setting) : '', ...(env ?? '').split(delimiter)].filter(Boolean)
  return files.length ? [...new Set(files)] : [join(home, '.kube', 'config')]
}

const ELASTIC = /elastic|kibana/i

export function mcpServers(claudeJson: string, folder: string): string[] {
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
