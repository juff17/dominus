import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MOST_DROPS, STEADY_MS, watchConnection } from './connection.ts'
import { type Notices, SkewWhy, allWell, noticeBoard, showMet } from './notices.ts'

function board() {
  const sent: Notices[] = []
  return { sent, notices: noticeBoard(n => sent.push(n)) }
}

const waiting = (version: string) => ({ version, isInstalling: false })

test('a dismissed update stays hidden when the next check finds it again', () => {
  const { sent, notices } = board()
  notices.show({ kind: 'update', version: '0.1.2' })
  assert.deepEqual(notices.now().update, waiting('0.1.2'))
  notices.dismissUpdate()
  assert.equal(sent.at(-1)?.update, null)
  notices.show({ kind: 'update', version: '0.1.2' })
  assert.equal(notices.now().update, null)
  assert.equal(sent.length, 2, 'the window hears nothing about a dismissed update')
})

test('a newer release than the dismissed one shows', () => {
  const { notices } = board()
  notices.show({ kind: 'update', version: '0.1.2' })
  notices.dismissUpdate()
  notices.show({ kind: 'update', version: '0.1.3' })
  assert.deepEqual(notices.now().update, waiting('0.1.3'))
})

test('the next time the app opens from the tray, a dismissed update shows again', () => {
  const { notices } = board()
  notices.show({ kind: 'update', version: '0.1.2' })
  notices.dismissUpdate()
  notices.forgetDismissed()
  assert.equal(notices.now().update, null, 'it waits for the check to find it')
  notices.show({ kind: 'update', version: '0.1.2' })
  assert.deepEqual(notices.now().update, waiting('0.1.2'))
})

test('an update and a warning show side by side, and dismissing the update keeps the warning', () => {
  const { notices } = board()
  const skew = { kind: 'skew', why: 'differs', app: '0.1.1', daemon: '0.1.0' } as const
  notices.show(skew)
  notices.show({ kind: 'update', version: '0.1.2' })
  assert.deepEqual(notices.now(), { update: waiting('0.1.2'), warning: skew })
  notices.dismissUpdate()
  assert.deepEqual(notices.now(), { update: null, warning: skew })
})

test('a warning goes away once its versions match, and settling another kind keeps it', () => {
  const { sent, notices } = board()
  const plugin = { kind: 'plugin', app: '0.1.1', plugin: '0.1.0' } as const
  notices.show({ kind: 'update', version: '0.1.2' })
  notices.show(plugin)
  notices.settle('skew')
  assert.deepEqual(notices.now().warning, plugin)
  notices.settle('plugin')
  assert.deepEqual(notices.now(), { update: waiting('0.1.2'), warning: null })
  notices.settle('plugin')
  assert.equal(sent.length, 3, 'the window hears only what changed')
})

test('an update installs once at a time, can’t be dismissed meanwhile, and is offered again when it ends', async () => {
  const { notices } = board()
  let runs = 0
  let end = (_: number | null) => {}
  const run = () => {
    runs++
    return new Promise<number | null>(resolve => {
      end = resolve
    })
  }
  notices.show({ kind: 'update', version: '0.1.2' })
  const installing = notices.install(run)
  assert.equal(notices.now().update?.isInstalling, true)
  assert.equal(await notices.install(run), 0)
  notices.dismissUpdate()
  notices.show({ kind: 'update', version: '0.1.2' })
  assert.equal(notices.now().update?.isInstalling, true)
  end(1)
  assert.equal(await installing, 1)
  assert.equal(runs, 1)
  assert.deepEqual(notices.now().update, waiting('0.1.2'))
})

test('a backend that crashes again and again stays called down, whatever else there is to say, until it stays up', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const plugin = { kind: 'plugin', app: '0.1.1', plugin: '0.1.0' } as const
  const oldBuild = { kind: 'skew', why: SkewWhy.OldBuild, app: '0.1.1', daemon: '' } as const
  for (const [built, want] of [[null, plugin], [oldBuild, oldBuild]] as const) {
    const { notices } = board()
    const answered = () => allWell(notices, { isSteady: connection.isSteady(), oldBuild: built, checkPlugin: () => notices.show(plugin) })
    const connection = watchConnection({ showDown: () => notices.show({ kind: 'skew', why: SkewWhy.Down, app: '0.1.1', daemon: '' }), settled: answered })
    const start = () => {
      connection.up()
      answered()
    }
    for (let i = 0; i < MOST_DROPS; i++) {
      start()
      connection.dropped()
    }
    start()
    const { warning } = notices.now()
    assert.equal(warning?.kind === 'skew' && warning.why, SkewWhy.Down)
    t.mock.timers.tick(STEADY_MS)
    assert.deepEqual(notices.now().warning, want)
    connection.stop()
  }
})

test('a backend that keeps crashing stays called down when its version or its code is another one too', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const plugin = { kind: 'plugin', app: '0.1.1', plugin: '0.1.0' } as const
  const met = [...[SkewWhy.NewCode, SkewWhy.Newer, SkewWhy.Differs].map(why => ({ kind: 'skew', why, app: '0.1.1', daemon: '0.1.2' }) as const), plugin]
  for (const notice of met) {
    const { notices } = board()
    const answered = () => showMet(notices, notice, connection.isSteady())
    const connection = watchConnection({ showDown: () => notices.show({ kind: 'skew', why: SkewWhy.Down, app: '0.1.1', daemon: '' }), settled: answered })
    connection.up()
    answered()
    assert.deepEqual(notices.now().warning, notice, 'nothing is down yet')
    for (let i = 0; i < MOST_DROPS; i++) {
      connection.up()
      connection.dropped()
    }
    connection.up()
    answered()
    const { warning } = notices.now()
    assert.equal(warning?.kind === 'skew' && warning.why, SkewWhy.Down)
    t.mock.timers.tick(STEADY_MS)
    assert.deepEqual(notices.now().warning, notice)
    connection.stop()
  }
})
