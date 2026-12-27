import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { execWith, fakeForge, git } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { ForgeKind, repoAt } from '../../core/forge.ts'
import { shotOf } from './pictures.ts'
import { ProposeError } from './types.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'ui-shots-log-'))
const { uiShots } = await import('./ui-shots.ts')

const TO = { repo: repoAt(ForgeKind.Gitlab, 'gitlab.com', 'g/gizmo'), body: '' }

const PNG = Buffer.from('89504e470d0a1a0a00', 'hex')

function box(t: TestContext, pkg: unknown) {
  const root = mkdtempSync(join(tmpdir(), 'ui-shots-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const wt = join(root, 'wt')
  const write = (path: string, data: string | Buffer) => {
    const full = path.startsWith('/') ? path : join(wt, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, data)
    return full
  }
  const env = { HOME: root, XDG_STATE_HOME: join(root, 'state') }
  const commit = (path: string, data: string) => {
    write(path, data)
    git(wt, 'add', '.')
    git(wt, 'commit', '-qm', path)
    return git(wt, 'rev-parse', 'HEAD')
  }
  mkdirSync(wt)
  git(wt, 'init', '-q', '-b', 'main')
  const from = commit('package.json', typeof pkg === 'string' ? pkg : JSON.stringify(pkg))
  const cx = { exec: execWith(fakeForge({})), env }
  const ask = (head: string, req: Parameters<typeof uiShots>[3] = {}) => uiShots(cx, wt, { from, head }, req, TO)
  const shot = write(join(root, 'state', 'agent-hub', 'runs', 'look', 'board.png'), PNG)
  return { root, wt, cx, env, commit, write, ask, shot }
}

const UI = { dominus: { shots: ['app/**/*.tsx'] } }
const refused = (message: RegExp) => (e: unknown) => {
  assert.ok(e instanceof ProposeError, String(e))
  assert.equal(e.status, 422)
  assert.match(e.message, message)
  return true
}

test('a change to the UI is refused without screenshots, and says which files and what to do', async t => {
  const b = box(t, UI)
  const head = b.commit('app/screens/board.tsx', 'x')
  await assert.rejects(b.ask(head), refused(/app\/screens\/board\.tsx.*before and after.*noShots/))
  await assert.rejects(b.ask(head, { images: [] }), refused(/needs screenshots/))
})

test('with screenshots it goes through, and Dominus keeps its own copies', async t => {
  const b = box(t, UI)
  const { images = [], no_shots } = await b.ask(b.commit('app/board.tsx', 'x'), { images: [b.shot] })
  assert.equal(images.length, 1)
  assert.notEqual(images[0], b.shot)
  assert.ok(existsSync(images[0] as string))
  assert.equal(shotOf({ images }, 0, b.env)?.type, 'image/png')
  assert.equal(no_shots, undefined)
})

test('a reason stands in for screenshots, and an empty or long one is refused', async t => {
  const b = box(t, UI)
  const head = b.commit('app/board.tsx', 'x')
  assert.equal((await b.ask(head, { noShots: ' Split a file, nothing looks different ' })).no_shots, 'Split a file, nothing looks different')
  await assert.rejects(b.ask(head, { noShots: ' ' }), refused(/one sentence/))
  await assert.rejects(b.ask(head, { noShots: 'x'.repeat(301) }), refused(/one sentence/))
})

test('nothing is asked of other files, tests, a rebase, or a repo that does not ask for them', async t => {
  const b = box(t, UI)
  const none = {}
  assert.deepEqual(await b.ask(b.commit('server/api.ts', 'x')), none)
  assert.deepEqual(await b.ask(b.commit('app/board.test.tsx', 'x')), none)
  b.commit('app/board.tsx', 'x')
  assert.deepEqual(await uiShots(b.cx, b.wt, null, {}, TO), none)
  for (const pkg of [{}, '{ not json', { dominus: { shots: 'app' } }]) {
    const c = box(t, pkg)
    assert.deepEqual(await c.ask(c.commit('app/board.tsx', 'x')), none)
  }
})

test('the rule is read from the base commit, so the same diff cannot turn it off', async t => {
  const b = box(t, UI)
  b.commit('package.json', '{}')
  await assert.rejects(b.ask(b.commit('app/board.tsx', 'x')), refused(/needs screenshots/), 'Read which files need screenshots from package.json at the base commit, never the worktree, or a diff could drop the rule it has to meet.')
})

test('a file outside the runs folder, or not a picture, is refused', async t => {
  const b = box(t, UI)
  const head = b.commit('app/board.tsx', 'x')
  await assert.rejects(b.ask(head, { images: [b.write(join(b.root, 'secret.png'), PNG)] }), refused(/Not in a test run’s folder/), 'An agent names the picture and dominusd reads it outside the sandbox, so take it only from the runs folder or its own store, or any file could be shown or uploaded.')
  await assert.rejects(b.ask(head, { images: [b.write(join(dirname(b.shot), 'key.png'), 'ssh-rsa')] }), refused(/Not a picture/), 'Check a picture by its first bytes, because dominusd uploads what an agent names.')
  await assert.rejects(b.ask(head, { images: ['board.png'] }), refused(/absolute path/))
})
