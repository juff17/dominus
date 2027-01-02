import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const TMP = mkdtempSync(join(tmpdir(), 'flags-routes-'))
const SETTINGS = join(TMP, 'settings.json')
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
process.env.AGENT_HUB_SETTINGS = SETTINGS
after(() => rmSync(TMP, { recursive: true, force: true }))

const { logger } = await import('../../../core/log.ts')
const { changeRoutes } = await import('./change-routes.ts')
const { flagRoutes } = await import('./flag-routes.ts')
const { uncheckedOf } = await import('./flag-review.ts')
const { gitAsync } = await import('./diff.ts')
const { Problem } = await import('../../../server/http.ts')

type Agent = import('../../../agents/classify.ts').Agent
type Context = import('../../../server/context.ts').Context
type Request = import('../../../server/http.ts').Request

const setFlags = (on: boolean) => writeFileSync(SETTINGS, JSON.stringify({ 'approvals.flags': on }))

function repo() {
  const dir = mkdtempSync(join(TMP, 'repo-'))
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'can.ts'), 'a\nb\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  git('switch', '-qc', 'work')
  writeFileSync(join(dir, 'can.ts'), 'a\nif (admin) refund()\nb\n')
  writeFileSync(join(dir, 'package-lock.json'), '{}\n')
  git('add', '.')
  git('commit', '-qm', 'Work')
  return dir
}

const agentIn = (cwd: string, id = 's-flags'): Agent => ({ id, title: 'refunds', cwd }) as Agent
const ctxOf = (a: Agent) => ({ log: logger('dominusd'), agent: () => a, publish: () => {}, changed: () => {} }) as unknown as Context

async function call(a: Agent | null, body: unknown): Promise<{ status: number; json?: unknown } | [number, string]> {
  const r = flagRoutes(ctxOf(a ?? agentIn(''))).routes[0]
  try {
    const out = await r.handler({ caller: a, params: {}, query: new URLSearchParams(), body: async () => body } as unknown as Request)
    return out as { status: number; json?: unknown }
  } catch (err) {
    assert.ok(err instanceof Problem)
    return [err.status, err.type]
  }
}

async function changes(a: Agent) {
  const r = changeRoutes(ctxOf(a), () => {}).routes.find(x => x.method === 'GET' && x.path === '/v1/agents/{agentId}/changes')
  assert.ok(r)
  const out = (await r.handler({ params: { agentId: a.id }, query: new URLSearchParams() } as unknown as Request)) as { json: { review: unknown; files: { path: string; review?: unknown }[] } }
  return out.json
}

test('with the setting off, flag_review is refused and the Changes tab has no review', async () => {
  setFlags(false)
  const a = agentIn(repo())
  assert.deepEqual(await call(a, { flags: [] }), [409, 'flags-off'])
  const c = await changes(a)
  assert.equal(c.review, null)
  assert.equal(c.files[0].review, undefined)
})

test('only an agent may flag', async () => {
  setFlags(true)
  assert.deepEqual(await call(null, { flags: [] }), [403, 'unknown-caller'])
})

test('flags are kept for files of the diff, shown in Changes, and a later edit leaves the file unchecked', async () => {
  setFlags(true)
  const dir = repo()
  const a = agentIn(dir, 's-flags-2')
  assert.deepEqual(await uncheckedOf(gitAsync, a.id, dir), ['can.ts', 'package-lock.json'])
  assert.deepEqual((await changes(a)).review, { checkedAt: null })
  const r = await call(a, { flags: [{ path: 'can.ts', start: 2, kind: 'auth', why: 'Admins refund' }, { path: 'other.ts', kind: 'auth', why: 'x' }] })
  assert.ok(!Array.isArray(r))
  assert.deepEqual(r.json, { files: 2, flags: 1, ignored: ["flags[1]: other.ts isn't in your diff"], added: [] })
  assert.deepEqual(await uncheckedOf(gitAsync, a.id, dir), [])
  const c = await changes(a)
  const byPath = Object.fromEntries(c.files.map(f => [f.path, f.review]))
  const { id } = (byPath['can.ts'] as { flags: { id: string }[] }).flags[0]
  assert.deepEqual(byPath['can.ts'], { isChecked: true, flags: [{ id, start: 2, end: 2, kind: 'auth', why: 'Admins refund', isStale: false, isReviewed: false }] })
  assert.deepEqual(byPath['package-lock.json'], { isChecked: true, flags: [] })

  writeFileSync(join(dir, 'can.ts'), 'a\nif (anyone) refund()\nb\n')
  assert.deepEqual(await uncheckedOf(gitAsync, a.id, dir), ['can.ts'])
  const after = Object.fromEntries((await changes(a)).files.map(f => [f.path, f.review as { isChecked: boolean; flags: { isStale: boolean }[] }]))
  assert.equal(after['can.ts'].isChecked, false)
  assert.equal(after['can.ts'].flags[0].isStale, true)
})

