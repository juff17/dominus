import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Settings are read from a file of the test's own, set before launch.ts
// reads it.
process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'sandbox-test-')), 'settings.json')
const { launch } = await import('./launch.ts')
const { SANDBOX_FILE, SANDBOX_SETTINGS, checkoutDenies, prepareSandbox, sandboxRefusal, sandboxSettings } = await import('./sandbox.ts')

const file = JSON.parse(readFileSync(SANDBOX_FILE, 'utf8'))
const sandbox = file.sandbox
const STATE = '~/.local/state/agent-hub'

// A sandboxed agent reads anywhere it could unsandboxed (other repos, the
// main checkout, /usr, docs): Claude Code's sandbox only closes what
// denyRead names, and that's secrets alone. A folder of code there, or an
// allowRead list (which would close everything else), would take reading
// outside its repo away.
test('a sandboxed agent can still read outside its repo: only secret files are closed to reading', () => {
  const secret = /^(~\/\.ssh|~\/\.aws|~\/\.gnupg|~\/\.config\/gh|~\/\.config\/glab-cli|~\/\.docker\/config\.json|~\/\*\*\/\.env(\.[\w*]+)*|\/run\/user\/\*\/agent-hub\/(api|mcp)\.token|\/tmp\/agent-hub\/(api|mcp)\.token)$/
  for (const d of sandbox.filesystem.denyRead as string[]) assert.match(d, secret, `${d} isn't a secret file or folder`)
  assert.equal(sandbox.filesystem.allowRead, undefined, 'no allowRead list')
  // The settings an agent gets carry no more read denies than the file.
  const sent = JSON.parse(sandboxSettings(false))
  assert.deepEqual(sent.sandbox.filesystem.denyRead, sandbox.filesystem.denyRead)
  assert.equal(sent.sandbox.filesystem.allowRead, undefined)
})

// settings.json holds viewer mode commands that run outside the sandbox, and
// keys.tmux.conf is sourced into the layout's tmux: a sandboxed agent that
// could write either could run anything unsandboxed. The locks beside them
// aren't denied: a deny would leave an empty file there for the agent's
// whole life, and a lock an agent made itself only holds changes off until
// it's stale.
test('a sandboxed agent may write the hub state folder but not the files that run commands', () => {
  assert.ok(sandbox.filesystem.allowWrite.includes(STATE))
  for (const name of ['settings.json', 'keys.tmux.conf', 'monitors', 'tickets']) {
    assert.ok(sandbox.filesystem.denyWrite.includes(`${STATE}/${name}`), `${name} is write-protected`)
  }
  assert.ok(!sandbox.filesystem.denyWrite.some((d: string) => d.endsWith('.lock')), 'no lock is denied')
})

// A Unix socket open to the agent reaches the layout's tmux servers, which
// run anything they're told outside the sandbox.
test('Unix sockets are closed unless Allow local sockets is on', () => {
  assert.equal(sandbox.network.allowAllUnixSockets, false)
  assert.equal(sandboxSettings(false), SANDBOX_SETTINGS)
})

test('with local sockets allowed, an agent gets the same settings with sockets open and nothing else changed', () => {
  const open = JSON.parse(sandboxSettings(true))
  assert.equal(open.sandbox.network.allowAllUnixSockets, true)
  open.sandbox.network.allowAllUnixSockets = false
  assert.deepEqual(open, JSON.parse(SANDBOX_SETTINGS))
})

test('a sandboxed agent may not write the checkout the hub runs from, nor the logs and caches unsandboxed processes trust', () => {
  const s = JSON.parse(SANDBOX_SETTINGS)
  const deny: string[] = s.sandbox.filesystem.denyWrite
  for (const live of ['ghostty', 'hub-plugin', 'plasmoid', 'diagram-plugin', '.pre-commit-config.yaml', 'package.json']) assert.ok(deny.some(p => p.endsWith(`/${live}`) && !p.startsWith('~')), live)
  for (const p of ['~/.local/state/agent-hub/logs', '~/.local/state/agent-hub/images', '~/.cache/ghostty-layout']) assert.ok(deny.includes(p), p)
  // Its own scripts log apart, where nothing unsandboxed appends: only
  // when the hub's logs folder refuses them (the loggers' fallback), so the
  // mod and hooks in the agent's claude, which aren't sandboxed, never
  // write a folder the agent could fill with links.
  assert.match(s.env.AGENT_HUB_SANDBOX_LOG_DIR, /\/sandbox-logs$/)
  assert.equal(s.env.AGENT_HUB_LOG_DIR, undefined)
})

const settingsOf = (argv: string[]) => argv[argv.indexOf('--settings') + 1]

