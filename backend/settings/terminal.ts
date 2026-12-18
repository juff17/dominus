import { basename } from 'node:path'

import { expandHome } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { TERMINALS, onPath, problemWith, splitArgs, terminalApp } from './apps.ts'
import type { Settings } from './catalog.ts'

export const TerminalChoice = { Ghostty: 'ghostty', Installer: 'installer', Other: 'other' } as const
export type TerminalChoice = (typeof TerminalChoice)[keyof typeof TerminalChoice]
export const TERMINAL_CHOICES: readonly TerminalChoice[] = Object.values(TerminalChoice)

export const terminalName = (path: string): string => terminalApp(path)?.name ?? (basename(path) || t('settings.terminal.unnamed'))

export type Terminal = { choice: TerminalChoice; name: string; path: string; args: string[]; problem: string | null }

export function terminalOf(s: Pick<Settings, 'terminal.app' | 'terminal.installer' | 'terminal.path' | 'terminal.args'>, find = onPath): Terminal {
  const choice = s['terminal.app']
  if (choice === TerminalChoice.Ghostty) {
    const path = find('ghostty')
    return { choice, name: TERMINALS.ghostty.name, path, args: [...TERMINALS.ghostty.args], problem: path ? null : t('settings.terminal.noGhostty') }
  }
  const path = choice === TerminalChoice.Installer ? s['terminal.installer'] : s['terminal.path']
  if (!path) return { choice, name: t('settings.terminal.unnamed'), path, args: [], problem: t(choice === TerminalChoice.Installer ? 'settings.terminal.noInstaller' : 'settings.terminal.noPath') }
  const args = choice === TerminalChoice.Other ? splitArgs(s['terminal.args']) : [...(terminalApp(path)?.args ?? ['-e'])]
  return { choice, name: terminalName(path), path: expandHome(path), args, problem: problemWith(path) }
}
