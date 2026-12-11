import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { BIN, REPO } from '../harness.mjs'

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
  assert.ok(ci.includes(`node: ["${MIN}", `), 'CI matrix starts at the minimum')
})
