import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { openTestRun, readTestEnv, secretLines, testRunSweeper } from './test-env.ts'

const QA = {
  name: 'QA',
  values: [
    { name: 'BASE_URL', value: 'https://qa.acme.example', isSecret: false },
    { name: 'PASSWORD', value: `it's #1`, isSecret: true },
  ],
}
const root = (): string => join(mkdtempSync(join(tmpdir(), 'test-env-')), 'runs')

test('a run keeps its values in private files and gives the session only where they are', () => {
  const at = root()
  const run = openTestRun(QA, at)
  const dir = run.env.DOMINUS_TEST_ENV
  assert.ok(!JSON.stringify(run.env).includes(`it's #1`))
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  for (const f of readdirSync(dir)) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f)
  assert.deepEqual(readTestEnv(dir), QA)
  assert.equal(readFileSync(run.env.PLAYWRIGHT_MCP_SECRETS_FILE, 'utf8'), 'PASSWORD=`it\'s #1`\n')
  run.drop()
  assert.equal(existsSync(dir), false)
  assert.equal(readTestEnv(dir), null)
})

test('a secret is quoted with a quote it does not hold, so # and spaces stay in it', () => {
  const line = (value: string) => secretLines([{ name: 'A', value, isSecret: true }])
  assert.equal(line('a b#c'), "A='a b#c'\n")
  assert.equal(line(`a'b`), 'A=`a\'b`\n')
  assert.equal(line('a\'b`c'), 'A="a\'b`c"\n')
})

test('a run is removed once its agent is gone for a few looks, and an unclaimed one after a day', () => {
  const at = root()
  let now = Date.now()
  const sweep = testRunSweeper(at, () => now)
  assert.equal(sweep([]), 0)
  const run = openTestRun(QA, at)
  const unclaimed = openTestRun(QA, at)
  run.claim('job-1')
  for (let i = 0; i < 5; i++) assert.equal(sweep([{ jobId: 'job-1' }]), 0)
  assert.equal(sweep([]), 0)
  assert.equal(sweep([]), 0)
  assert.equal(sweep([{ jobId: 'job-1' }]), 0, 'it was only missing for a moment')
  assert.deepEqual([sweep([]), sweep([]), sweep([])], [0, 0, 1])
  assert.equal(existsSync(run.env.DOMINUS_TEST_ENV), false)
  assert.equal(existsSync(unclaimed.env.DOMINUS_TEST_ENV), true)
  now += 25 * 3600 * 1000
  assert.deepEqual([sweep([]), sweep([]), sweep([])], [0, 0, 1])
  assert.deepEqual(readdirSync(at), [])
})
