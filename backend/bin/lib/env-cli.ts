import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'

import { TEST_ENV, readTestEnv } from '../../agents/test-env.ts'
import { logCrashes } from '../../core/crash.ts'
import { logger } from '../../core/log.ts'
import { redactor } from '../../core/redact.ts'

const log = logger('environments')

const USAGE = 'Usage: dominus-env -- <command> [arguments]\nRuns one command with the variables of the environment this session was started with. Secrets in its output show as their names.\n'
const NONE = 'dominus-env: this session was started without a test environment. Ask the user to start a new reviewer with one picked.\n'
const GONE = "dominus-env: this session's test environment is gone, as after a restart of the computer. Ask the user to start a new reviewer with one picked.\n"

const LEFT_OPEN_MS = 1000

type Streams = { out: Writable; err: Writable }

type Relay = { closed: Promise<void>; quietFor: () => number; flush: () => void }

function relay(from: Readable, to: Writable, clean: ReturnType<typeof redactor>): Relay {
  let last = performance.now()
  let isFlushed = false
  let write = (_: Buffer): void => {}
  const flush = () => {
    if (isFlushed) return
    isFlushed = true
    write(clean.end())
  }
  const closed = new Promise<void>(resolve => {
    write = (bytes: Buffer) => {
      if (bytes.length && !to.write(bytes)) {
        from.pause()
        to.once('drain', () => from.resume())
      }
    }
    from.on('data', (chunk: Buffer) => {
      last = performance.now()
      write(clean.push(chunk))
    })
    from.on('close', () => {
      flush()
      resolve()
    })
  })
  return { closed, quietFor: () => (from.isPaused() ? 0 : performance.now() - last), flush }
}

async function drained(relays: readonly Relay[]): Promise<void> {
  let isClosed = false
  void Promise.all(relays.map(r => r.closed)).then(() => {
    isClosed = true
  })
  do await sleep(5)
  while (!isClosed && relays.some(r => r.quietFor() < LEFT_OPEN_MS))
  for (const r of relays) r.flush()
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv = process.env, { out, err }: Streams = { out: process.stdout, err: process.stderr }): Promise<number> {
  const cmd = argv[0] === '--' ? argv.slice(1) : argv
  if (!cmd.length || (argv[0] !== '--' && cmd[0].startsWith('-'))) {
    err.write(USAGE)
    return 2
  }
  const dir = env[TEST_ENV]
  const testEnv = dir ? readTestEnv(dir) : null
  if (!testEnv) {
    err.write(dir ? GONE : NONE)
    return 2
  }
  const secrets = testEnv.values.filter(v => v.isSecret)
  const plain = testEnv.values.filter(v => !v.isSecret && v.value).map(v => v.value)
  const childEnv: NodeJS.ProcessEnv = { ...env, ...Object.fromEntries(testEnv.values.map(v => [v.name, v.value])) }
  delete childEnv[TEST_ENV]
  delete childEnv.PLAYWRIGHT_MCP_SECRETS_FILE
  const started = performance.now()
  const child = spawn(cmd[0], cmd.slice(1), { env: childEnv, stdio: ['inherit', 'pipe', 'pipe'] })
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  const forward = (signal: NodeJS.Signals) => void child.kill(signal)
  for (const s of signals) process.on(s, forward)
  const readerGone = (e: NodeJS.ErrnoException) => {
    log.debug('output closed', { err: e.message })
    child.stdout.resume()
    child.stderr.resume()
    child.kill('SIGPIPE')
  }
  out.on('error', readerGone)
  err.on('error', readerGone)
  const relays = [relay(child.stdout, out, redactor(secrets, plain)), relay(child.stderr, err, redactor(secrets, plain))]
  const exit = await new Promise<number>(resolve => {
    child.on('error', (e: NodeJS.ErrnoException) => {
      err.write(`dominus-env: ${cmd[0]} didn't start: ${e.code === 'ENOENT' ? 'no such command' : (e.code ?? 'failed')}\n`)
      resolve(127)
    })
    child.on('exit', (code, signal) => resolve(code ?? 128 + (signal ? constants.signals[signal] : 1)))
  })
  if (child.pid) await drained(relays)
  for (const s of signals) process.off(s, forward)
  log.info('command ran', { env: testEnv.name, exit, ms: Math.round(performance.now() - started) })
  return exit
}

if (import.meta.main) {
  logCrashes(log)
  process.exit(await main(process.argv.slice(2)))
}
