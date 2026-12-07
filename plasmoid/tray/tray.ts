#!/usr/bin/env node
// The KDE tray widget's command: what the widget shows and does, through
// dominusd's API (core/api.ts), as JSON on stdout.
//   tray.ts snapshot           print the rows once
//   tray.ts seen [<id>…]       mark those rows as seen, or every current one
//   tray.ts act <action> <id>  run a row's button; prints the result
//   tray.ts desktop            open the desktop app; prints the result
//   tray.ts text               text.json's widget section, as JSON
//   tray.ts watch              print a snapshot on every change, for testing
// The widget runs `snapshot` every Settings › Tray poll seconds while it's
// open, something needs you or broke, or a row's action runs, and every 10 s
// while it's shut and nothing does (reply.js pollInterval). Each is a cold
// start, so it only asks dominusd, which starts it when nothing answers.
// When dominusd won't start or answer, `snapshot` prints why as one line
// instead, and the widget keeps the rows it has and says it's not updating.

import { type ApiReply, WAIT_MS, call, ensureApi, events } from '../../backend/core/api.ts'
import { logCrashes } from '../../backend/core/crash.ts'
import { errorMessage, logger } from '../../backend/core/log.ts'
import { t, text } from '../../backend/core/text.ts'

const log = logger('tray')

// What the widget reads back from act and desktop (reply.js).
export type ActResult = { ok: boolean; message: string; raise?: boolean; layout?: string }

export type Deps = {
  // `long` is for a row's button, which dominusd answers once it's done: an
  // approval runs up to 3 minutes.
  call: (method: string, path: string, body?: unknown, long?: boolean) => Promise<ApiReply>
  ensure: () => Promise<boolean>
  print: (value: unknown) => void
  // One plain line for the widget to show, not JSON.
  say: (line: string) => void
  follow: (onEvent: (e: { type: string }) => void) => void
}

const fail = (message: string): ActResult => ({ ok: false, message })

// A reply that isn't a 200 is a problem: its detail says why.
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
    // main() logs a failed poll as the warn it is: it's tried again soon.
    snapshot: () => log.span('snapshot', {}, () => snapshot(d), { level: 'debug', failLevel: 'debug' }),
    // The widget names the rows it drew; the CLI names none, for all of them.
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
          // dominusd still starting (503) or gone: the next snapshot asks again.
          log.warn('tray read failed', { err })
        }
      }),
  }
}

// act and desktop answer the widget with JSON whatever happens: a failure is
// logged and printed as a result that didn't work, rather than a stack the
// widget can't read.
export async function main(d: Deps, cmd: string, args: string[]): Promise<number> {
  try {
    await commands(d)[cmd](args)
    return 0
  } catch (err) {
    // A snapshot fails on every poll while dominusd is down, and the widget
    // says so.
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
