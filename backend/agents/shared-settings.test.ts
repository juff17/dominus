import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { LaunchSpec } from './launch.ts'

const root = mkdtempSync(join(tmpdir(), 'shared-settings-root-'))
process.env.DOMINUS_HOME = root
process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'shared-settings-test-')), 'settings.json')
const { launch } = await import('./launch.ts')
const { SANDBOX_SETTINGS, sandboxSettings } = await import('./sandbox.ts')
const { sharedSettings, withSandbox } = await import('./shared-settings.ts')

const FILE = fileURLToPath(new URL('./claude-settings.json', import.meta.url))
const raw = readFileSync(FILE, 'utf8')
const file = JSON.parse(raw)
const settingsOf = (argv: string[]) => JSON.parse(argv[argv.indexOf('--settings') + 1])
const RULES = JSON.parse(SANDBOX_SETTINGS)

test('the shipped file works on any machine: no secrets, env, home paths, or marketplace only the maintainer has', () => {
  assert.equal(file.env, undefined, 'no environment values')
  assert.equal(file.sandbox, undefined, 'the sandbox is sandbox.json’s alone')
  assert.equal(file.statusLine, undefined, 'the status line ran a script from a folder only the maintainer has')
  assert.doesNotMatch(raw, /\/home\/|\/Users\/|jonathan/i, 'no path into anyone’s home')
  assert.doesNotMatch(raw, /token|secret|password|api[_-]?key/i)
  const known = Object.keys(file.extraKnownMarketplaces)
  for (const [name, m] of Object.entries(file.extraKnownMarketplaces) as [string, { source: { source: string } }][]) {
    assert.ok(name === 'dominus' || m.source.source === 'github', `${name} installs anywhere`)
  }
  for (const plugin of Object.keys(file.enabledPlugins)) {
    const market = plugin.split('@')[1]
    assert.ok(known.includes(market) || market === 'anthropic-plugin-directory', `${plugin} comes from a marketplace anyone can add`)
    assert.notEqual(market, 'jstack')
  }
})

test('the dominus marketplace is the checkout this Dominus runs from when nothing is installed', () => {
  const checkout = dirname(dirname(dirname(FILE)))
  assert.deepEqual((sharedSettings() as typeof file).extraKnownMarketplaces.dominus.source, { source: 'directory', path: checkout })
  assert.equal((sharedSettings('/x/dominus') as typeof file).extraKnownMarketplaces.dominus.source.path, '/x/dominus')
})

test('an installed Dominus names the current link, never the version behind it, so an update moves the plugins', t => {
  const link = join(root, 'current')
  mkdirSync(join(root, 'versions', '2.1.0'), { recursive: true })
  symlinkSync(join('versions', '2.1.0'), link)
  t.after(() => unlinkSync(link))
  const source = { source: 'directory', path: link }
  assert.deepEqual((sharedSettings() as typeof file).extraKnownMarketplaces.dominus.source, source)
  assert.deepEqual(settingsOf(launch({ kind: 'task', cwd: '/p', prompt: 'go' }).argv).extraKnownMarketplaces.dominus.source, source)
})

