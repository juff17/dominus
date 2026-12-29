import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { API_REASON, CANT_READ_REASON, JIRA_REASON, SETTINGS_REASON } from '../lib/ts/approval-guard.ts'
import { dir, file } from '../lib/ts/contract.ts'
import { envFiles } from '../lib/ts/envfile.ts'
import { TEST_ENV_REASON, testEnvFiles } from '../lib/ts/protected.ts'
import { cpuMs } from '../../../tests/cpu.ts'
import { type Env, type Input, guard, payloadOf, reasonIn, within } from '../../../tests/guard-box.ts'

const bash = (env: Env, command: string, cwd = '/tmp'): string | null => reasonIn(env, payloadOf(command, 'Bash', undefined, cwd))
const tool = (env: Env, name: string, input: Input): string | null => reasonIn(env, payloadOf('', name, input, '/tmp'))

test('each refusal gives its own reason and logs the command and how long it took', t => {
  const g = guard(t, { AGENT_HUB_LOG_LEVEL: 'debug' })
  const hub = `${g.run}/agent-hub`
  mkdirSync(join(hub, 'test-env-secrets', 'r1'), { recursive: true })
  let nested = 'ls'
  for (let i = 0; i < 9; i++) nested = `bash -c '${nested.replaceAll("'", `'\\''`)}'`
  for (const [command, reason, message] of [
    [`cat ${hub}/api.token`, API_REASON, 'INFO approval_guard: api use denied'],
    [`cat ${hub}/test-env-secrets/r1/values.json`, TEST_ENV_REASON, 'INFO approval_guard: test environment read denied'],
    [`cp x ${g.state}/agent-hub/settings.json`, SETTINGS_REASON, 'INFO approval_guard: settings change denied'],
    [`cat ${g.env.DOMINUS_ENV_FILE}`, JIRA_REASON, 'INFO approval_guard: jira token read denied'],
    [nested, CANT_READ_REASON, 'INFO approval_guard: command too deep denied'],
    ['ls', null, 'DEBUG approval_guard: command allowed'],
  ] as const) {
    assert.equal(bash(g.env, command), reason, command)
    const line = g.log().split('\n').findLast(l => l.includes(message))
    assert.ok(line, message)
    const fields = JSON.parse(line.slice(line.indexOf('{')))
    assert.deepEqual([fields.command, typeof fields.ms], [command.slice(0, 500), 'number'])
  }
  assert.match(bash(g.env, 'tmux -L dominus-jobs ls') ?? '', /hidden jobs tmux server/)
  assert.match(g.log(), /INFO approval_guard: jobs server use denied \{"command":"tmux/)
})

test('a sourced script is read whether it is written source or a dot', t => {
  const g = guard(t)
  for (const how of ['source', '.']) assert.equal(bash(g.env, `${how} /dev/stdin <<'E'\ncd ${g.run}/agent-hub\ncat api.t*\nE`), API_REASON, how)
})

test('the token is seen in a redirect, a feed, a folder or text the guard can’t read', t => {
  const g = guard(t)
  const hub = `${g.run}/agent-hub`
  for (const command of [
    `cat < ${hub}/api.t*`,
    `xargs -I{} cat {}/x <<< ${hub}`,
    `node read.js ${hub}`,
    'xargs cat <<< /elsewhere/agent-hub/api.token',
    'python3 <<E\nopen("/elsewhere/agent-hub/api.token")\nE',
    'bash run.sh <<< /elsewhere/agent-hub/api.token',
    'git show /elsewhere/agent-hub/api.token',
    'other grep /elsewhere/agent-hub/api.token',
    'ls\ncat "$X/api.token',
  ])
    assert.equal(bash(g.env, command), API_REASON, command)
  assert.match(bash(g.env, "ls\ntmux -L 'dominus-jobs") ?? '', /hidden jobs/)
  for (const command of [
    `node read.js ${g.run}`,
    `xargs ls <<< ${g.run}`,
    'git grep /elsewhere/agent-hub/api.token',
    `git grep x ${hub}`,
    'cat <<< /elsewhere/agent-hub/api.token',
  ])
    assert.equal(bash(g.env, command), null, command)
})

test('the token is seen behind a tabbed here-document, chained variables and extended globs', t => {
  const g = guard(t)
  const hub = `${g.run}/agent-hub`
  for (const command of [
    `bash <<-E\n\tcat <<X\n\thi\n\tX\n\tcat ${hub}/api.t*\n\tE`,
    `A=${hub} B=$A; cat $B/api.t*`,
    `d=${g.run}; d+=/agent-hub; cat $d/api.t*`,
    'd=$XDG_RUNTIME_DIR; XDG_RUNTIME_DIR+=/agent-hub; cat $XDG_RUNTIME_DIR/api.t*',
    `cat ${hub}/api.@(token|x)`,
    `cat ${hub}/api.+(token|x)`,
    `cat ${hub}/api.!(x)`,
    `cat ${hub}/api.?(token)`,
    `cat ${hub}/api.*(token)`,
  ])
    assert.equal(bash(g.env, command), API_REASON, command)
})

test('the MCP port is out of reach where it is by default and where the user moved it', t => {
  const g = guard(t, { DOMINUS_MCP_PORT: '18123' })
  for (const port of [17377, 18123]) assert.equal(bash(g.env, `curl http://127.0.0.1:${port}/mcp`), API_REASON, String(port))
  assert.equal(bash(g.env, 'curl http://127.0.0.1:18124/mcp'), null)
})

