import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'sandbox-test-')), 'settings.json')
const ENV_FILE = join(mkdtempSync(join(tmpdir(), 'sandbox-env-')), '.env')
writeFileSync(ENV_FILE, 'JIRA_API_TOKEN=x\n')
process.env.DOMINUS_ENV_FILE = ENV_FILE
const { launch } = await import('./launch.ts')
const { file: contractFile } = await import('../core/contract.ts')
const { checkoutDenies, isSecretName, prepareSandbox, sandboxRefusal, sandboxRules, secretReadDenies } = await import('./sandbox.ts')

const file = JSON.parse(readFileSync(new URL('./sandbox.json', import.meta.url), 'utf8'))
const sandbox = file.sandbox
const STATE = '~/.local/state/agent-hub'

test('a sandboxed agent can still read outside its repo: only secret files are closed to reading', () => {
  const secret = /^(~\/\.ssh|~\/\.aws|~\/\.gnupg|~\/\.config\/gh|~\/\.config\/glab-cli|~\/\.docker\/config\.json|~\/\.config\/dominus\/environment-secrets\.json(\.broken-\*)?|(\/run\/user\/\*|\/tmp)\/agent-hub\/test-env-secrets|\*\*\/\.env(\.[\w*]+)*|\/run\/user\/\*\/agent-hub\/(api|mcp)\.token|\/tmp\/agent-hub\/(api|mcp)\.token)$/
  for (const d of sandbox.filesystem.denyRead as string[]) assert.match(d, secret, `${d} isn't a secret file or folder`)
  assert.equal(sandbox.filesystem.allowRead, undefined, 'no allowRead list')
  const sent = sandboxRules(false, undefined, mkdtempSync(join(tmpdir(), 'sandbox-checkout-')))
  assert.deepEqual(sent.sandbox.filesystem.denyRead, [...sandbox.filesystem.denyRead, ENV_FILE])
  assert.ok(!('allowRead' in sent.sandbox.filesystem))
  assert.ok(sandbox.filesystem.denyRead.includes('~/.config/dominus/environment-secrets.json.broken-*'), 'a damaged secrets file is kept aside under this name, and it still holds secrets')
})

test('a checkout’s .env that links to the moved file closes the file it links to', () => {
  const checkout = mkdtempSync(join(tmpdir(), 'sandbox-checkout-'))
  const moved = join(realpathSync(mkdtempSync(join(tmpdir(), 'sandbox-moved-'))), '.env')
  writeFileSync(moved, 'JIRA_API_TOKEN=x\n')
  symlinkSync(moved, join(checkout, '.env'))
  const sent = sandboxRules(false, undefined, checkout)
  assert.deepEqual(sent.sandbox.filesystem.denyRead, [...sandbox.filesystem.denyRead, ENV_FILE, moved])
})

test('the user’s API and MCP tokens stay unreadable at both places the runtime folder can be', () => {
  const message = 'api.token or mcp.token left the sandbox’s denyRead. Agents must never hold the user’s token, so both files stay unreadable in backend/agents/sandbox.json and the approval guard keeps refusing commands that name them.'
  const sent: string[] = sandboxRules(false, '/p').sandbox.filesystem.denyRead
  for (const name of ['apiToken', 'mcpToken'] as const) {
    for (const env of [{ XDG_RUNTIME_DIR: '/run/user/*', HOME: '/h' }, { HOME: '/h' }]) {
      const path = contractFile(name, env)
      assert.ok(sandbox.filesystem.denyRead.includes(path), `${path}: ${message}`)
      assert.ok(sent.includes(path), `${path}: ${message}`)
    }
  }
})

