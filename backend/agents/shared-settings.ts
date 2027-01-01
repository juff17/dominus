import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { CONF, currentLink, installRoot } from '../core/paths.ts'
import sharedFile from './claude-settings.json' with { type: 'json' }
import { READ_ONLY_DENY, withoutWrites } from './read-only.ts'
import { ROLE_ENV } from './roles.ts'

type Permissions = { defaultMode?: string; allow?: string[]; ask?: string[]; deny?: string[] }
export type ClaudeSettings = Record<string, unknown> & { env?: Record<string, string>; permissions?: Permissions }

function marketplaceDir(): string {
  const link = currentLink(installRoot())
  return existsSync(link) ? link : dirname(CONF)
}

export function sharedSettings(marketplace = marketplaceDir()): ClaudeSettings {
  const s = structuredClone(sharedFile)
  return { ...s, extraKnownMarketplaces: { ...s.extraKnownMarketplaces, dominus: { source: { source: 'directory', path: marketplace } } } }
}

const union = (...lists: (string[] | undefined)[]): string[] => [...new Set(lists.flatMap(l => l ?? []))]

function settingsOf(readOnly = false, env?: Record<string, string>): ClaudeSettings {
  const s = readOnly ? withoutWrites(sharedSettings()) : sharedSettings()
  return env ? { ...s, env: { ...s.env, ...env } } : s
}

export const agentSettings = (...args: Parameters<typeof settingsOf>): string => JSON.stringify(settingsOf(...args))

const NO_BROWSER = { enabledPlugins: { ...sharedFile.enabledPlugins, 'playwright@claude-plugins-official': false } }
export const draftSettings = (...args: Parameters<typeof settingsOf>): string => JSON.stringify({ ...settingsOf(...args), ...NO_BROWSER })

const MONITOR_WINDOW = { autoCompactWindow: 300_000 }
export const monitorSettings = (...args: Parameters<typeof settingsOf>): string =>
  JSON.stringify({
    ...settingsOf(...args),
    ...NO_BROWSER,
    ...MONITOR_WINDOW,
    modelSettings: Object.fromEntries(Object.entries(sharedFile.modelSettings).map(([model, own]) => [model, { ...own, ...MONITOR_WINDOW }])),
  })

const MCP = 'mcp__plugin_dominus_dominus__'
export const LogsRole = { Chat: 'chat', Watcher: 'watcher' } as const
export type LogsRole = (typeof LogsRole)[keyof typeof LogsRole]
const LOGS_TOOLS: Record<LogsRole, readonly string[]> = {
  chat: ['search_logs', 'service_status', 'answer_comment'],
  watcher: ['search_logs', 'service_status', 'update_watch', 'report', 'update_report', 'list_reports'],
}
const READERS = ['Read', 'Grep', 'Glob']
export const logsBuiltIns = (role: LogsRole): string => [...READERS, ...(role === LogsRole.Watcher ? ['Bash'] : [])].join(',')

const SEARCH_FOR_TOOLS = 'ToolSearch'
export function isLogsTool(role: LogsRole, command: string, tool: string, input: unknown): boolean {
  if (READERS.includes(tool) || tool === SEARCH_FOR_TOOLS) return true
  if (tool === 'Bash') return role === LogsRole.Watcher && command !== '' && typeof input === 'object' && input !== null && 'command' in input && input.command === command
  return LOGS_TOOLS[role].some(t => tool === `${MCP}${t}`)
}
export const isLogsRole = (v: string | undefined): v is LogsRole => v !== undefined && Object.hasOwn(LOGS_TOOLS, v)
const quoted = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`

export function logsSettings(role: LogsRole, o: { gate: string; command?: string; hook?: string }): string {
  const s = sharedSettings()
  const hook = o.hook ? [{ hooks: [{ type: 'command', command: o.hook, timeout: 5 }] }] : []
  return JSON.stringify({
    ...s,
    enabledPlugins: { 'dominus@dominus': true },
    env: { ...s.env, [ROLE_ENV]: 'logs' },
    permissions: {
      defaultMode: 'dontAsk',
      allow: [...READERS, ...LOGS_TOOLS[role].map(t => `${MCP}${t}`), ...(o.command ? [`Bash(${o.command})`] : [])],
      deny: union(s.permissions?.deny, [...READ_ONLY_DENY], ['Bash(kubectl *)', 'Bash(docker *)']),
    },
    hooks: {
      PreToolUse: [{ hooks: [{ type: 'command', command: `${quoted(o.gate)} ${role} ${quoted(o.command ?? '')} || exit 2`, timeout: 10 }] }],
      ...(o.hook ? { UserPromptSubmit: hook, SessionStart: hook.map(h => ({ matcher: 'compact|clear', ...h })) } : {}),
    },
  })
}
