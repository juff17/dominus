import { basename } from 'node:path'

import { expandHome } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { TERMINALS, TERMINAL_IDS, type TerminalId, isTerminalId, onPath, problemWith, splitArgs, terminalApp } from './apps.ts'
import type { Settings } from './catalog.ts'

export const TerminalChoice = { Auto: 'auto', Other: 'other' } as const
export type TerminalChoice = (typeof TerminalChoice)[keyof typeof TerminalChoice] | TerminalId

export const terminalName = (path: string): string => terminalApp(path)?.name ?? (basename(path) || t('settings.terminal.unnamed'))

export type Terminal = { choice: TerminalChoice; name: string; path: string; args: string[]; problem: string | null }

export function terminalOf(s: Pick<Settings, 'terminal.app' | 'terminal.path' | 'terminal.args'>, find = onPath): Terminal {
  const choice = s['terminal.app']
  if (choice === TerminalChoice.Other) return otherTerminal(s['terminal.path'], s['terminal.args'])
  const id = choice === TerminalChoice.Auto ? TERMINAL_IDS.find(known => find(known)) : choice
  if (!id) return { choice, name: t('settings.terminal.unnamed'), path: '', args: [], problem: t('settings.terminal.noneFound') }
  const { name, args } = TERMINALS[id]
  const path = find(id)
  return { choice, name, path, args: [...args], problem: path ? null : t('settings.terminal.notOnPath', { terminal: name }) }
}

function otherTerminal(path: string, args: string): Terminal {
  const choice = TerminalChoice.Other
  if (!path) return { choice, name: t('settings.terminal.unnamed'), path, args: [], problem: t('settings.terminal.noPath') }
  return { choice, name: terminalName(path), path: expandHome(path), args: splitArgs(args), problem: problemWith(path) }
}

export function withoutInstaller(saved: Record<string, unknown>, find = onPath): Record<string, unknown> {
  if (saved['terminal.app'] !== 'installer') return saved
  const path = saved['terminal.installer']
  if (typeof path !== 'string' || !path) return { ...saved, 'terminal.app': TerminalChoice.Auto }
  const id = basename(path)
  if (isTerminalId(id) && find(id) === path) return { ...saved, 'terminal.app': id }
  return { ...saved, 'terminal.app': TerminalChoice.Other, 'terminal.path': path, 'terminal.args': (terminalApp(path)?.args ?? ['-e']).join(' ') }
}
