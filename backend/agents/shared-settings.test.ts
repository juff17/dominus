import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { LaunchSpec } from './launch.ts'

const root = mkdtempSync(join(tmpdir(), 'shared-settings-root-'))
process.env.DOMINUS_HOME = root
process.env.AGENT_HUB_PROMPTS = join(root, 'prompts')
process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'shared-settings-test-')), 'settings.json')
const { APPEND_SYSTEM, launch, worktreeRepo } = await import('./launch.ts')
const { set } = await import('../settings/settings.ts')
const { sandboxRules } = await import('./sandbox.ts')
const { LogsRole, logsSettings, sharedSettings, withSandbox } = await import('./shared-settings.ts')
const { PromptFile, instructions } = await import('../settings/prompts.ts')
const { GENERAL, OWN_WORKTREE } = await import('../core/prompts/shared.ts')

const FILE = fileURLToPath(new URL('./claude-settings.json', import.meta.url))
const raw = readFileSync(FILE, 'utf8')
const file = JSON.parse(raw)
const settingsOf = (argv: string[]) => JSON.parse(argv[argv.indexOf('--settings') + 1])
const RULES = sandboxRules(false)

test('the shipped file works on any machine: no secrets, env, home paths, or marketplace that others can’t add', () => {
  assert.equal(file.env, undefined, 'no environment values')
  assert.equal(file.sandbox, undefined, 'the sandbox is sandbox.json’s alone')
  assert.equal(file.statusLine, undefined, 'no status line, as it runs a script other machines don’t have')
  assert.doesNotMatch(raw, /\/home\/|\/Users\//i, 'no path into anyone’s home')
  assert.doesNotMatch(raw, /token|secret|password|api[_-]?key/i)
  const known = Object.keys(file.extraKnownMarketplaces)
  assert.deepEqual(
    file.extraKnownMarketplaces,
    {
      'claude-plugins-official': { source: { source: 'github', repo: 'anthropics/claude-plugins-official' } },
      dominus: { source: { source: 'directory' } },
    },
    'only marketplaces everyone can add',
  )
  for (const plugin of Object.keys(file.enabledPlugins)) {
    const market = plugin.split('@')[1]
    assert.ok(known.includes(market) || market === 'anthropic-plugin-directory', `${plugin} comes from a marketplace anyone can add`)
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

test('a monitor starts without the browser server, and every other agent keeps it', () => {
  const BROWSER = 'playwright@claude-plugins-official'
  const monitors: LaunchSpec[] = [
    { kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/pull/1' },
    { kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://github.com/a/b/actions/runs/1' },
    { kind: 'monitor', skill: 'logs', cwd: '/p', target: 'api' },
    { kind: 'task', cwd: '/p', resume: 's-1', label: 'monitor' },
  ]
  for (const spec of monitors) assert.deepEqual(settingsOf(launch(spec).argv).enabledPlugins, { ...file.enabledPlugins, [BROWSER]: false })
  const workers: LaunchSpec[] = [
    { kind: 'task', cwd: '/p', prompt: 'go' },
    { kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [] },
  ]
  for (const spec of workers) assert.equal(settingsOf(launch(spec).argv).enabledPlugins[BROWSER], true)
})

test('a sandboxed agent’s settings hold every sandbox rule unchanged', () => {
  for (const localSockets of [false, true]) {
    const s = settingsOf(launch({ kind: 'task', cwd: '/p', prompt: 'go', sandbox: true, localSockets }).argv)
    assert.equal(s.sandbox.network.allowAllUnixSockets, localSockets, 'sockets closed unless Allow local sockets is on')
    s.sandbox.network.allowAllUnixSockets = false
    assert.deepEqual(s.sandbox, sandboxRules(false, '/p').sandbox)
    assert.deepEqual(s.env, { ...RULES.env, DOMINUS_ROLE: 'new' })
    for (const list of ['allow', 'ask', 'deny'] as const) for (const rule of RULES.permissions[list]) assert.ok(s.permissions[list].includes(rule), `${list} ${rule}`)
  }
})

test('the merge never loosens the sandbox: its keys win, and the shared file can’t allow writes past it', () => {
  const shared = { model: 'opus', sandbox: { enabled: false }, env: { DOMINUS_SANDBOX: '0', OTHER: '1' }, permissions: { defaultMode: 'auto', allow: ['Read', 'Edit', 'Write(/etc/**)', 'MultiEdit', 'NotebookEdit', 'Bash(git commit:*)'], ask: ['Bash(git push)'], deny: ['Read(~/.ssh/**)'] } }
  const m = withSandbox(shared, RULES) as typeof RULES & { model: string; permissions: { defaultMode: string } }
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
  assert.equal(s.hooks.PreToolUse[0].hooks[0].command, "'/a b/gate'\\''s' watcher 'wait w1' || exit 2", 'Keep the PreToolUse gate and its || exit 2. Claude Code merges allow rules from the user’s and the project’s settings with ours, so the allow list alone does not hold a logs agent to its tools.')
})

test('every agent’s settings go inline as one JSON value, never as a file the next agent would read', () => {
  const specs: LaunchSpec[] = [
    { kind: 'task', cwd: '/p', prompt: 'go' },
    { kind: 'task', cwd: '/p', prompt: 'go', sandbox: true },
    { kind: 'task', cwd: '/p', prompt: 'go', readOnly: ['/p'] },
    { kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [] },
    { kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/pull/1' },
    { kind: 'draft', cwd: '/p', id: 'd1', lines: [] },
    { kind: 'logs', role: 'chat', cwd: '/code', name: 'chat x', gate: '/g' },
    { kind: 'logs', role: 'watcher', cwd: '/code', name: 'watch x', gate: '/g', command: 'wait w1' },
  ]
  const message = 'Agent settings must go as one inline JSON --settings value, never a file, because agents can write the cache and state folders and the next agent’s claude would read what they wrote.'
  for (const spec of specs) {
    const argv = launch(spec).argv
    const value = argv[argv.indexOf('--settings') + 1] ?? ''
    assert.ok(value.startsWith('{'), `${spec.kind}: ${message}`)
    assert.equal(typeof JSON.parse(value), 'object', `${spec.kind}: ${message}`)
  }
})

test('no Read() deny in the shipped settings globs from home or the root, as Claude Code walks the folder under each before every command', () => {
  const reads = (file.permissions.deny as string[]).filter(r => r.startsWith('Read('))
  assert.ok(reads.length > 0)
  for (const rule of reads) {
    const path = rule.slice('Read('.length, -1)
    assert.ok(!path.startsWith('~/**') && !path.startsWith('//'), `${rule}: A .env rule globs from the home folder. Claude Code walks the folder under every denyRead glob and Read() deny before each sandboxed command, so a home-wide glob made commands take a minute on slower machines.`)
  }
})

test('a logs agent may use only the read tools, its own MCP tools and, for a watcher, its one waiting command', () => {
  const message = 'A logs agent reads untrusted log text all day, so it gets only the read tools, its own MCP tools and its one waiting command. Adding a tool here hands it to whoever can write a log line.'
  const mcp = (names: string[]) => names.map(n => `mcp__plugin_dominus_dominus__${n}`)
  const chat = JSON.parse(logsSettings(LogsRole.Chat, { gate: '/g' }))
  assert.equal(chat.permissions.defaultMode, 'dontAsk', message)
  assert.deepEqual(chat.permissions.allow, ['Read', 'Grep', 'Glob', ...mcp(['search_logs', 'service_status', 'answer_comment'])], message)
  assert.equal(chat.permissions.ask, undefined, message)
  const watcher = JSON.parse(logsSettings(LogsRole.Watcher, { gate: '/g', command: 'wait w1' }))
  assert.equal(watcher.permissions.defaultMode, 'dontAsk', message)
  assert.deepEqual(watcher.permissions.allow, ['Read', 'Grep', 'Glob', ...mcp(['search_logs', 'service_status', 'update_watch', 'report', 'update_report', 'list_reports']), 'Bash(wait w1)'], message)
  assert.equal(watcher.permissions.ask, undefined, message)
})

test('a logs agent gets only its own system prompt, never the general one that tells agents to ask the user', () => {
  const message = 'A logs agent gets only its own system prompt. The general one tells agents to ask the user questions, and a watcher must never ask.'
  const general = [...GENERAL.split('\n\n'), ...instructions(PromptFile.General).split('\n\n')].filter(Boolean)
  assert.ok(general.length > 0)
  const specs: LaunchSpec[] = [
    { kind: 'logs', role: 'chat', cwd: '/code', name: 'chat x', gate: '/g', prompt: 'go' },
    { kind: 'logs', role: 'watcher', cwd: '/code', name: 'watch x', gate: '/g', command: 'wait w1', prompt: 'go' },
  ]
  for (const spec of specs) {
    const argv = launch(spec).argv
    const prompt = argv[argv.indexOf(APPEND_SYSTEM) + 1] ?? ''
    assert.ok(prompt.length > 0, spec.kind)
    for (const part of general) assert.ok(!prompt.includes(part), `${part.slice(0, 40)}: ${message}`)
  }
})

test('a logs agent runs on Claude Code whichever coding agent new agents get, as only its hooks hold it to its tools', t => {
  t.after(() => set('general.coder', 'claude'))
  set('general.coder', 'antigravity')
  for (const role of ['chat', 'watcher'] as const) {
    const plan = launch({ kind: 'logs', role, cwd: '/code', name: 'x', gate: '/g', command: 'wait w1', prompt: 'go' })
    assert.deepEqual([plan.argv[0], plan.coder], ['claude', undefined])
    assert.ok(settingsOf(plan.argv).hooks.PreToolUse.length)
  }
})

test('Antigravity takes no prompt when it resumes, so a draft writer there starts anew with the whole prompt', () => {
  const { argv } = launch({ kind: 'draft', cwd: '/p', id: 'd1', lines: ['Open notes: 1.'], coder: 'antigravity', revise: true, resume: 'conv-1' })
  assert.ok(!argv.includes('--conversation'))
  assert.match(argv[argv.indexOf('-i') + 1] ?? '', /revise draft d1\nOpen notes: 1\./)
})

test('an Antigravity agent with its own worktree gets one made in its repo, unless it is refused or there is no repo', () => {
  const repo = mkdtempSync(join(tmpdir(), 'agy-repo-'))
  mkdirSync(join(repo, '.git'))
  mkdirSync(join(repo, 'src'))
  const made = (o: object) => {
    const spec = { kind: 'task', cwd: repo, prompt: 'go', worktree: true, coder: 'antigravity', ...o } as const
    return worktreeRepo(spec, launch(spec))
  }
  assert.deepEqual([made({}), made({ cwd: join(repo, 'src') })], [repo, repo])
  assert.deepEqual([made({ worktree: false }), made({ sandbox: true }), made({ cwd: root }), made({ coder: 'claude' })], [null, null, null, null])
  const rules = (coder: 'claude' | 'antigravity') => {
    const { argv } = launch({ kind: 'task', cwd: repo, prompt: 'go', worktree: true, coder })
    return argv[argv.indexOf(APPEND_SYSTEM) + 1] ?? ''
  }
  assert.deepEqual([rules('claude').includes(OWN_WORKTREE), rules('antigravity').includes(OWN_WORKTREE)], [true, false], 'Antigravity has no EnterWorktree tool')
})
