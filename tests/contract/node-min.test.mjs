import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { BIN, REPO, sandbox } from '../harness.mjs'

const NODE_SH = join(BIN, 'lib', 'node.sh')
const MIN = readFileSync(NODE_SH, 'utf8').match(/^DOMINUS_NODE_MIN=([\d.]+)$/m)?.[1] ?? ''
const dir = mkdtempSync(join(tmpdir(), 'node-min-'))
after(() => rmSync(dir, { recursive: true, force: true }))

function fakeNode(name, answer) {
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\necho '${answer}'\n`)
  chmodSync(path, 0o755)
  return path
}

function lib(fn, node) {
  return spawnSync('bash', ['-c', `source "$1"; ${fn} "$2"`, 'bash', NODE_SH, node], { encoding: 'utf8' })
}

test('node.sh states the minimum as major.minor', () => {
  assert.match(MIN, /^\d+\.\d+$/)
})

test('a node fits from the minimum up, and only when it strips TypeScript', () => {
  const cases = [
    ['ts 24.15.0', true],
    ['ts 24.15.3', true],
    ['ts 24.14.9', false],
    ['ts 25.0.0', true],
    ['ts 26.13.0', true],
    ['ts 22.23.4', false],
    ['no-ts 26.13.0', false],
    ['no-ts 24.15.0', false],
    ['', false],
  ]
  for (const [i, [answer, fits]] of cases.entries()) {
    const r = lib('node_fits', fakeNode(`n${i}`, answer))
    assert.equal(r.status === 0, fits, `${JSON.stringify(answer)} should ${fits ? '' : 'not '}fit`)
  }
})

test('a node that does not fit says why', () => {
  const ubuntu = lib('node_unfit_reason', fakeNode('ubuntu', 'no-ts 22.22.1')).stdout
  assert.match(ubuntu, /\(v22\.22\.1\) was built without TypeScript support, as Ubuntu's nodejs package is/)
  const old = lib('node_unfit_reason', fakeNode('old', 'ts 24.14.0')).stdout
  assert.match(old, new RegExp(`is v24\\.14\\.0, older than ${MIN.replace('.', '\\.')}`))
})

test('the real node running these tests fits', () => {
  assert.equal(lib('node_fits', process.execPath).status, 0)
})

test('every other place that states the minimum agrees with node.sh', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  assert.equal(pkg.engines.node, `>=${MIN}`)
  assert.ok(readFileSync(join(REPO, 'README.md'), 'utf8').includes(`Node.js ${MIN} or later`), 'README')
  assert.ok(readFileSync(join(REPO, 'install.sh'), 'utf8').includes(`Needs Node.js ${MIN} or later`), 'install.sh help')
  assert.ok(readFileSync(join(BIN, 'dominus-hook'), 'utf8').includes(`DOMINUS_NODE_MIN:-${MIN}}`), 'dominus-hook fallback')
  const ci = readFileSync(join(REPO, '.github', 'workflows', 'tests.yml'), 'utf8')
  const matrices = [...ci.matchAll(/^ +node: .*$/gm)].map(m => m[0])
  assert.ok(matrices.length > 0 && matrices.every(m => m.includes(`'["${MIN}", `)), 'every CI matrix starts at the minimum in the nightly run')
})

function lowestOnLine(range, major) {
  const lows = range
    .split('||')
    .map(part => part.trim().match(/^(\^|>=)(\d+)(?:\.(\d+))?/))
    .filter(m => m !== null)
    .filter(m => (m[1] === '^' ? Number(m[2]) === major : Number(m[2]) <= major))
    .map(m => (Number(m[2]) < major ? 0 : Number(m[3] ?? 0)))
  return lows.length ? Math.min(...lows) : null
}

test('the minimum runs @inquirer/prompts, which the walkthrough needs before anything else', () => {
  const lock = JSON.parse(readFileSync(join(REPO, 'package-lock.json'), 'utf8'))
  const range = lock.packages['node_modules/@inquirer/prompts']?.engines?.node ?? ''
  assert.notEqual(range, '', '@inquirer/prompts in package-lock.json states no Node range')
  const [major, minor] = MIN.split('.').map(Number)
  const lowest = lowestOnLine(range, major)
  assert.ok(
    lowest !== null && minor >= lowest,
    `DOMINUS_NODE_MIN in backend/bin/lib/node.sh is below what @inquirer/prompts in package-lock.json needs on that Node line (${range}). Raise it, or install.sh's walkthrough can't start on the oldest Node it accepts.`,
  )
})

test('a node that could not be run is checked again, because it may fit once the computer recovers', () => {
  const box = sandbox('node-min')
  try {
    const node = join(box.root, 'node')
    writeFileSync(node, `#!/bin/sh\n[ -e '${box.root}/recovered' ] || exit 1\necho 'ts 24.20.0'\n`)
    chmodSync(node, 0o755)
    const fits = () => spawnSync('bash', ['-c', 'source "$1"; node_runs_ts "$2"', 'bash', join(BIN, 'dominus-lib.sh'), node], { env: box.env, encoding: 'utf8' }).status === 0
    assert.equal(fits(), false)
    writeFileSync(join(box.root, 'recovered'), '')
    assert.equal(fits(), true, 'node_runs_ts remembered a check that never ran. Write its memo only when the node answered.')
  } finally {
    box.cleanup()
  }
})

test('a node’s fit is remembered, and checked again once the minimum changes', () => {
  const box = sandbox('node-min')
  try {
    const runs = join(box.root, 'runs')
    const node = join(box.root, 'node')
    writeFileSync(node, `#!/bin/sh\necho run >> '${runs}'\necho 'ts 24.20.0'\n`)
    chmodSync(node, 0o755)
    const fits = min => spawnSync('bash', ['-c', 'source "$1"; DOMINUS_NODE_MIN=$3; node_runs_ts "$2"', 'bash', join(BIN, 'dominus-lib.sh'), node, min], { env: box.env, encoding: 'utf8' }).status === 0
    const count = () => readFileSync(runs, 'utf8').trim().split('\n').length
    assert.equal(fits('24.15'), true)
    assert.equal(count(), 1)
    assert.equal(fits('24.15'), true)
    assert.equal(count(), 1, 'a fit already checked for this node is remembered')
    assert.equal(fits('24.30'), false, 'node_runs_ts used its memo after DOMINUS_NODE_MIN changed. Keep the minimum in the memo key, so raising it checks every remembered Node again.')
    assert.equal(count(), 2, 'node_runs_ts used its memo after DOMINUS_NODE_MIN changed. Keep the minimum in the memo key, so raising it checks every remembered Node again.')
    assert.equal(fits('24.30'), false)
    assert.equal(count(), 2)
  } finally {
    box.cleanup()
  }
})