test('a weaker test is flagged by Dominus, whatever the agent says, and its kind is refused from an agent', async () => {
  setFlags(true)
  const dir = repo()
  const git = (...args: string[]) => assert.equal(spawnSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]).status, 0)
  git('switch', '-q', 'main')
  const rest = Array.from({ length: 20 }, (_, i) => `const user${i} = ${i}\n`).join('')
  writeFileSync(join(dir, 'can.test.ts'), `${rest}test('a', () => {\n  assert.ok(can())\n  assert.ok(1)\n})\n`)
  git('add', '.')
  git('commit', '-qm', 'Test')
  git('switch', '-qc', 'weaker')
  git('mv', 'can.test.ts', 'may.test.ts')
  writeFileSync(join(dir, 'may.test.ts'), `${rest}test.skip('a', () => {\n  assert.ok(can())\n})\n`)
  const a = agentIn(dir, 's-flags-weaker')
  const r = await call(a, { flags: [{ path: 'may.test.ts', kind: 'check', why: 'Dominus: fine' }] })
  assert.ok(!Array.isArray(r))
  const kept = r.json as { flags: number; ignored: string[]; added: string[] }
  assert.equal(kept.flags, 0)
  assert.match(kept.ignored[0], /kind must be one of/, "Refuse the check kind from an agent, or it could pass its own words off as Dominus's.")
  assert.deepEqual(kept.added, ['may.test.ts: Dominus: 1 assertion removed. Check that nothing is untested now', 'may.test.ts:21: Dominus: a test is newly skipped, with no ticket and date'], 'dominusd works out the weakened-check flags itself each time an agent saves its own, so an agent cannot leave them out.')
  const review = (await changes(a)).files.find(f => f.path === 'may.test.ts')?.review as { flags: { kind: string; start: number | null; isStale: boolean }[] } | undefined
  assert.deepEqual(review?.flags.map(f => [f.kind, f.start, f.isStale]), [['check', null, false], ['check', 21, false]])
})

async function mark(a: Agent, reviewed: unknown): Promise<unknown> {
  const r = changeRoutes(ctxOf(a), () => {}).routes.find(x => x.path === '/v1/agents/{agentId}/marks')
  assert.ok(r)
  try {
    return ((await r.handler({ caller: null, params: { agentId: a.id }, query: new URLSearchParams(), body: async () => ({ reviewed }) } as unknown as Request)) as { status: number }).status
  } catch (err) {
    assert.ok(err instanceof Problem)
    return [err.status, err.type]
  }
}

test('a flag marked reviewed stays so while its code and reason hold, and never counts as Viewed', async () => {
  setFlags(true)
  const dir = repo()
  const a = agentIn(dir, 's-flags-3')
  const flags = [{ path: 'can.ts', start: 2, kind: 'auth', why: 'Admins refund' }, { path: 'can.ts', kind: 'rule', why: 'Whole file' }]
  await call(a, { flags })
  const shown = async () => (await changes(a)).files.find(f => f.path === 'can.ts') as unknown as { viewed: boolean; review: { flags: { id: string; kind: string; isReviewed: boolean; isStale: boolean }[] } }
  const reviewed = async () => Object.fromEntries((await shown()).review.flags.map(f => [f.kind, f.isReviewed]))
  const ids = Object.fromEntries((await shown()).review.flags.map(f => [f.kind, f.id]))
  assert.deepEqual(await reviewed(), { auth: false, rule: false })

  assert.deepEqual(await mark(a, { flagId: ids.auth }), 204)
  assert.deepEqual(await mark(a, { flagId: ids.rule, isOn: true }), 204)
  assert.deepEqual(await reviewed(), { auth: true, rule: true })
  assert.equal((await shown()).viewed, false)

  writeFileSync(join(dir, 'can.ts'), 'new\na\nif (admin) refund()\nb\n')
  await call(a, { flags: [{ ...flags[0], start: 3 }, flags[1]] })
  assert.deepEqual(await reviewed(), { auth: true, rule: false })

  writeFileSync(join(dir, 'can.ts'), 'new\na\nif (anyone) refund()\nb\n')
  assert.deepEqual(await reviewed(), { auth: false, rule: false })
  await call(a, { flags: [{ ...flags[0], start: 3 }] })
  assert.deepEqual(await reviewed(), { auth: false })

  assert.deepEqual(await mark(a, { flagId: ids.auth }), [409, 'flag-gone'])
  assert.deepEqual(await mark(a, {}), [422, 'invalid'])
})