test('of the hub state folder, a sandboxed agent may write only its run folders and its own logs', () => {
  const open = (sandbox.filesystem.allowWrite as string[]).filter(p => STATE.startsWith(p) || p.startsWith(STATE))
  assert.deepEqual(open, [`${STATE}/runs`, `${STATE}/sandbox-logs`], 'the rest is state dominusd trusts, such as todos.json and history.json: a new store must stay closed')
  for (const name of ['settings.json', 'monitors', 'tickets', 'jobs']) {
    assert.ok(sandbox.filesystem.denyWrite.includes(`${STATE}/${name}`), `${name} is write-protected`)
  }
  assert.ok(!sandbox.filesystem.denyWrite.some((d: string) => d.endsWith('.lock')), 'no lock is denied')
})

test('Unix sockets are closed unless Allow local sockets is on', () => {
  assert.equal(sandbox.network.allowAllUnixSockets, false)
})

test('with local sockets allowed, an agent gets the same settings with sockets open and nothing else changed', () => {
  const open = sandboxRules(true)
  assert.equal(open.sandbox.network.allowAllUnixSockets, true)
  open.sandbox.network.allowAllUnixSockets = false
  assert.deepEqual(open, sandboxRules(false))
})

test('a sandboxed agent may not write the checkout the hub runs from, nor the logs and caches unsandboxed processes trust', () => {
  const s = sandboxRules(false)
  const deny: string[] = s.sandbox.filesystem.denyWrite
  for (const live of ['ghostty', 'plugins', '.pre-commit-config.yaml', 'package.json']) assert.ok(deny.some(p => p.endsWith(`/${live}`) && !p.startsWith('~')), live)
  for (const p of ['~/.local/state/agent-hub/logs', '~/.local/state/agent-hub/images', '~/.cache/ghostty-layout']) assert.ok(deny.includes(p), p)
  assert.match(s.env.AGENT_HUB_SANDBOX_LOG_DIR, /\/sandbox-logs$/)
  assert.equal(s.env.AGENT_HUB_LOG_DIR, undefined)
})

const settingsOf = (argv: string[]) => JSON.parse(argv[argv.indexOf('--settings') + 1])
const SANDBOX = sandboxRules(false, '/p').sandbox

test('what the sandbox denies is made before an agent starts, as what it is, and nothing there is touched', () => {
  const home = mkdtempSync(join(tmpdir(), 'sandbox-made-'))
  const state = join(home, '.local/state/agent-hub')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'settings.json'), '{"hub.idleLane": false}')
  prepareSandbox(() => assert.fail('nothing fails here'), home)
  assert.equal(readFileSync(join(state, 'settings.json'), 'utf8'), '{"hub.idleLane": false}', 'yours kept')
  assert.deepEqual(JSON.parse(readFileSync(join(state, 'api-tokens.json'), 'utf8')), { tokens: [] })
  for (const d of ['monitors', 'tickets', 'reviewed', 'logs', 'images']) assert.ok(statSync(join(state, d)).isDirectory(), d)
  assert.ok(statSync(join(home, '.cache/ghostty-layout')).isDirectory())
  assert.ok(!existsSync(join(state, 'settings.json.lock')), 'no lock made')
  for (const d of [...sandbox.filesystem.denyWrite, ...sandbox.filesystem.allowWrite.filter((p: string) => p.startsWith(STATE))] as string[]) assert.ok(existsSync(join(home, d.slice(2))), d)
})

test('every entry of the checkout is closed but .claude, where worktrees are, and .git, less its hooks and config', () => {
  const co = mkdtempSync(join(tmpdir(), 'sandbox-checkout-'))
  for (const d of ['.claude/worktrees/x', '.git/objects', '.git/hooks', 'docs', 'newthing', 'ghostty']) mkdirSync(join(co, d), { recursive: true })
  writeFileSync(join(co, '.git', 'config'), '')
  const denied = checkoutDenies(co)
  for (const p of ['docs', 'newthing', 'ghostty', '.git/hooks', '.git/config']) assert.ok(denied.includes(join(co, p)), p)
  assert.ok(!denied.includes(join(co, 'plugins')), 'one not there gets no deny, which would leave an empty file in its place')
  for (const p of ['.claude', '.git', '.claude/worktrees', '.git/objects']) assert.ok(!denied.includes(join(co, p)), `${p} stays open`)
})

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
  const task = { kind: 'task', cwd: '/', prompt: 'go', sandbox: true } as const
  assert.match(launch(task).refused ?? '', /home folder/)
  assert.equal(launch({ ...task, sandbox: false }).refused, undefined)
  assert.equal(launch({ ...task, cwd: '/p' }).refused, undefined)
})

