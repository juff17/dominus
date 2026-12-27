import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { openTestRun } from '../../agents/test-env.ts'
import { file } from '../../core/contract.ts'
import { QA_SECRET, QA_URL } from '../../../tests/fixtures/names.ts'

const BIN = fileURLToPath(new URL('../dominus-env', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'env-cli-'))
const run = openTestRun(
  {
    name: 'QA',
    values: [
      { name: 'BASE_URL', value: QA_URL, isSecret: false },
      { name: 'USERNAME', value: 'bot@acme.example', isSecret: false },
      { name: 'PASSWORD', value: QA_SECRET, isSecret: true },
    ],
  },
  { runs: file('testEnvs', { XDG_RUNTIME_DIR: root }), slots: join(root, 'slots') },
)
const env = { ...process.env, ...run.env }
const dominusEnv = (args: string[], o: { env?: NodeJS.ProcessEnv; input?: string } = {}) => {
  const r = spawnSync(BIN, args, { env, encoding: 'utf8', timeout: 20_000, maxBuffer: 1 << 23, ...o })
  return { out: r.stdout, err: r.stderr, exit: r.status }
}
const sh = (script: string) => dominusEnv(['--', 'bash', '-c', script])

test('the command gets the variables, and its output shows a secret as its name', () => {
  assert.deepEqual(sh('echo "$BASE_URL $PASSWORD"'), { out: 'https://qa.acme.example <PASSWORD>\n', err: '', exit: 0 })
  assert.equal(sh(`[ "$PASSWORD" = ${QA_SECRET} ] && echo yes`).out, 'yes\n')
  assert.equal(sh('env | grep -c -e DOMINUS_TEST_ENV= -e PLAYWRIGHT_MCP_SECRETS_FILE').out, '0\n')
})

test('a command that fails, traces itself or writes to stderr leaks no secret, and keeps its exit code', () => {
  const r = sh('set -x; curl -s -u "$USERNAME:$PASSWORD" http://127.0.0.1:1; printf %s "$USERNAME:$PASSWORD" | base64 >&2; exit 7')
  assert.equal(r.exit, 7)
  assert.match(r.err, /bot@acme\.example:<PASSWORD>/)
  assert.ok(!(r.out + r.err).includes(QA_SECRET))
  assert.ok(!(r.out + r.err).includes(Buffer.from(`bot@acme.example:${QA_SECRET}`).toString('base64')))
})

test('input, large output and a missing command work as without it', () => {
  assert.equal(dominusEnv(['--', 'cat'], { input: 'hello' }).out, 'hello')
  assert.equal(sh('head -c 3000000 /dev/zero | tr "\\\\0" x').out.length, 3_000_000)
  assert.equal(spawnSync('bash', ['-c', `"${BIN}" -- yes | head -1`], { env, encoding: 'utf8', timeout: 10_000 }).stdout, 'y\n', 'a reader that stops early')
  const gone = dominusEnv(['--', 'no-such-command-here'])
  assert.equal(gone.exit, 127)
  assert.match(gone.err, /didn't start: no such command/)
})

test('a server left running in the background does not hold the command open', () => {
  const started = performance.now()
  assert.equal(sh('sleep 15 & echo up').out, 'up\n')
  assert.ok(performance.now() - started < 10_000)
})

test('a stop signal reaches the command', async () => {
  const child = spawn(BIN, ['--', 'bash', '-c', 'trap "echo stopped; exit 3" TERM; echo ready; while :; do sleep 0.1; done'], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  let out = ''
  child.stdout.on('data', (b: Buffer) => {
    out += b
    if (out === 'ready\n') child.kill('SIGTERM')
  })
  const exit = await new Promise(resolve => child.on('close', resolve))
  assert.deepEqual([out, exit], ['ready\nstopped\n', 3])
})

test('with no environment, or one that is gone, nothing runs and it says what to do', () => {
  for (const [extra, says] of [[{ DOMINUS_TEST_ENV: '' }, /no environment to read/], [{ DOMINUS_TEST_ENV: join(root, 'gone') }, /call the dominus tool use_environment/]] as const) {
    const r = dominusEnv(['--', 'echo', 'ran'], { env: { ...env, ...extra } })
    assert.deepEqual([r.out, r.exit], ['', 2])
    assert.match(r.err, says)
  }
  assert.match(dominusEnv([]).err, /^Usage:/)
})

test('a session started without a place for one names its run, and only a run’s id is taken', () => {
  const plain = { ...process.env, XDG_RUNTIME_DIR: root, DOMINUS_TEST_ENV: '' }
  const id = basename(run.env.DOMINUS_TEST_ENV)
  assert.deepEqual(dominusEnv(['--run', id, '--', 'bash', '-c', 'echo "$BASE_URL $PASSWORD"'], { env: plain }), { out: 'https://qa.acme.example <PASSWORD>\n', err: '', exit: 0 })
  for (const bad of ['../x', '', id.slice(1)]) assert.match(dominusEnv(['--run', bad, '--', 'echo', 'ran'], { env: plain }).err, /^Usage:/, bad)
})

test('the log says what ran without the command or a value', () => {
  const dir = join(root, 'logs')
  dominusEnv(['--', 'echo', QA_SECRET], { env: { ...env, AGENT_HUB_LOG_DIR: dir } })
  const log = readFileSync(join(dir, 'environments.log'), 'utf8')
  assert.match(log, /INFO environments: command ran \{"env":"QA","exit":0,"ms":\d+/)
  assert.ok(!log.includes(QA_SECRET))
})
