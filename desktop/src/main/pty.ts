import { type ChildProcess, type ChildProcessByStdio, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type Readable, Writable } from 'node:stream'
import { errorMessage, logger } from '../../../backend/core/log.ts'
import { ownedBy } from './owned.ts'

const log = logger('desktop')

type Term = { child: ChildProcessByStdio<Writable, Readable, Readable>; ctl: Writable }
const terms = ownedBy<Term>(t => {
  t.child.stdin.end()
  t.ctl.destroy()
  t.child.kill('SIGHUP')
})

export type Sink = { data: (id: string, text: string) => void; exit: (id: string, code: number | null) => void }

function controlOf(child: ChildProcess): Writable {
  const ctl = child.stdio[3]
  if (ctl instanceof Writable) return ctl
  child.kill('SIGHUP')
  throw new Error('the terminal has no resize pipe')
}

export function open(owner: number, id: string, argv: string[], cwd: string, cols: number, rows: number, sink: Sink): void {
  close(owner, id)
  if (!argv.length) argv = [process.env.SHELL || 'bash', '-l']
  const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  delete env.ELECTRON_RUN_AS_NODE
  const gone = cwd !== '' && !existsSync(cwd)
  const child = spawn('python3', ['-I', join(import.meta.dirname, 'ptybridge.py'), ...argv], { cwd: gone || !cwd ? homedir() : cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] })
  const ctl = controlOf(child)
  const t: Term = { child, ctl }
  terms.set(owner, id, t)
  log.info('terminal opened', { id, cmd: argv, path: cwd })
  for (const [name, s] of [['ctl', ctl], ['stdin', child.stdin]] as const) s.on('error', err => log.warn('terminal write failed', { id, stream: name, err: errorMessage(err) }))
  ctl.write(`${cols} ${rows}\n`)
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  const mine = () => terms.get(owner, id) === t
  if (gone) sink.data(id, `\x1b[2m${cwd} is gone: opened in your home folder\x1b[0m\r\n`)
  child.stdout.on('data', (s: string) => mine() && sink.data(id, s))
  child.stderr.on('data', (s: string) => mine() && sink.data(id, s))
  child.on('error', err => {
    log.error('terminal failed', { id, err: errorMessage(err) })
    if (!mine()) return
    sink.data(id, `\r\n${errorMessage(err)}\r\n`)
    if (child.pid === undefined) {
      terms.forget(owner, id)
      sink.exit(id, null)
    }
  })
  const readOut = (r: Readable) => new Promise<void>(done => (r.readableEnded || r.destroyed ? done() : r.once('close', () => done())))
  child.on('exit', code => {
    log.info('terminal closed', { id, exit: code })
    t.ctl.destroy()
    const cap = new Promise<void>(done => setTimeout(done, 1000).unref())
    void Promise.race([Promise.all([readOut(child.stdout), readOut(child.stderr)]), cap]).then(() => {
      if (!mine()) return
      terms.forget(owner, id)
      sink.exit(id, code)
    })
  })
}

export function write(owner: number, id: string, data: string): void {
  terms.get(owner, id)?.child.stdin.write(data)
}

export function resize(owner: number, id: string, cols: number, rows: number): void {
  terms.get(owner, id)?.ctl.write(`${cols} ${rows}\n`)
}

export const { close, closeOwned, closeAll } = terms
