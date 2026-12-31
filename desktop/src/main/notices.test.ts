import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Notices, noticeBoard } from './notices.ts'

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