test('every agent starts with the shared settings, sandboxed or not', () => {
  const specs: LaunchSpec[] = [
    { kind: 'task', cwd: '/p', prompt: 'go' },
    { kind: 'task', cwd: '/p', prompt: 'go', sandbox: true },
    { kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [] },
    { kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [], sandbox: true },
    { kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/pull/1' },
  ]
  for (const spec of specs) {
    const argv = launch(spec).argv
    assert.equal(argv.filter(a => a === '--settings').length, 1, 'claude reads only one --settings')
    const s = settingsOf(argv)
    for (const key of ['model', 'effortLevel', 'outputStyle', 'enabledPlugins', 'extraKnownMarketplaces']) assert.ok(key in s, `${spec.kind}: ${key}`)
    for (const rule of file.permissions.deny) assert.ok(s.permissions.deny.includes(rule), rule)
  }
  const shared = sharedSettings()
  assert.deepEqual(settingsOf(launch(specs[0]).argv), { ...shared, env: { ...shared.env, DOMINUS_ROLE: 'new' } }, 'unsandboxed: the shared settings as they are, with the role it was started for')
})

test('a sandboxed agent’s settings hold every sandbox rule unchanged', () => {
  for (const localSockets of [false, true]) {
    const s = settingsOf(launch({ kind: 'task', cwd: '/p', prompt: 'go', sandbox: true, localSockets }).argv)
    assert.equal(s.sandbox.network.allowAllUnixSockets, localSockets, 'sockets closed unless Allow local sockets is on')
    s.sandbox.network.allowAllUnixSockets = false
    assert.deepEqual(s.sandbox, JSON.parse(sandboxSettings(false, '/p')).sandbox)
    assert.deepEqual(s.env, { ...RULES.env, DOMINUS_ROLE: 'new' })
    for (const list of ['allow', 'ask', 'deny'] as const) for (const rule of RULES.permissions[list]) assert.ok(s.permissions[list].includes(rule), `${list} ${rule}`)
  }
})

test('the merge never loosens the sandbox: its keys win, and the shared file can’t allow writes past it', () => {
  const shared = { model: 'opus', sandbox: { enabled: false }, env: { DOMINUS_SANDBOX: '0', OTHER: '1' }, permissions: { defaultMode: 'auto', allow: ['Read', 'Edit', 'Write(/etc/**)', 'MultiEdit', 'NotebookEdit', 'Bash(git commit:*)'], ask: ['Bash(git push)'], deny: ['Read(~/.ssh/**)'] } }
  const m = withSandbox(shared, RULES) as typeof RULES & { model: string }
  assert.deepEqual(m.sandbox, RULES.sandbox)
  assert.equal(m.env.DOMINUS_SANDBOX, '1')
  assert.equal(m.env.OTHER, '1')
  assert.equal(m.model, 'opus')
  assert.equal(m.permissions.defaultMode, 'auto')
  assert.deepEqual(m.permissions.allow.filter((r: string) => !RULES.permissions.allow.includes(r)), ['Read', 'Bash(git commit:*)'])
  assert.ok(m.permissions.ask.includes('Bash(git push)'), 'the shared file’s asks only tighten')
  assert.ok(m.permissions.deny.includes('Read(~/.ssh/**)'))
})

test('a sandboxed agent can’t write the shipped settings file', () => {
  const backend = join(dirname(dirname(dirname(FILE))), 'backend')
  assert.ok(RULES.sandbox.filesystem.denyWrite.includes(backend), backend)
  assert.ok(FILE.startsWith(backend + '/'))
})

test('a model, mode or effort picked in Dominus goes as a flag; Default leaves the file’s', () => {
  const picked = launch({ kind: 'task', cwd: '/p', prompt: 'go', model: 'sonnet', mode: 'plan', effort: 'low' }).argv
  for (const [flag, v] of [['--model', 'sonnet'], ['--permission-mode', 'plan'], ['--effort', 'low']]) assert.equal(picked[picked.indexOf(flag) + 1], v)
  const left = launch({ kind: 'task', cwd: '/p', prompt: 'go', model: 'default', mode: 'default', effort: 'default' }).argv
  for (const flag of ['--model', '--permission-mode', '--effort']) assert.ok(!left.includes(flag), flag)
  const s = settingsOf(left)
  assert.equal(s.model, file.model)
  assert.equal(s.effortLevel, file.effortLevel)
  assert.equal(s.permissions.defaultMode, file.permissions.defaultMode)
})

test('a logs watcher that is resumed keeps every read-only flag it started with', () => {
  const spec = { kind: 'logs', role: 'watcher', cwd: '/code', name: 'watch x', model: 'haiku', effort: 'low', prompt: 'go on', command: 'wait w1', gate: "/a b/gate's" } as const
  const first = launch(spec).argv
  const again = launch({ ...spec, resume: 'session-1' }).argv
  assert.deepEqual(again.filter((a, i) => a !== '--resume' && again[i - 1] !== '--resume'), first)
  assert.equal(again[again.indexOf('--resume') + 1], 'session-1')
  assert.deepEqual([first.includes('dontAsk'), first.includes('--tools=Read,Grep,Glob,Bash')], [true, true])
  const s = JSON.parse(first[first.indexOf('--settings') + 1] ?? '')
  assert.equal(s.hooks.PreToolUse[0].hooks[0].command, "'/a b/gate'\\''s' watcher 'wait w1' || exit 2")
})