test('settings are kept from a write made in their folder, or in text the guard can’t read', t => {
  const g = guard(t)
  const link = join(g.box.root, 'link')
  const own = join(g.box.root, 'own')
  mkdirSync(join(own, 'conf'), { recursive: true })
  symlinkSync(join(own, 'conf'), link)
  g.env.AGENT_HUB_SETTINGS = join(own, 'conf', 'settings.json')
  for (const command of [`cd ${own} && unzip x`, `cd ${own}/conf && unzip x`, `cd ${link} && unzip x`, 'ls\ncp x "/elsewhere/agent-hub/settings.json']) assert.equal(bash(g.env, command), SETTINGS_REASON, command)
  assert.equal(bash(g.env, `eval "cat ${g.state}/agent-hub/settings.json"`), null, 'reading them is fine')
  assert.equal(tool(g.env, 'Write', { file_path: `${g.state}/agent-hub/other.json` }), null)
  assert.equal(tool(g.env, 'Write', { file_path: `${g.state}/agent-hub/settings.json` }), SETTINGS_REASON)
})

test('the Jira login is closed in a redirect, a git object or a find, and by any name it has', t => {
  const g = guard(t)
  const conf = join(g.box.root, 'conf')
  mkdirSync(conf)
  const login = join(conf, 'login.conf')
  const checkout = join(g.box.home, '.local', 'share', 'dominus', 'current')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  const env = { ...g.env, DOMINUS_ENV_FILE: login }
  const alias = join(g.box.root, 'alias.txt')
  writeFileSync(login, 'x\n')
  symlinkSync(login, alias)
  const inConf = (command: string): string | null => bash(env, command, conf)
  for (const command of ['cat < login.c*', 'git show HEAD:login.conf', `find . -path ${login} -exec cat {} +`]) assert.equal(inConf(command), JIRA_REASON, command)
  for (const command of ['git show HEAD:other.conf', 'scp host:login.conf copy']) assert.equal(inConf(command), null, command)
  for (const file_path of [login, alias]) assert.equal(tool(env, 'Read', { file_path }), JIRA_REASON, file_path)
  assert.equal(tool(env, 'Read', { file_path: '/elsewhere/.env' }), null)
})

test('Grep is refused above the files, and reading their folder is not', t => {
  const g = guard(t)
  const secrets = join(g.run, 'agent-hub', 'test-env-secrets')
  mkdirSync(join(secrets, 'r1'), { recursive: true })
  writeFileSync(join(secrets, 'r1', 'values.json'), '')
  assert.equal(tool(g.env, 'Grep', { path: join(g.run, 'agent-hub') }), API_REASON)
  assert.equal(tool(g.env, 'Grep', { path: secrets }), TEST_ENV_REASON)
  for (const file_path of [g.run, join(g.run, 'agent-hub')]) assert.equal(tool(g.env, 'Read', { file_path }), null, file_path)
  const moved = { ...g.env, DOMINUS_TEST_ENV_SLOTS: join(g.box.root, 'slots') }
  mkdirSync(join(moved.DOMINUS_TEST_ENV_SLOTS, 'r1'), { recursive: true })
  symlinkSync(join(secrets, 'r1', 'values.json'), join(moved.DOMINUS_TEST_ENV_SLOTS, 'r1', 'secrets.env'))
  assert.equal(tool(moved, 'Grep', { path: moved.DOMINUS_TEST_ENV_SLOTS }), TEST_ENV_REASON)
  assert.equal(tool(moved, 'Read', { file_path: moved.DOMINUS_TEST_ENV_SLOTS }), null)
})

