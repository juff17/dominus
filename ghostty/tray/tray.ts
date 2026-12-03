#!/usr/bin/env node
// The tray's view of agentd, as JSON for the panel widget.
//   tray.ts snapshot           print the items once; keeps agentd running
//   tray.ts seen [<id>…]       mark those items as seen, or every current item
//   tray.ts act <action> <id>  run a row's button; prints the result
//   tray.ts hub                show the hub; prints the result
//   tray.ts text               text.json's widget section, as JSON
//   tray.ts watch              print a snapshot on every change, for testing
// The widget runs `snapshot` every Settings › Tray poll seconds while it's
// open, something needs you or broke, or a row's action runs, and every 10 s
// while it's shut and nothing does (reply.js pollInterval). Each is a cold
// start, so what only an action needs (tmux, the popup, answering a prompt)
// loads only when one runs.

import { follow, readState } from '../agents/client.ts'
import { logCrashes } from '../core/crash.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t, text } from '../core/text.ts'
import { act, fail, keptAlive, markSeen, showHub, snapshot } from '../services/inbox/inbox.ts'

export { type ActResult, type Snapshot, type WidgetSettings, TRAY_CLIENT, act, keptAlive, markSeen, snapshot, staleness, widgetSettings } from '../services/inbox/inbox.ts'

const log = logger('tray')

// ------------------------------------------------------------ the command

const print = (value: unknown, indent?: number) => process.stdout.write(`${JSON.stringify(value, null, indent)}\n`)

const COMMANDS: Record<string, () => unknown> = {
  snapshot: () =>
    log.span(
      'snapshot',
      {},
      () => {
        keptAlive()
        print(snapshot(readState()))
      },
      { level: 'debug' },
    ),
  // The widget names the rows it drew; the CLI names none, for all of them.
  seen: () => void markSeen(process.argv.slice(3)),
  act: () => act(process.argv[3] ?? '', process.argv[4] ?? '').then(r => print(r)),
  hub: () =>
    showHub().then(r => {
      log.info('hub shown', { ok: r.ok, message: r.message })
      print(r)
    }),
  text: () => print(text('widget')),
  watch: () => follow(state => print(snapshot(state), 2)),
}

// act and hub answer the widget with JSON whatever happens: a failure is
// logged and printed as a result that didn't work, rather than a stack the
// widget can't read.
async function main(cmd: string): Promise<void> {
  try {
    await COMMANDS[cmd]()
  } catch (err) {
    // act logged its own failure, with the action and id.
    if (cmd !== 'act') log.error('command failed', { cmd, err })
    process.exitCode = 1
    if (cmd === 'act' || cmd === 'hub') print(fail(t('tray.act.failed', { err: errorMessage(err) })))
  }
}

if (import.meta.main) {
  logCrashes(log)
  const cmd = process.argv[2] ?? ''
  if (Object.hasOwn(COMMANDS, cmd)) await main(cmd)
  else {
    process.stderr.write('tray.ts snapshot | seen | act <allow|deny|go|dismiss> <id> | hub | text | watch\n')
    process.exit(1)
  }
}
