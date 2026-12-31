import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'carry-over-logs-'))
const { carryOver, forgetOldPanes } = await import('./carry-over.ts')

function box(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'carry-over-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const old = join(root, 'run', 'approvals')
  const now = join(root, 'state', 'approvals')
  mkdirSync(join(root, 'run'))
  const write = (dir: string, name: string, v: unknown) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, name), typeof v === 'string' ? v : JSON.stringify(v))
  }
  const read = (name: string) => JSON.parse(readFileSync(join(now, name), 'utf8'))
  const start = (login = 'one') => {
    const waiting = { places: [{ old, now }], login: join(root, 'state', 'login') }
    carryOver(waiting)
    forgetOldPanes(login, waiting)
  }
  return { old, now, aside: `${old}.moving`, write, read, start }
}

test('what waits in the runtime folder moves to the state folder once, closed to others, and a program of the old version still finds it', t => {
  const b = box(t)
  b.write(b.old, 'p1.json', { id: 'p1', status: 'scheduled', pane: '%3' })
  b.write(b.old, 'log.jsonl', '{"ok":true}\n')
  b.write(b.old, 'p1.json.0a.tmp', '{')
  mkdirSync(join(b.old, 'p1.json.lock'))
  b.start()
  assert.deepEqual(readdirSync(b.now).sort(), ['log.jsonl', 'p1.json'])
  assert.deepEqual(b.read('p1.json'), { id: 'p1', status: 'scheduled', pane: '%3' }, 'the same login keeps its panes')
  assert.deepEqual([statSync(b.now).mode & 0o777, statSync(join(b.now, 'p1.json')).mode & 0o777], [0o700, 0o600])
  b.write(b.old, 'p2.json', { id: 'p2' })
  assert.equal(b.read('p2.json').id, 'p2')
  b.start()
  assert.ok(lstatSync(b.old).isSymbolicLink())
  assert.deepEqual(readdirSync(b.now).sort(), ['log.jsonl', 'p1.json', 'p2.json'], 'a second start loses nothing')
})

test('a move that was cut short goes on at the next start, and never puts an older copy over a newer one', t => {
  const b = box(t)
  b.write(b.aside, 'p1.json', { id: 'p1', status: 'pending' })
  b.write(b.aside, 'p2.json', { id: 'p2', status: 'pending' })
  b.write(b.old, 'p3.json', { id: 'p3', status: 'pending' })
  b.write(b.now, 'p1.json', { id: 'p1', status: 'done' })
  b.write(b.aside, 'log.jsonl', 'old\n')
  b.write(b.now, 'log.jsonl', 'new\n')
  b.start()
  assert.deepEqual(['p1.json', 'p2.json', 'p3.json'].map(f => b.read(f).status), ['done', 'pending', 'pending'])
  assert.equal(readFileSync(join(b.now, 'log.jsonl'), 'utf8'), 'old\nnew\n')
  assert.equal(existsSync(b.aside), false)
})

test('after a reboot what waited is still there, without the panes another agent may have now', t => {
  const b = box(t)
  b.start('one')
  b.write(b.now, 'p1.json', { id: 'p1', status: 'pending', claude_session: 's-1', pane: '%3', tmux: '/tmp/x,1,0' })
  mkdirSync(join(b.now, 'p1.json.lock'))
  utimesSync(join(b.now, 'p1.json.lock'), 1, 1)
  b.write(b.now, 'p1.json.0a.tmp', '{')
  rmSync(b.old)
  b.start('two')
  assert.deepEqual(readdirSync(b.now), ['p1.json'])
  assert.deepEqual(b.read('p1.json'), { id: 'p1', status: 'pending', claude_session: 's-1', pane: '', tmux: '' })
})
