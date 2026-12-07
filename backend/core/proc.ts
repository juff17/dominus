// run() never throws: it resolves to what happened, so a caller decides what
// a failure means.

import { type ExecFileOptions, execFile, spawnSync } from 'node:child_process'

// err is stderr, else the error's message. exit is null when it didn't run or
// a signal ended it.
export type RunResult = { ok: boolean; out: string; err: string; exit: number | null; code?: string }
export type Runner = (args: string[], opts?: ExecFileOptions) => Promise<RunResult>
export type SyncOptions = { maxBuffer?: number; timeout?: number }
export type SyncRunner = (args: string[], opts?: SyncOptions) => RunResult

// stdin is closed and stderr piped so neither reaches the terminal the screen
// draws on.
export const runSync: SyncRunner = ([cmd = '', ...args], { maxBuffer, timeout } = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer, timeout })
  return {
    ok: !r.error && r.status === 0,
    out: r.stdout ?? '',
    err: (r.stderr || r.error?.message || '').trim(),
    exit: r.status,
    // Why it didn't run or was cut off (ENOBUFS past maxBuffer, ETIMEDOUT),
    // which stderr can hide.
    ...((r.error as NodeJS.ErrnoException | undefined)?.code ? { code: (r.error as NodeJS.ErrnoException).code } : {}),
  }
}

type Detachable = { on(event: 'error', fn: (err: Error) => void): unknown; unref(): void }
export type DetachedSpawn = (cmd: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => Detachable

// fn over items, at most n at a time, the results in the items' order.
export async function pool<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  return out
}

export const run: Runner = (args, opts = {}) =>
  new Promise(resolve => {
    const child = execFile(args[0], args.slice(1), { ...opts, encoding: 'utf8' }, (err, out, errOut) =>
      resolve({
        ok: !err,
        out: out ?? '',
        err: (errOut || err?.message || '').trim(),
        exit: err ? (typeof err.code === 'number' ? err.code : null) : 0,
        // Stopped at opts.timeout, which a caller tells apart from a failure.
        ...(err?.killed && opts.timeout ? { code: 'ETIMEDOUT' } : {}),
      }),
    )
    // Nothing comes on stdin: a program that reads it when it isn't a
    // terminal (claude -p) would otherwise wait for it.
    child.stdin?.end()
  })