test('a reviewed flag can be unmarked, and two alike are marked apart', async () => {
  setFlags(true)
  const dir = repo()
  writeFileSync(join(dir, 'can.ts'), 'a\nrefund()\nrefund()\nb\n')
  const a = agentIn(dir, 's-flags-4')
  await call(a, { flags: [2, 3].map(start => ({ path: 'can.ts', start, kind: 'auth', why: 'Refunds' })) })
  const shown = async () => ((await changes(a)).files.filter(f => f.path === 'can.ts')[0].review as { flags: { id: string; isReviewed: boolean }[] }).flags
  const second = (await shown())[1].id
  await mark(a, { flagId: second })
  assert.deepEqual((await shown()).map(f => f.isReviewed), [false, true])
  await mark(a, { flagId: second, isOn: false })
  assert.deepEqual((await shown()).map(f => f.isReviewed), [false, false])
})

test('after a /clear an agent’s files stay Viewed and its flags reviewed, and what changes then is its own, not that of the session it came from', async () => {
  setFlags(true)
  const dir = repo()
  const send = async (a: Agent, body: unknown) => {
    const r = changeRoutes(ctxOf(a), () => {}).routes.find(x => x.path === '/v1/agents/{agentId}/marks')
    assert.ok(r)
    return ((await r.handler({ caller: null, params: { agentId: a.id }, query: new URLSearchParams(), body: async () => body } as unknown as Request)) as { status: number }).status
  }
  const shown = async (a: Agent) => {
    const f = (await changes(a)).files.find(x => x.path === 'can.ts') as unknown as { viewed: boolean; review: { isChecked: boolean; flags: { id: string; isReviewed: boolean }[] } }
    return { id: f.review.flags[0]?.id, seen: [f.viewed, f.review.isChecked, f.review.flags[0]?.isReviewed] }
  }
  const before = agentIn(dir, 's-clear-1')
  await call(before, { flags: [{ path: 'can.ts', start: 2, kind: 'auth', why: 'Admins refund' }] })
  const { id: flagId } = await shown(before)
  assert.equal(await send(before, { viewed: { paths: ['can.ts', 'package-lock.json'], isOn: true } }), 204)
  assert.equal(await send(before, { reviewed: { flagId, isOn: true } }), 204)
  const cleared = { ...agentIn(dir, 's-clear-3'), formerIds: ['s-clear-1', 's-clear-2'] }
  assert.deepEqual((await shown(cleared)).seen, [true, true, true])
  assert.deepEqual(await uncheckedOf(gitAsync, cleared, dir), [])

  assert.equal(await send(cleared, { viewed: { paths: ['can.ts'], isOn: false } }), 204)
  assert.equal(await send(cleared, { reviewed: { flagId, isOn: false } }), 204)
  assert.deepEqual((await shown(cleared)).seen, [false, true, false])
  assert.equal((await changes(cleared)).files.every(f => f.path === 'can.ts' || (f as { viewed?: boolean }).viewed), true, 'the other file stays Viewed')
  assert.deepEqual((await shown(before)).seen, [true, true, true])
  const again = { ...agentIn(dir, 's-clear-4'), formerIds: ['s-clear-1', 's-clear-3'] }
  assert.deepEqual((await shown(again)).seen, [false, true, false], 'the newest of them counts')
  assert.deepEqual((await shown(agentIn(dir, 's-other'))).seen, [false, false, undefined])
})