// A deny on a missing path would leave an empty file in its place while each
// sandboxed command runs: what the denies name is made first, never over
// what's there, and a lock, which only its taker makes, isn't.
test('what the sandbox denies is made before an agent starts, as what it is, and nothing there is touched', () => {
  const home = mkdtempSync(join(tmpdir(), 'sandbox-made-'))
  const state = join(home, '.local/state/agent-hub')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'settings.json'), '{"hub.idleLane": false}')
  prepareSandbox(() => assert.fail('nothing fails here'), home)
  assert.equal(readFileSync(join(state, 'settings.json'), 'utf8'), '{"hub.idleLane": false}', 'yours kept')
  assert.deepEqual(JSON.parse(readFileSync(join(state, 'api-tokens.json'), 'utf8')), { tokens: [] })
  assert.equal(readFileSync(join(state, 'keys.tmux.conf'), 'utf8'), '')
  for (const d of ['monitors', 'tickets', 'reviewed', 'logs', 'images']) assert.ok(statSync(join(state, d)).isDirectory(), d)
  assert.ok(statSync(join(home, '.cache/ghostty-layout')).isDirectory())
  assert.ok(!existsSync(join(state, 'settings.json.lock')), 'no lock made')
  // Every deny sandbox.json names is made.
  for (const d of sandbox.filesystem.denyWrite as string[]) assert.ok(existsSync(join(home, d.slice(2))), d)
})

test('every entry of the checkout is closed but .claude, where worktrees are, and .git, less its hooks and config', () => {
  const co = mkdtempSync(join(tmpdir(), 'sandbox-checkout-'))
  for (const d of ['.claude/worktrees/x', '.git/objects', '.git/hooks', 'plasmoid', 'docs', 'newthing', 'ghostty']) mkdirSync(join(co, d), { recursive: true })
  writeFileSync(join(co, '.git', 'config'), '')
  const denied = checkoutDenies(co)
  for (const p of ['plasmoid', 'docs', 'newthing', 'ghostty', '.git/hooks', '.git/config']) assert.ok(denied.includes(join(co, p)), p)
  assert.ok(!denied.includes(join(co, 'hub-plugin')), 'one not there gets no deny, which would leave an empty file in its place')
  for (const p of ['.claude', '.git', '.claude/worktrees', '.git/objects']) assert.ok(!denied.includes(join(co, p)), `${p} stays open`)
})

// Home as the start folder (the Default folder when none is set), or the
// checkout, would let the agent write what runs outside the sandbox, in
// ways no deny list holds: it doesn't start.
test('a sandboxed agent never starts in a folder that holds home or this checkout; one in a project or a worktree does', () => {
  const home = mkdtempSync(join(tmpdir(), 'sandbox-home-'))
  const checkout = join(home, 'projects', 'dominus')
  for (const d of ['projects/api', 'projects/dominus/.claude/worktrees/x']) mkdirSync(join(home, d), { recursive: true })
  assert.match(sandboxRefusal(home, home, checkout) ?? '', /home folder/)
  assert.match(sandboxRefusal(join(home, '..'), home, checkout) ?? '', /home folder/, 'above home holds it too')
  assert.match(sandboxRefusal(join(home, 'projects'), home, checkout) ?? '', /Dominus itself/)
  assert.match(sandboxRefusal(checkout, home, checkout) ?? '', /Dominus itself/)
  assert.equal(sandboxRefusal(join(home, 'projects', 'api'), home, checkout), null)
  assert.equal(sandboxRefusal(join(checkout, '.claude', 'worktrees', 'x'), home, checkout), null, 'a worktree of Dominus')
  assert.equal(sandboxRefusal(`${home}-other`, home, checkout), null, 'a sibling with the same start')
  // launch() says so in its plan, which startInBackground doesn't run; one
  // outside the sandbox starts anywhere.
  const task = { kind: 'task', cwd: '/', prompt: 'go', sandbox: true } as const
  assert.match(launch(task).refused ?? '', /home folder/)
  assert.equal(launch({ ...task, sandbox: false }).refused, undefined)
  assert.equal(launch({ ...task, cwd: '/p' }).refused, undefined)
})

test('a sandboxed agent follows Settings › General › Allow local sockets, and a spec can say otherwise', () => {
  const task = { kind: 'task', cwd: '/p', prompt: 'go', sandbox: true } as const
  assert.equal(settingsOf(launch(task).argv), SANDBOX_SETTINGS, 'off by default')
  writeFileSync(process.env.AGENT_HUB_SETTINGS!, JSON.stringify({ 'sandbox.localSockets': true }))
  assert.equal(JSON.parse(settingsOf(launch(task).argv)).sandbox.network.allowAllUnixSockets, true)
  assert.equal(settingsOf(launch({ ...task, localSockets: false }).argv), SANDBOX_SETTINGS)
  // An agent outside the sandbox gets no settings, sockets or not.
  assert.ok(!launch({ ...task, sandbox: false }).argv.includes('--settings'))
  writeFileSync(process.env.AGENT_HUB_SETTINGS!, '{}')
})
