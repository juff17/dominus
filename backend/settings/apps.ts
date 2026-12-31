import { statSync } from 'node:fs'
import { basename, delimiter, join } from 'node:path'

import { expandHome, isRunnable } from '../core/paths.ts'
import { t } from '../core/text.ts'

export type TerminalApp = { name: string; args: readonly string[] }

export const TERMINALS: Readonly<Record<string, TerminalApp>> = {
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

export const TERMINAL_IDS = ['ghostty', 'konsole', 'gnome-terminal', 'kitty', 'alacritty', 'wezterm', 'foot', 'xfce4-terminal', 'terminator', 'xterm'] as const
export type TerminalId = (typeof TERMINAL_IDS)[number]
export const isTerminalId = (id: string): id is TerminalId => TERMINAL_IDS.some(known => known === id)

export const terminalApp = (path: string): TerminalApp | undefined => TERMINALS[basename(path)]

export type EditorApp = {
  name: string
  cmds: readonly string[]
  line: readonly string[]
  window: { new?: readonly string[]; reuse?: readonly string[] }
  titles: readonly string[]
}

const VS_CODE_WINDOW = { new: ['-n'], reuse: ['-r'] }

export const EDITORS = {
  code: { name: 'VS Code', cmds: ['code', 'code-oss'], line: ['-g'], window: VS_CODE_WINDOW, titles: ['Visual Studio Code', 'Code - OSS'] },
  cursor: { name: 'Cursor', cmds: ['cursor'], line: ['-g'], window: VS_CODE_WINDOW, titles: ['Cursor'] },
  codium: { name: 'VSCodium', cmds: ['codium'], line: ['-g'], window: VS_CODE_WINDOW, titles: ['VSCodium'] },
  zed: { name: 'Zed', cmds: ['zed', 'zeditor'], line: [], window: { new: ['-n'], reuse: ['-r'] }, titles: [] },
  sublime: { name: 'Sublime Text', cmds: ['subl'], line: [], window: { new: ['-n'] }, titles: [] },
} as const satisfies Record<string, EditorApp>

export type EditorId = keyof typeof EDITORS
export const EDITOR_IDS = Object.keys(EDITORS) as EditorId[]

export const editorApp = (path: string): EditorApp | undefined => Object.values(EDITORS).find(e => (e.cmds as readonly string[]).includes(basename(path)))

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
  if (!st) return t('settings.apps.missing', { path })
  if (!st.isFile()) return t('settings.apps.notFile', { path })
  return isRunnable(full) ? null : t('settings.apps.notExecutable', { path })
}
