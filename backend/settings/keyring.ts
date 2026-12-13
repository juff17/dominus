import { spawnSync } from 'node:child_process'

import { logger } from '../core/log.ts'
import { onPath } from '../core/forge.ts'

const log = logger('settings')

export type Keyring = {
  get: (account: string) => string | null
  set: (account: string, label: string, secret: string) => boolean
  clear: (account: string) => boolean
}

export type Spawn = (cmd: string, args: string[], opts: { input?: string; timeout: number; encoding: 'utf8' }) => { status: number | null; stdout: string; error?: Error }

const SERVICE = 'dominus'
const attrs = (account: string): string[] => ['service', SERVICE, 'account', account]

export function secretTool(spawn: Spawn = spawnSync as unknown as Spawn, timeout = 15_000): Keyring {
  const call = (what: string, account: string, args: string[], input?: string) => {
    const started = Date.now()
    const r = spawn('secret-tool', args, { ...(input !== undefined ? { input } : {}), timeout, encoding: 'utf8' })
    const ok = !r.error && r.status === 0
    const fields = { id: account, op: what, ok, exit: r.status, ms: Date.now() - started, ...(r.error ? { err: r.error.message } : {}) }
    if (ok || what === 'lookup') log.debug('keyring called', fields)
    else log.warn('keyring call failed', fields)
    return { ok, out: r.stdout ?? '' }
  }
  return {
    get(account) {
      const r = call('lookup', account, ['lookup', ...attrs(account)])
      return r.ok && r.out ? r.out.replace(/\r?\n$/, '') : null
    },
    set(account, label, secret) {
      return call('store', account, ['store', `--label=${label}`, ...attrs(account)], secret).ok
    },
    clear(account) {
      return call('clear', account, ['clear', ...attrs(account)]).ok
    },
  }
}

export function systemKeyring(env: Record<string, string | undefined> = process.env): Keyring | null {
  if (env.DOMINUS_KEYRING === 'off' || env.NODE_TEST_CONTEXT) return null
  return onPath('secret-tool', env.PATH) ? secretTool() : null
}
