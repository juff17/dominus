import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { BIN, REPO } from '../harness.mjs'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

const ID = '7b6801c5-720d-4bdb-8781-750c2dc577da'
let w
let d
let agy
let answers

async function get(path) {
  const res = await d.call('GET', path)
  assert.deepEqual(check('GET', path, res), [], `GET ${path} answered ${res.status}`)
  return res.body
}
async function agentWhen(what, is) {
  const end = Date.now() + 15_000
  for (;;) {
    const a = (await get('/v1/snapshot')).agents.find(x => x.id === ID)
    if (is(a)) return a
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}: ${JSON.stringify(a)}`)
    await sleep(100)
  }
}
const hook = event => agy.stdin.write(`hook ${JSON.stringify({ conversationId: ID, rootConversationId: ID, workspacePaths: [join(w.root, 'projects', 'api')], ...event })}\n`)

before(async () => {
  w = await world()
  const home = join(w.root, 'antigravity')
  const logs = join(home, 'brain', ID, '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  const at = new Date(Date.now() + 60_000).toISOString()
  const step = (step_index, source, type, o) => ({ step_index, source, type, status: 'DONE', created_at: at, ...o })
  w.box.write(
    join(logs, 'transcript_full.jsonl'),
    [
      step(0, 'USER_EXPLICIT', 'USER_INPUT', { content: '<USER_REQUEST>\nFix the export\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx\n</ADDITIONAL_METADATA>' }),
      step(1, 'MODEL', 'PLANNER_RESPONSE', { model: 'gemini-4-carbon-low', input_tokens: 100, cache_read_tokens: 900, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
    ]
      .map(e => `${JSON.stringify(e)}\n`)
      .join(''),
  )
  w.env.DOMINUS_ANTIGRAVITY_DIR = home
  symlinkSync('/bin/bash', join(w.bin, 'agy'))
  agy = spawn(join(w.bin, 'agy'), ['-c', `while read -r kind line; do case $kind in hook) "${join(BIN, 'dominus-session-hook')}" antigravity <<<"$line" >/dev/null ;; mcp) "${join(BIN, 'dominus-mcp')}" <<<"$line" ;; esac; done`], { env: w.env, stdio: ['pipe', 'pipe', 'ignore'] })
  answers = createInterface({ input: agy.stdout })[Symbol.asyncIterator]()
  d = await w.dominusd()
})
after(async () => {
  agy?.kill()
  await w?.close()
})

test('an Antigravity session shows on the board from its hooks, works, rests, and leaves when it closes', async () => {
  hook({ hookEventName: 'PreInvocation' })
  const a = await agentWhen('the session', x => x)
  assert.deepEqual([a.coder, a.state, a.title, a.cmd, a.repo, a.ctx, a.jobId], ['antigravity', 'working', 'Fix the export', 'Bash(npm test)', 'api', 1000, null])
  const { turns } = await get(`/v1/agents/${ID}/transcript`)
  assert.deepEqual(turns.map(x => [x.role, x.text]), [['tool', 'Bash(npm test)'], ['user', 'Fix the export']])
  assert.deepEqual((await get(`/v1/agents/${ID}/last-message`)).message, { who: 'you', text: 'Fix the export' })
  agy.stdin.write(`mcp ${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_note', arguments: { title: 'From Antigravity', message: 'The export works' } } })}\n`)
  const { result } = JSON.parse((await answers.next()).value)
  assert.equal(result.isError, false, JSON.stringify(result))
  const note = (await get('/v1/snapshot')).notes.find(n => n.title === 'From Antigravity')
  assert.equal(note?.session, ID, 'its MCP call is tied to its own session')
  hook({ hookEventName: 'Stop' })
  await agentWhen('the session to rest', x => x.state === 'idle')
  agy.stdin.end()
  await agentWhen('the session to leave', x => x === undefined)
})

test('Claude Code’s own agents carry no coder', async () => {
  const agents = (await get('/v1/snapshot')).agents.filter(a => a.id !== ID)
  assert.ok(agents.length)
  assert.ok(agents.every(a => !('coder' in a)))
})

test('the Antigravity plugin’s hooks run the session hook for every event it reads', () => {
  const { 'dominus-session': hooks } = JSON.parse(readFileSync(join(REPO, 'plugins', 'antigravity', 'hooks.json'), 'utf8'))
  assert.deepEqual(Object.keys(hooks).sort(), ['PostToolUse', 'PreInvocation', 'PreToolUse', 'SessionStart', 'Stop'])
  for (const h of Object.values(hooks).flat().flatMap(x => x.hooks ?? [x])) assert.match(h.command, /\/backend\/bin\/dominus-session-hook antigravity$/)
})

test('setting general.coder to antigravity swaps model labels and starts hosted agy agents on the board', async () => {
  const folder = join(w.root, 'projects', 'api')
  const patched = await d.call('PATCH', '/v1/settings', { 'general.coder': 'antigravity' })
  assert.equal(patched.status, 200)
  const modelRow = patched.body.sections.flatMap(s => s.rows).find(r => r.key === 'newAgent.task.model')
  assert.deepEqual(
    modelRow.choices.map(c => c.label),
    ['default', 'Gemini Neon (Fable)', 'Gemini Carbon (Opus)', 'Gemini Hydrogen (Sonnet)', 'Gemini Helium (Haiku)'],
  )
  rmSync(join(w.bin, 'agy'), { force: true })
  writeFileSync(join(w.bin, 'agy'), `#!/bin/sh
printf '%s\\t%s\\n' "$DOMINUS_ROLE" "$*" > "${join(w.root, 'agy-args')}"
exec sleep 60
`)
  chmodSync(join(w.bin, 'agy'), 0o755)
  const started = await d.call('POST', '/v1/agents?wait=true', { folder, prompt: 'Check agy launch', model: 'opus', effort: 'high', permissionMode: 'auto', inWorktree: false, isSandboxed: false })
  assert.equal(started.body.isOk, true, started.body.message)
  let found
  for (let i = 0; i < 100 && !found; i++) {
    found = (await get('/v1/snapshot')).agents.find(x => x.jobId === started.body.jobId)
    if (!found) await sleep(100)
  }
  assert.ok(found, 'hosted agy agent did not appear on the board')
  assert.equal(found.coder, 'antigravity')
  assert.equal(found.title, 'Check agy launch')
  assert.match(readFileSync(join(w.root, 'agy-args'), 'utf8'), /^new\t--model gemini-4-carbon-high --mode auto -i Check agy launch/)

  const mon = await d.call('POST', '/v1/monitors/pipeline?wait=true', { target: 'github.com/jd/dot-demo@main' })
  assert.equal(mon.body.isOk, true, mon.body.message)
  let monAgent
  for (let i = 0; i < 100 && !monAgent; i++) {
    monAgent = (await get('/v1/snapshot')).agents.find(x => x.coder === 'antigravity' && x.watcher)
    if (!monAgent) await sleep(100)
  }
  assert.ok(monAgent, 'hosted agy monitor did not classify as a watcher')
  assert.equal(monAgent.monitor, true)
  assert.equal(monAgent.monitors.length, 1)
  assert.equal(monAgent.monitors[0].kind, 'pr-babysit')
})
