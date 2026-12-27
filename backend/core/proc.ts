import { type ExecFileOptions, type SpawnSyncReturns, execFile, spawnSync } from 'node:child_process'

export type RunResult = { ok: boolean; out: string; err: string; exit: number | null; code?: string }
export type Runner = (args: string[], opts?: ExecFileOptions) => Promise<RunResult>
export type SyncOptions = { maxBuffer?: number; timeout?: number }
export type SyncRunner = (args: string[], opts?: SyncOptions) => RunResult

const notStarted = (err: unknown): RunResult => ({ ok: false, out: '', err: err instanceof Error ? err.message : String(err), exit: null })

export const runSync: SyncRunner = ([cmd = '', ...args], { maxBuffer, timeout } = {}) => {
  let r: SpawnSyncReturns<string>
  try {
    r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer, timeout })
  } catch (err) {
    return notStarted(err)
  }
  return {
    ok: !r.error && r.status === 0,
    out: r.stdout ?? '',
    err: (r.stderr || r.error?.message || '').trim(),
    exit: r.status,
    ...((r.error as NodeJS.ErrnoException | undefined)?.code ? { code: (r.error as NodeJS.ErrnoException).code } : {}),
  }
}

type Detachable = { on(event: 'error', fn: (err: Error) => void): unknown; unref(): void }
export type DetachedSpawn = (cmd: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => Detachable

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
  new Promise<RunResult>(resolve => {
    const child = execFile(args[0], args.slice(1), { ...opts, encoding: 'utf8' }, (err, out, errOut) =>
      resolve({
        ok: !err,
        out: out ?? '',
        err: (errOut || err?.message || '').trim(),
        exit: err ? (typeof err.code === 'number' ? err.code : null) : 0,
        ...(err?.killed && opts.timeout ? { code: 'ETIMEDOUT' } : {}),
      }),
    )
    child.stdin?.end()
  }).catch(notStarted)
