#!/usr/bin/env node
import { type ApiReply, WAIT_MS, call, ensureApi, events } from '../../backend/core/api.ts'
import { logCrashes } from '../../backend/core/crash.ts'
import { errorMessage, logger } from '../../backend/core/log.ts'
import { t, text } from '../../backend/core/text.ts'

const log = logger('tray')

export type ActResult = { ok: boolean; message: string; raise?: boolean; layout?: string }

export type Deps = {
  call: (method: string, path: string, body?: unknown, long?: boolean) => Promise<ApiReply>
  ensure: () => Promise<boolean>
  print: (value: unknown) => void
  say: (line: string) => void
  follow: (onEvent: (e: { type: string }) => void) => void
}

const fail = (message: string): ActResult => ({ ok: false, message })

function body(r: ApiReply): Record<string, unknown> {
  const b = (typeof r.body === 'object' && r.body !== null ? r.body : {}) as Record<string, unknown>
  if (r.status === 200) return b
  throw new Error(String(b.detail ?? b.title ?? `dominusd answered ${r.status}`))
}

const shown = (b: Record<string, unknown>): ActResult => ({
  ok: Boolean(b.isOk),
  message: String(b.message ?? ''),
  ...(b.shouldRaise ? { raise: true } : {}),
  ...(typeof b.layout === 'string' && b.layout ? { layout: b.layout } : {}),
})

async function snapshot(d: Deps): Promise<void> {
  if (!(await d.ensure())) throw new Error(t('api.down'))
  d.print(body(await d.call('GET', '/v1/tray')))
}

export function commands(d: Deps): Record<string, (args: string[]) => Promise<unknown>> {
  return {
    snapshot: () => log.span('snapshot', {}, () => snapshot(d), { level: 'debug', failLevel: 'debug' }),
    seen: async ids => {
      if (!(await d.ensure())) throw new Error(t('api.down'))
      return body(await d.call('POST', '/v1/tray/seen', { itemIds: ids }))
    },
    act: async ([action = '', id = '']) => {
      if (!(await d.ensure())) throw new Error(t('api.down'))
      const r = shown(body(await d.call('POST', '/v1/tray/act', { action, itemId: id }, true)))
      log.info('action ran', { action, id, ok: r.ok, message: r.message })
      d.print(r)
    },
    desktop: async () => {
      if (!(await d.ensure())) throw new Error(t('api.down'))
      const r = shown(body(await d.call('POST', '/v1/desktop/open')))
      log.info('desktop opened', { ok: r.ok, message: r.message })
      d.print(r)
    },
    text: async () => d.print(text('widget')),
    watch: async () =>
      d.follow(async e => {
        if (e.type !== 'snapshot') return
        try {
          d.print(body(await d.call('GET', '/v1/tray')))
        } catch (err) {
          log.warn('tray read failed', { err })
        }
      }),
  }
}

export async function main(d: Deps, cmd: string, args: string[]): Promise<number> {
  try {
    await commands(d)[cmd](args)
    return 0
  } catch (err) {
    if (cmd === 'snapshot') {
      log.warn('tray not read', { err: errorMessage(err) })
      d.say(errorMessage(err))
      return 1
    }
    log.error('command failed', { cmd, args, err })
    if (cmd === 'act' || cmd === 'desktop') d.print(fail(t('tray.act.failed', { err: errorMessage(err) })))
    return 1
  }
}

const deps = (): Deps => ({
  call: (method, path, b, long) => call(method, path, b, undefined, long ? { timeoutMs: WAIT_MS } : {}),
  ensure: () => ensureApi(),
  print: value => process.stdout.write(`${JSON.stringify(value)}\n`),
  say: line => process.stdout.write(`${line}\n`),
  follow: onEvent => void events(onEvent),
})

if (import.meta.main) {
  logCrashes(log)
  const [cmd = '', ...args] = process.argv.slice(2)
  if (Object.hasOwn(commands(deps()), cmd)) process.exitCode = await main(deps(), cmd, args)
  else {
    process.stderr.write('tray.ts snapshot | seen [<id>…] | act <allow|deny|go|dismiss|…> <id> | hub | text | watch\n')
    process.exit(1)
  }
}
