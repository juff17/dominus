import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { mendSlots, openTestRun, readTestEnv, secretLines, setTestEnv, testEnvDir, testRunSweeper } from './test-env.ts'
import { QA_URL } from '../../tests/fixtures/names.ts'

const QA = {
  name: 'QA',
  values: [
    { name: 'BASE_URL', value: QA_URL, isSecret: false },
    { name: 'PASSWORD', value: `it's #1`, isSecret: true },
  ],
}
const place = () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-env-'))
  return { runs: join(dir, 'runs'), slots: join(dir, 'slots') }
}
const agent = (jobId: string | null, id = `session of ${jobId}`) => ({ id, jobId })
const ON_COMMAND_LINE = 'A secret value reached the tester’s command line. Pass only the folder in DOMINUS_TEST_ENV and only secret names in the prompt, because other programs on the machine can read a process’s command line.'
const PRIVATE = 'The folder that holds a tester’s values must be 0700 and its files 0600, because it is what keeps the secrets off the command line and away from other users.'

test('a run keeps its values in private files and gives the session only where they are', () => {
  const at = place()
  const run = openTestRun(QA, at)
  const dir = run.env.DOMINUS_TEST_ENV
  assert.ok(!JSON.stringify(run.env).includes(`it's #1`), ON_COMMAND_LINE)
  assert.equal(statSync(dir).mode & 0o777, 0o700, `${dir}: ${PRIVATE}`)
  for (const f of readdirSync(dir)) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, `${f}: ${PRIVATE}`)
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
  const at = place()
  let now = Date.now()
  const sweep = testRunSweeper(at, () => now)
  assert.equal(sweep([]), 0)
  const run = openTestRun(QA, at)
  const unclaimed = openTestRun(QA, at)
  run.claim('job-1')
  for (let i = 0; i < 5; i++) assert.equal(sweep([agent('job-1')]), 0)
  assert.equal(sweep([]), 0)
  assert.equal(sweep([]), 0)
  assert.equal(sweep([agent('job-1')]), 0, 'it was only missing for a moment')
  assert.deepEqual([sweep([]), sweep([]), sweep([])], [0, 0, 1])
  assert.equal(existsSync(run.env.DOMINUS_TEST_ENV), false)
  assert.equal(existsSync(unclaimed.env.DOMINUS_TEST_ENV), true)
  now += 25 * 3600 * 1000
  assert.deepEqual([sweep([]), sweep([]), sweep([])], [0, 0, 1])
  assert.deepEqual(readdirSync(at.runs), [])
})

const STARTS = 'Playwright doesn’t start when its secrets file is missing, so the file a session was started with must always be there, also after a restart of the computer clears the runtime folder.'

test('an agent started with no environment gets an empty secrets file, and one named in its chat fills that same file', () => {
  const at = place()
  const run = openTestRun(null, at)
  run.claim('job-1')
  const secrets = run.env.PLAYWRIGHT_MCP_SECRETS_FILE
  assert.equal(readFileSync(secrets, 'utf8'), '', STARTS)
  assert.equal(readTestEnv(run.env.DOMINUS_TEST_ENV), null)
  const { id, hasSlot } = setTestEnv(agent('job-1'), QA, at)
  assert.deepEqual([hasSlot, testEnvDir(id, at)], [true, run.env.DOMINUS_TEST_ENV])
  assert.deepEqual(readTestEnv(run.env.DOMINUS_TEST_ENV), QA)
  assert.equal(readFileSync(secrets, 'utf8'), 'PASSWORD=`it\'s #1`\n')
  const staging = { name: 'Staging', values: [{ name: 'TOKEN', value: 'other', isSecret: true }] }
  assert.equal(setTestEnv(agent('job-1'), staging, at).id, id)
  assert.deepEqual([readTestEnv(run.env.DOMINUS_TEST_ENV), readFileSync(secrets, 'utf8')], [staging, "TOKEN='other'\n"], 'nothing of QA is left')
  assert.equal(statSync(run.env.DOMINUS_TEST_ENV).mode & 0o777, 0o700, PRIVATE)
})

test('no secret is written outside the runtime folder', () => {
  const at = place()
  const run = openTestRun(QA, at)
  run.claim('job-1')
  rmSync(at.runs, { recursive: true })
  const [slot] = readdirSync(at.slots)
  for (const f of readdirSync(join(at.slots, slot))) if (existsSync(join(at.slots, slot, f))) assert.ok(!readFileSync(join(at.slots, slot, f), 'utf8').includes(`it's #1`), f)
  assert.equal(existsSync(run.env.PLAYWRIGHT_MCP_SECRETS_FILE), false)
  mendSlots(at)
  assert.equal(readFileSync(run.env.PLAYWRIGHT_MCP_SECRETS_FILE, 'utf8'), '', STARTS)
})

test('a session started without a slot gets a run of its own, keeps it when it switches, and never takes another’s', () => {
  const at = place()
  openTestRun(null, at).claim('job-1')
  const first = setTestEnv(agent(null, 'typed-in'), QA, at)
  assert.equal(first.hasSlot, false)
  assert.deepEqual(setTestEnv(agent(null, 'typed-in'), QA, at), first)
  assert.notEqual(setTestEnv(agent('job-2'), QA, at).id, first.id)
  assert.equal(testEnvDir('../../etc', at), null)
  const sweep = testRunSweeper(at)
  for (let i = 0; i < 5; i++) assert.equal(sweep([agent(null, 'typed-in'), agent('job-2')]), 0)
  assert.deepEqual([sweep([]), sweep([]), sweep([])], [0, 0, 2])
})

test('a slot outlives its agent, which may be reopened, until Claude Code has dropped the session', () => {
  const at = place()
  let now = Date.now()
  const sweep = testRunSweeper(at, () => now)
  const run = openTestRun(QA, at)
  run.claim('job-1')
  assert.deepEqual([sweep([]), sweep([]), sweep([])], [0, 0, 1])
  assert.equal(readFileSync(run.env.PLAYWRIGHT_MCP_SECRETS_FILE, 'utf8'), '', STARTS)
  now += 91 * 24 * 3600 * 1000
  assert.deepEqual([sweep([]), sweep([]), sweep([])], [0, 0, 1])
  assert.deepEqual(readdirSync(at.slots), [])
})

test('an agent reopened under its old job gets its environment in the place its newest start was given, not an earlier one', () => {
  const at = place()
  for (let i = 0; i < 8; i++) {
    const run = openTestRun(null, at)
    run.claim('job-1')
    const { id, hasSlot } = setTestEnv(agent('job-1'), QA, at)
    assert.deepEqual([hasSlot, testEnvDir(id, at)], [true, run.env.DOMINUS_TEST_ENV])
    assert.equal(readFileSync(run.env.PLAYWRIGHT_MCP_SECRETS_FILE, 'utf8'), 'PASSWORD=`it\'s #1`\n')
  }
  openTestRun(null, at).claim('job-2')
  assert.deepEqual([readdirSync(at.slots).length, readdirSync(at.runs).length], [2, 1], 'what the earlier starts left is gone, and another agent keeps its own')
})
