// Terminals for the Session view: each runs a program through ptybridge.py, its
// output sent to the window that opened it.

import { type ChildProcessByStdio, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { errorMessage, logger } from '../../../ghostty/core/log.ts'

const log = logger('desktop')

type Term = { child: ChildProcessByStdio<Writable, Readable, Readable>; ctl: Writable }
const terms = new Map<string, Term>()

export type Sink = { data: (id: string, text: string) => void; exit: (id: string, code: number | null) => void }

export function open(id: string, argv: string[], cwd: string, cols: number, rows: number, sink: Sink): void {
  close(id)
  // No program: the user's shell, as the Shell tab opens.
  if (!argv.length) argv = [process.env.SHELL || 'bash', '-l']
  const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  delete env.ELECTRON_RUN_AS_NODE
  // A folder removed since (a worktree gone, the agent still listed) would
  // fail the spawn as "python3 ENOENT": it opens at home and says so.
  const gone = !existsSync(cwd)
  // -I: Python's isolated mode, so nothing beside the script or in the
  // environment changes which modules it imports.
  const child = spawn('python3', ['-I', join(import.meta.dirname, 'ptybridge.py'), ...argv], { cwd: gone ? homedir() : cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }) as unknown as ChildProcessByStdio<Writable, Readable, Readable>
  const ctl = (child.stdio as unknown as Writable[])[3]
  const t: Term = { child, ctl }
  terms.set(id, t)
  log.info('terminal opened', { id, cmd: argv, path: cwd })
  // A write to a bridge that already exited fails with EPIPE; unhandled, that
  // error would take the whole app down. The exit handler says what ended.
  for (const [name, s] of [['ctl', ctl], ['stdin', child.stdin]] as const) s.on('error', err => log.warn('terminal write failed', { id, stream: name, err: errorMessage(err) }))
  ctl.write(`${cols} ${rows}\n`)
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  // Only while it's still the terminal under this id: one closed or
  // replaced says nothing to the window, whose new terminal may have the id.
  const mine = () => terms.get(id) === t
  if (gone) sink.data(id, `\x1b[2m${cwd} is gone: opened in your home folder\x1b[0m\r\n`)
  child.stdout.on('data', (s: string) => mine() && sink.data(id, s))
  child.stderr.on('data', (s: string) => mine() && sink.data(id, s))
  child.on('error', err => {
    log.error('terminal failed', { id, err: errorMessage(err) })
    if (!mine()) return
    sink.data(id, `\r\n${errorMessage(err)}\r\n`)
    // Never started (no python3): no exit comes, so it ends here.
    if (child.pid === undefined) {
      terms.delete(id)
      sink.exit(id, null)
    }
  })
  // Its output can still be on the way when it exits (a command that failed
  // at once says why last): the end goes once both streams are read out, or
  // a second on at most.
  const readOut = (r: Readable) => new Promise<void>(done => (r.readableEnded || r.destroyed ? done() : r.once('close', () => done())))
  child.on('exit', code => {
    log.info('terminal closed', { id, exit: code })
    // The resize channel ends with the bridge, whatever it started that
    // still runs.
    t.ctl.destroy()
    const cap = new Promise<void>(done => setTimeout(done, 1000).unref())
    void Promise.race([Promise.all([readOut(child.stdout), readOut(child.stderr)]), cap]).then(() => {
      if (!mine()) return
      terms.delete(id)
      sink.exit(id, code)
    })
  })
}

export function write(id: string, data: string): void {
  terms.get(id)?.child.stdin.write(data)
}

export function resize(id: string, cols: number, rows: number): void {
  terms.get(id)?.ctl.write(`${cols} ${rows}\n`)
}

export function close(id: string): void {
  const t = terms.get(id)
  if (!t) return
  terms.delete(id)
  t.child.stdin.end()
  t.ctl.destroy()
  t.child.kill('SIGHUP')
}

export function closeAll(): void {
  for (const id of [...terms.keys()]) close(id)
}