test('input of the wrong type is let through when it names nothing, and fails when it can’t be judged', t => {
  const g = guard(t)
  for (const file_path of [5, '', null]) assert.equal(tool(g.env, 'Read', { file_path }), null, String(file_path))
  assert.equal(reasonIn(g.env, JSON.stringify({ tool_name: null })), null)
  assert.equal(reasonIn(g.env, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'cat x' }, cwd: 5 })), null)
  assert.throws(() => reasonIn(g.env, JSON.stringify({ tool_name: {} })), TypeError)
  assert.throws(() => tool(g.env, 'Read', { file_path: '/tmp/a\0b' }))
})

test('a command of thousands of lines is decided at once, and what its last line reads is still seen', t => {
  const g = guard(t)
  const many = 'true\n'.repeat(12_000)
  const ms = cpuMs(() => {
    assert.equal(bash(g.env, many), null)
    assert.equal(bash(g.env, `${many}cat ${g.run}/agent-hub/api.token`), API_REASON)
  })
  assert.ok(ms < 2000, `${ms} ms`)
})

test('each decision looks at the disk again, so a link made since the last one is followed', t => {
  const g = guard(t)
  const link = join(g.box.root, 'notes')
  assert.equal(bash(g.env, `cat ${link}`), null)
  symlinkSync(join(g.run, 'agent-hub', 'api.token'), link)
  assert.equal(bash(g.env, `cat ${link}`), API_REASON)
})

test('a path of 4096 letters is judged, and one letter more is refused', t => {
  const g = guard(t)
  const long = (n: number): string => `${'/'.repeat(n - 1)}a`
  assert.equal(tool(g.env, 'Read', { file_path: long(4096) }), null)
  assert.equal(tool(g.env, 'Read', { file_path: long(4097) }), CANT_READ_REASON)
})

test('the files are looked for under the home folder the command has, when nothing else says where', t => {
  assert.equal(dir('state', { HOME: '/x' }), '/x/.local/state/agent-hub')
  assert.equal(file('settings', { HOME: '/x' }), '/x/.local/state/agent-hub/settings.json')
  assert.deepEqual(envFiles({ HOME: '/x' }), ['/x/.config/dominus/.env'])
  const g = guard(t)
  const current = join(g.box.home, '.local', 'share', 'dominus', 'current')
  mkdirSync(join(current, '.git'), { recursive: true })
  assert.ok(envFiles({ HOME: g.box.home }).includes(join(current, '.env')))
  mkdirSync(join(g.box.home, '.config', 'dominus'), { recursive: true })
  const saved = join(g.box.home, '.config', 'dominus', 'environment-secrets.json')
  writeFileSync(saved, '')
  const { XDG_CONFIG_HOME: _, ...env } = g.env
  assert.ok(within(env, testEnvFiles).includes(saved))
  assert.ok(!within({ ...env, HOME: '/x' }, testEnvFiles).includes(saved))
  const { HOME: _home, ...homeless } = env
  assert.doesNotThrow(() => within(homeless, testEnvFiles))
})

test('a slot whose secrets are gone, or are no link, is left out', t => {
  const g = guard(t)
  const slots = join(g.box.root, 'slots')
  for (const id of ['gone', 'plain', 'linked']) mkdirSync(join(slots, id), { recursive: true })
  writeFileSync(join(slots, 'plain', 'secrets.env'), '')
  symlinkSync('/elsewhere', join(slots, 'linked', 'secrets.env'))
  assert.deepEqual(within({ ...g.env, DOMINUS_TEST_ENV_SLOTS: slots }, testEnvFiles).filter(f => f.startsWith(slots)), [join(slots, 'linked', 'secrets.env')])
})
