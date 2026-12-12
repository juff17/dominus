import { spawn as nodeSpawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename } from 'node:path'

import { errorMessage } from '../core/log.ts'
import { expandHome } from '../core/paths.ts'
import { run } from '../core/proc.ts'
import { t } from '../core/text.ts'
import { EDITORS, type EditorApp, editorApp, onPath, problemWith, splitArgs } from './apps.ts'
import type { Settings } from './catalog.ts'

type EditorSettings = Pick<Settings, 'editor.app' | 'editor.command' | 'editor.window'>

export type Editor = { name: string; path: string; args: string[]; app: EditorApp | null; problem: string | null }

export function editorOf(s: Pick<Settings, 'editor.app' | 'editor.command'>, find = onPath): Editor {
  const choice = s['editor.app']
  if (choice !== 'other') {
    const app: EditorApp = EDITORS[choice]
    const path = app.cmds.map(c => find(c)).find(Boolean) ?? ''
    return { name: app.name, path, args: [], app, problem: path ? null : t('settings.editor.notOnPath', { editor: app.name, command: app.cmds[0] }) }
  }
  const [cmd = '', ...args] = splitArgs(s['editor.command'])
  if (!cmd) return { name: t('settings.editor.unnamed'), path: '', args: [], app: null, problem: t('settings.editor.noCommand') }
  const app = editorApp(cmd) ?? null
  const name = app?.name ?? basename(cmd)
  if (cmd.includes('/')) return { name, path: expandHome(cmd), args, app, problem: problemWith(cmd) }
  const path = find(cmd)
  return { name, path, args, app, problem: path ? null : t('settings.editor.notOnPath', { editor: name, command: cmd }) }
}

export function editorArgs(e: Editor, target: string, line: number, window: Settings['editor.window']): string[] {
  const win = window === 'default' ? [] : (e.app?.window[window] ?? [])
  const at = line > 0 && e.app ? [...e.app.line, `${target}:${line}`] : [target]
  return [...e.args, ...win, ...at]
}

export type Place = { dir: string } | { file: string; line?: number }
export type Plan = { name: string; cmd: string; args: string[]; target: string; titles: readonly string[] }
type Root = (dir: string) => Promise<string>

// fsmonitor off: the folder may be an agent's worktree, whose config the agent can write.
export async function gitRoot(dir: string): Promise<string> {
  const r = await run(['git', '-c', 'core.fsmonitor=false', '-C', dir, 'rev-parse', '--show-toplevel'], { timeout: 5000 })
  return (r.ok && r.out.trim()) || dir
}

const isDir = (p: string): boolean => !!statSync(p, { throwIfNoEntry: false })?.isDirectory()
const isFile = (p: string): boolean => !!statSync(p, { throwIfNoEntry: false })?.isFile()

export async function editorPlan(place: Place, s: EditorSettings, { find = onPath, root = gitRoot }: { find?: typeof onPath; root?: Root } = {}): Promise<Plan | { problem: string }> {
  if ('file' in place && !isFile(place.file)) return { problem: t('settings.editor.noFile', { file: place.file }) }
  if ('dir' in place && !isDir(place.dir)) return { problem: t('settings.editor.noFolder', { dir: place.dir }) }
  const e = editorOf(s, find)
  if (e.problem) return { problem: e.problem }
  const target = 'file' in place ? place.file : await root(place.dir)
  const line = 'file' in place ? (place.line ?? 0) : 0
  return { name: e.name, cmd: e.path, args: editorArgs(e, target, line, s['editor.window']), target, titles: e.app?.titles ?? [] }
}

type Started = { on(event: 'spawn', fn: () => void): unknown; on(event: 'error', fn: (err: Error) => void): unknown; unref(): void }
export type EditorSpawn = (cmd: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => Started

export function launch(plan: Plan, spawn: EditorSpawn = nodeSpawn): Promise<string> {
  return new Promise(resolve => {
    let child: Started
    try {
      child = spawn(plan.cmd, plan.args, { detached: true, stdio: 'ignore' })
    } catch (err) {
      resolve(errorMessage(err))
      return
    }
    child.on('error', err => resolve(err.message))
    child.on('spawn', () => {
      child.unref()
      resolve('')
    })
  })
}
