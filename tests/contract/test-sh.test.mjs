import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, getPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { REPO } from '../harness.mjs'

const dir = mkdtempSync(join(tmpdir(), 'test-sh-'))
after(() => rmSync(dir, { recursive: true, force: true }))

function suite(name, text, env = {}, { isSetUp = false, runs = 'unit' } = {}) {
  const root = join(dir, name)
  if (isSetUp) mkdirSync(join(root, 'node_modules'), { recursive: true })
  for (const path of ['test.sh', 'scripts', 'backend/bin/lib']) cpSync(join(REPO, path), join(root, path), { recursive: true, filter: p => !p.endsWith('.test.ts') })
  mkdirSync(join(root, 'backend'), { recursive: true })
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  writeFileSync(join(root, 'backend/a.test.ts'), text)
  mkdirSync(join(root, 'tests/contract'), { recursive: true })
  writeFileSync(join(root, 'tests/contract/a.test.mjs'), text)
  const r = spawnSync(join(root, 'test.sh'), [runs], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } })
  return { root, status: r.status, said: r.stdout + r.stderr }
}

test('a failing run ends with the name and file of each failing test, and only those', () => {
  const { status, said } = suite(
    'fails',
    "import { describe, test } from 'node:test'\ntest('it works', () => {})\ntest('the board loads', () => { throw new Error('no') })\ndescribe('a group', () => { test('inside it', () => { throw new Error('no') }) })\n",
  )
  assert.equal(status, 1)
  assert.equal(said.slice(said.lastIndexOf('FAILED:')), 'FAILED: unit\n  ✖ the board loads (backend/a.test.ts)\n  ✖ inside it (backend/a.test.ts)\n')
})

test('a test file that dies before its tests is named too', () => {
  const { status, said } = suite('dies', "throw new Error('no')\n")
  assert.equal(status, 1)
  assert.match(said.slice(said.lastIndexOf('FAILED:')), /^FAILED: unit\n {2}✖ .*backend\/a\.test\.ts/)
})

test('the tests see none of the user’s environment, home folder or settings', () => {
  const out = join(dir, 'env.json')
  const { status, said } = suite('env', `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(out)}, JSON.stringify(process.env))\n`, {
    HOME: '/home/someone',
    XDG_CONFIG_HOME: '/home/someone/.config',
    XDG_RUNTIME_DIR: '/run/user/1',
    JIRA_API_TOKEN: 'not-real',
    DOMINUS_ENV_FILE: '/home/someone/.env',
    KUBECONFIG: '/home/someone/.kube/config',
    TZ: 'Asia/Tokyo',
    GIT_DIR: '/home/someone/repo/.git',
    CLAUDE_CODE_SESSION_ID: 'not-real',
  })
  assert.equal(status, 0, said)
  const env = JSON.parse(readFileSync(out, 'utf8'))
  assert.deepEqual(['XDG_CONFIG_HOME', 'JIRA_API_TOKEN', 'DOMINUS_ENV_FILE', 'KUBECONFIG', 'GIT_DIR', 'CLAUDE_CODE_SESSION_ID'].filter(k => k in env), [], 'A hook’s GIT_DIR would point tests that run git at this repo, and a session id would tag the user’s real logs')
  assert.equal(env.TZ, 'UTC')
  for (const k of ['HOME', 'XDG_RUNTIME_DIR', 'AGENT_HUB_SETTINGS', 'AGENT_HUB_LOG_DIR']) assert.match(env[k], /\/agent-hub-test\.\w+\//, k)
})

test('on a computer someone uses, the tests give way to other programs and leave cores free, and CI runs them at full speed', () => {
  const out = join(dir, 'load.json')
  const text = `import { readFileSync, writeFileSync } from 'node:fs'\nimport { getPriority } from 'node:os'\nwriteFileSync(${JSON.stringify(out)}, JSON.stringify({ nice: getPriority(), runner: readFileSync(\`/proc/\${process.ppid}/cmdline\`, 'utf8').split('\\0') }))\n`
  const load = (name, CI) => {
    const { status, said } = suite(name, text, { CI })
    assert.equal(status, 0, said)
    const { nice, runner } = JSON.parse(readFileSync(out, 'utf8'))
    return { nice, atOnce: runner.filter(a => a.startsWith('--test-concurrency=')).map(a => Number(a.split('=')[1])) }
  }
  const here = load('load-here', '')
  assert.ok(here.nice >= 10, `priority ${here.nice}`)
  assert.equal(here.atOnce.length, 1)
  assert.ok(here.atOnce[0] >= 2 && here.atOnce[0] <= Math.max(2, availableParallelism() / 4), `${here.atOnce[0]} at once`)
  assert.deepEqual(load('load-ci', 'true'), { nice: getPriority(), atOnce: [] })
})

test('compiled test code is kept in the checkout for the next run, but not on CI, before setup or for a suite that runs code from a new folder each time', () => {
  const text = "import { test } from 'node:test'\ntest('it works', () => {})\n"
  const kept = (name, CI, isSetUp, runs) => {
    const { root, status, said } = suite(name, text, { CI }, { isSetUp, runs })
    assert.equal(status, 0, said)
    return { compiled: existsSync(join(root, 'node_modules/.cache/node-compile')), modules: existsSync(join(root, 'node_modules')) }
  }
  assert.deepEqual(kept('cache-here', '', true), { compiled: true, modules: true })
  assert.deepEqual(kept('cache-ci', 'true', true), { compiled: false, modules: true })
  assert.deepEqual(kept('cache-contract', '', true, 'contract'), { compiled: false, modules: true }, 'the folder would grow with each run')
  assert.deepEqual(kept('cache-no-setup', '', false), { compiled: false, modules: false }, 'an empty node_modules would pass for a finished setup')
})