test('a sandboxed agent follows Settings › General › Allow local sockets, and a spec can say otherwise', () => {
  const task = { kind: 'task', cwd: '/p', prompt: 'go', sandbox: true } as const
  assert.deepEqual(settingsOf(launch(task).argv).sandbox, SANDBOX, 'off by default')
  writeFileSync(process.env.AGENT_HUB_SETTINGS!, JSON.stringify({ 'sandbox.localSockets': true }))
  assert.equal(settingsOf(launch(task).argv).sandbox.network.allowAllUnixSockets, true)
  assert.deepEqual(settingsOf(launch({ ...task, localSockets: false }).argv).sandbox, SANDBOX)
  assert.equal(settingsOf(launch({ ...task, sandbox: false }).argv).sandbox, undefined)
  writeFileSync(process.env.AGENT_HUB_SETTINGS!, '{}')
})

test('.env rules walk only the agent’s folder, never the whole home folder', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'sandbox-cwd-')))
  const deny = sandboxRules(false, cwd).sandbox.filesystem.denyRead
  for (const name of ['.env', '.env.local', '.env.*.local', '.env.production']) assert.ok(deny.includes(join(cwd, '**', name)), name)
  assert.ok(!deny.some(p => p.startsWith('~/**') || p.startsWith('**/')), 'A .env rule globs from the home folder. Claude Code walks the folder under every denyRead glob and Read() deny before each sandboxed command, so a home-wide glob made commands take a minute on slower machines.')
  assert.ok(deny.includes(ENV_FILE), 'the Jira login’s .env stays closed')
  for (const p of ['~/.ssh', '~/.config/gh', '/tmp/agent-hub/mcp.token']) assert.ok(deny.includes(p), p)
})

test('a worktree also closes the .env files of its main checkout, by path, skipping node_modules', () => {
  const main = realpathSync(mkdtempSync(join(tmpdir(), 'sandbox-main-')))
  const wt = join(main, '.claude', 'worktrees', 'w')
  for (const d of [join(main, '.git', 'worktrees', 'w'), join(main, 'api'), join(main, 'node_modules', 'pkg'), wt]) mkdirSync(d, { recursive: true })
  writeFileSync(join(main, '.git', 'worktrees', 'w', 'commondir'), '../..\n')
  writeFileSync(join(wt, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'w')}\n`)
  for (const f of ['.env', 'api/.env.staging', 'api/.env.dev.local', '.env.example', 'node_modules/pkg/.env']) writeFileSync(join(main, f), 'X=1\n')
  const deny = secretReadDenies(wt, '/nowhere')
  for (const f of ['.env', 'api/.env.staging', 'api/.env.dev.local']) assert.ok(deny.includes(join(main, f)), f)
  for (const f of ['.env.example', 'node_modules/pkg/.env']) assert.ok(!deny.includes(join(main, f)), `${f} stays open`)
  assert.ok(deny.includes(join(wt, '**', '.env')))
  const globs = (at: string) => (sandbox.filesystem.denyRead as string[]).filter(p => p.startsWith('**/')).map(p => join(at, p))
  assert.deepEqual(secretReadDenies(main, '/nowhere'), globs(main), 'the main checkout itself needs no walk')
  assert.deepEqual(secretReadDenies(wt, main), globs(wt), 'a checkout that is the home folder is never walked')
})

test('secret names are the sandbox’s .env globs', () => {
  for (const n of ['.env', '.env.local', '.env.dev.local', '.env.production', '.env.prod', '.env.staging', '.env.stage']) assert.ok(isSecretName(n), n)
  for (const n of ['.env.example', '.envrc', 'env', '.env.dev', 'x.env']) assert.ok(!isSecretName(n), n)
})
