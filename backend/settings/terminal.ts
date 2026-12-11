import { accessSync, constants, statSync } from 'node:fs'
import { basename, delimiter, join } from 'node:path'

import { expandHome } from '../core/paths.ts'
import { t } from '../core/text.ts'
import type { Settings } from './catalog.ts'

export const TERMINAL_CHOICES = ['ghostty', 'installer', 'other'] as const
export type TerminalChoice = (typeof TERMINAL_CHOICES)[number]

type Form = { name: string; args: string[] }

export const FORMS: Record<string, Form> = {
  ghostty: { name: 'Ghostty', args: ['-e'] },
  konsole: { name: 'Konsole', args: ['-e'] },
  alacritty: { name: 'Alacritty', args: ['-e'] },
  xterm: { name: 'xterm', args: ['-e'] },
  'gnome-terminal': { name: 'GNOME Terminal', args: ['--'] },
  kitty: { name: 'kitty', args: [] },
  foot: { name: 'foot', args: [] },
  footclient: { name: 'foot', args: [] },
  wezterm: { name: 'WezTerm', args: ['start', '--'] },
  'xfce4-terminal': { name: 'Xfce Terminal', args: ['-x'] },
  terminator: { name: 'Terminator', args: ['-x'] },
}

export const formOf = (path: string): Form | undefined => FORMS[basename(path)]

export const terminalName = (path: string): string => formOf(path)?.name ?? (basename(path) || t('settings.terminal.unnamed'))

export const splitArgs = (text: string): string[] => text.split(/\s+/).filter(Boolean)

export function onPath(cmd: string, path = process.env.PATH ?? ''): string {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    const full = join(dir, cmd)
    if (!problemWith(full)) return full
  }
  return ''
}

export function problemWith(path: string): string | null {
  const full = expandHome(path)
  const st = statSync(full, { throwIfNoEntry: false })
  if (!st) return t('settings.terminal.missing', { path })
  if (!st.isFile()) return t('settings.terminal.notFile', { path })
  try {
    accessSync(full, constants.X_OK)
  } catch {
    return t('settings.terminal.notExecutable', { path })
  }
  return null
}

export type Terminal = { choice: TerminalChoice; name: string; path: string; args: string[]; problem: string | null }

export function terminalOf(s: Pick<Settings, 'terminal.app' | 'terminal.installer' | 'terminal.path' | 'terminal.args'>, find = onPath): Terminal {
  const choice = s['terminal.app']
  if (choice === 'ghostty') {
    const path = find('ghostty')
    return { choice, name: FORMS.ghostty.name, path, args: FORMS.ghostty.args, problem: path ? null : t('settings.terminal.noGhostty') }
  }
  const path = choice === 'installer' ? s['terminal.installer'] : s['terminal.path']
  if (!path) return { choice, name: t('settings.terminal.unnamed'), path, args: [], problem: t(choice === 'installer' ? 'settings.terminal.noInstaller' : 'settings.terminal.noPath') }
  const args = choice === 'other' ? splitArgs(s['terminal.args']) : (formOf(path)?.args ?? ['-e'])
  return { choice, name: terminalName(path), path: expandHome(path), args, problem: problemWith(path) }
}
