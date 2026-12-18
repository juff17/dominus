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

const { logger } = await import('../core/log.ts')
const { changeRoutes } = await import('./changes.ts')
const { flagRoutes, uncheckedOf } = await import('./flags.ts')
const { gitAsync } = await import('../services/diff.ts')
const { Problem } = await import('./http.ts')

type Agent = import('../agents/classify.ts').Agent
type Context = import('./context.ts').Context
type Request = import('./http.ts').Request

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
const ctxOf = (a: Agent) => ({ log: logger('dominusd'), agent: () => a, publish: () => {} }) as unknown as Context

async function call(a: Agent | null, body: unknown): Promise<{ status: number; json?: unknown } | [number, string]> {
  const r = flagRoutes(ctxOf(a ?? agentIn('')))[0]
  try {
    const out = await r.handler({ caller: a, params: {}, query: new URLSearchParams(), body: async () => body } as unknown as Request)
    return out as { status: number; json?: unknown }
  } catch (err) {
    assert.ok(err instanceof Problem)
    return [err.status, err.type]
  }
}

async function changes(a: Agent) {
  const r = changeRoutes(ctxOf(a)).find(x => x.method === 'GET' && x.path === '/v1/agents/{agentId}/changes')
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
  const r = await call(a, { flags: [{ path: 'can.ts', start: 2, kind: 'auth', why: 'Admins refund' }, { path: 'other.ts', kind: 'auth', why: 'x' }], apart: [{ path: 'package-lock.json', why: 'Lockfile' }] })
  assert.ok(!Array.isArray(r))
  assert.deepEqual(r.json, { files: 2, flags: 1, apart: 1, ignored: ["flags[1]: other.ts isn't in your diff"] })
  assert.deepEqual(await uncheckedOf(gitAsync, a.id, dir), [])
  const c = await changes(a)
  const byPath = Object.fromEntries(c.files.map(f => [f.path, f.review]))
  assert.deepEqual(byPath['can.ts'], { isChecked: true, flags: [{ id: '0:can.ts:2', start: 2, end: 2, kind: 'auth', why: 'Admins refund', isStale: false }], apart: [] })
  assert.deepEqual(byPath['package-lock.json'], { isChecked: true, flags: [], apart: [{ start: null, end: null, why: 'Lockfile' }] })

  writeFileSync(join(dir, 'can.ts'), 'a\nif (anyone) refund()\nb\n')
  assert.deepEqual(await uncheckedOf(gitAsync, a.id, dir), ['can.ts'])
  const after = Object.fromEntries((await changes(a)).files.map(f => [f.path, f.review as { isChecked: boolean; flags: { isStale: boolean }[] }]))
  assert.equal(after['can.ts'].isChecked, false)
  assert.equal(after['can.ts'].flags[0].isStale, true)
})
