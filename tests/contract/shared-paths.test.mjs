import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BIN, CONF, GHOSTTY, REPO, sandbox } from '../harness.mjs'
import { nodeJson } from '../fixtures/shell/lib.mjs'

const JSON_PATH = join(CONF, 'core', 'contract.json')
const contract = JSON.parse(readFileSync(JSON_PATH, 'utf8'))

function expected(env) {
  const dir = name => {
    const d = contract.dirs[name]
    return join(env[d.env] || d.fallback.replace(/^~/, env.HOME), d.name)
  }
  const file = name => {
    const f = contract.files[name]
    return (f.override && env[f.override]) || join(dir(f.dir), f.path)
  }
  return {
    dirs: Object.fromEntries(Object.keys(contract.dirs).map(n => [n, dir(n)])),
    files: Object.fromEntries(Object.keys(contract.files).map(n => [n, file(n)])),
    sockets: Object.fromEntries(Object.entries(contract.sockets).map(([n, s]) => [n, env[s.env] || s.default])),
  }
}

function environments(box) {
  const bare = { ...box.env }
  for (const d of Object.values(contract.dirs)) delete bare[d.env]
  for (const f of Object.values(contract.files)) if (f.override) delete bare[f.override]
  for (const s of Object.values(contract.sockets)) delete bare[s.env]
  const moved = { ...bare }
  for (const [name, f] of Object.entries(contract.files)) if (f.override) moved[f.override] = join(box.root, 'moved', name)
  for (const [name, s] of Object.entries(contract.sockets)) moved[s.env] = `moved-${name}`
  return { box: box.env, bare, moved }
}

function each(fn) {
  const box = sandbox('shared-paths')
  try {
    for (const [name, env] of Object.entries(environments(box))) fn(name, env, expected(env), box)
  } finally {
    box.cleanup()
  }
}

test('the plugin’s copies of contract.json are the same file, and contract.sh is what contract.ts makes of it', () => {
  assert.deepEqual(JSON.parse(readFileSync(join(REPO, 'plugins', 'dominus', 'lib', 'contract.json'), 'utf8')), contract)
  const box = sandbox('shared-paths-sh')
  try {
    const r = spawnSync(process.execPath, [join(CONF, 'core', 'contract.ts'), 'sh'], { env: box.env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(join(BIN, 'lib', 'contract.sh'), 'utf8'), r.stdout, 'run `node backend/core/contract.ts sh > backend/bin/lib/contract.sh`')
  } finally {
    box.cleanup()
  }
})

test('Node: contract.ts and the modules that use it resolve what the JSON says', () => {
  each((name, env, want) => {
    const m = f => JSON.stringify(join(CONF, f))
    const got = nodeJson(
      { env },
      `const c = await import(${m('core/contract.ts')})
const paths = await import(${m('core/paths.ts')})
const settings = await import(${m('settings/settings.ts')})
const log = await import(${m('core/log.ts')})
const todo = await import(${m('services/todos/store.ts')})
const images = await import(${m('core/images.ts')})
const prefs = await import(${m('settings/prefs.ts')})
const pick = (keys, fn) => Object.fromEntries(keys.map(k => [k, fn(k)]))
console.log(JSON.stringify({
  dirs: pick(${JSON.stringify(Object.keys(contract.dirs))}, c.dir),
  files: pick(${JSON.stringify(Object.keys(contract.files))}, c.file),
  sockets: pick(${JSON.stringify(Object.keys(contract.sockets))}, c.socket),
  users: { run: paths.RUN, claude: paths.CLAUDE_FILE,
    tabs: paths.TABS_SOCKET, settings: settings.settingsFile(), logs: log.logDir(),
    todos: todo.STORE, images: images.imagesDir('todo'), recents: prefs.storePaths().recents },
}))`,
    )
    assert.deepEqual({ dirs: got.dirs, files: got.files, sockets: got.sockets }, want, name)
    assert.deepEqual(got.users, {
      run: want.dirs.run,
      claude: want.files.claude,
      tabs: want.sockets.tabs,
      settings: want.files.settings,
      logs: want.files.logs,
      todos: want.files.todos,
      images: join(want.files.images, 'todo'),
      recents: want.files.recents,
    }, name)
  })
})

test('the plugin’s TypeScript (plugins/dominus/lib/ts) resolves what the JSON says', () => {
  each((name, env, want) => {
    const m = f => JSON.stringify(join(REPO, 'plugins', 'dominus', 'lib', 'ts', f))
    const got = nodeJson(
      { env },
      `const c = await import(${m('contract.ts')})
const log = await import(${m('log.ts')})
const pick = (keys, fn) => Object.fromEntries(keys.map(k => [k, fn(k)]))
console.log(JSON.stringify({
  dirs: pick(${JSON.stringify(Object.keys(contract.dirs))}, c.dir),
  files: pick(${JSON.stringify(Object.keys(contract.files))}, c.file),
  users: { logs: log.logDir() },
}))`,
    )
    assert.deepEqual({ dirs: got.dirs, files: got.files }, { dirs: want.dirs, files: want.files }, name)
    assert.deepEqual(got.users, { logs: want.files.logs }, name)
  })
})

test('shell: contract.sh and the libraries that source it resolve what the JSON says', () => {
  const vars = { dirs: contract.dirs, files: contract.files }
  const shName = n => `AH_${n.replace(/[A-Z]/g, c => `_${c}`).toUpperCase()}`
  each((name, env, want) => {
    const lines = [
      ...Object.keys(vars.dirs).map(n => `dirs.${n}=$${shName(n)}`),
      ...Object.keys(vars.files).map(n => `files.${n}=$${shName(n)}`),
      'sockets.tabs=$AH_TABS_SOCKET',
      'users.cache=$AH_LAYOUT_CACHE',
    ]
    const script = `source "$DOMINUS_LIB" || exit 9
printf '%s\\n' ${lines.map(l => `"${l}"`).join(' ')}
ah_log_dir; printf 'users.logs=%s\\n' "$REPLY"`
    const r = spawnSync('bash', ['-c', script], { env: { ...env, DOMINUS_LIB: join(BIN, 'dominus-lib.sh') }, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const got = { dirs: {}, files: {}, sockets: {}, users: {} }
    for (const line of r.stdout.trim().split('\n')) {
      const [key, ...rest] = line.split('=')
      const [group, field] = key.split('.')
      got[group][field] = rest.join('=')
    }
    assert.deepEqual({ dirs: got.dirs, files: got.files, sockets: got.sockets }, want, name)
    assert.deepEqual(got.users, { cache: want.dirs.layoutCache, logs: want.files.logs }, name)
  })
})

test('the settings path the plugin hook works out is the contract’s', () => {
  const lineOf = path => readFileSync(path, 'utf8').split('\n').find(l => l.startsWith('settings='))
  const scripts = [join(REPO, 'plugins', 'dominus', 'hooks', 'fetch-before-worktree.sh')]
  each((name, env, want) => {
    for (const path of scripts) {
      const line = lineOf(path)
      assert.ok(line, `${path} sets settings=`)
      const r = spawnSync('bash', ['-c', `${line}\nprintf %s "$settings"`], { env, encoding: 'utf8' })
      assert.equal(r.stdout, want.files.settings, `${path} in ${name}`)
    }
  })
})

test('the hooks’ and the Ghostty workspace’s tab socket is the contract’s', () => {
  const tabs = contract.sockets.tabs
  for (const hook of ['dominus-claude-start'])
    assert.ok(readFileSync(join(BIN, hook), 'utf8').includes(`\${${tabs.env}:-${tabs.default}}`), `${hook} checks the tab socket the contract names`)
  assert.match(readFileSync(join(GHOSTTY, 'bin', 'lib', 'workspace.sh'), 'utf8'), new RegExp(`^GL_TABS_SOCKET=\\$\\{GHOSTTY_TABS_SOCKET:-${tabs.default}\\}$`, 'm'))
})

test('the sandbox protects the state folder the contract names', () => {
  const state = `${contract.dirs.state.fallback}/${contract.dirs.state.name}`
  const sandboxJson = JSON.parse(readFileSync(join(CONF, 'agents', 'sandbox.json'), 'utf8')).sandbox.filesystem
  assert.ok(sandboxJson.allowWrite.includes(state))
  assert.ok(sandboxJson.denyWrite.includes(`${state}/${contract.files.settings.path}`))
})

function homePaths() {
  const box = sandbox('shared-paths-home')
  try {
    /** @type {Record<string, string | undefined>} */
    const env = { ...box.env }
    for (const d of Object.values(contract.dirs)) delete env[d.env]
    delete env.XDG_CONFIG_HOME
    const m = f => JSON.stringify(join(CONF, f))
    const got = nodeJson(
      { env },
      `const environments = await import(${m('settings/environments.ts')})
const store = await import(${m('services/logs/store.ts')})
console.log(JSON.stringify({ environments: environments.environmentsFile(), secrets: environments.secretsFile(), center: store.centerDir() }))`,
    )
    const home = box.home
    const tilde = p => {
      assert.ok(p.startsWith(`${home}/`), p)
      return `~/${p.slice(home.length + 1)}`
    }
    return Object.fromEntries(Object.entries(got).map(([k, p]) => [k, tilde(p)]))
  } finally {
    box.cleanup()
  }
}

test('a sandboxed agent can neither write the test environments nor read their secrets', () => {
  const { environments, secrets } = homePaths()
  const fs = JSON.parse(readFileSync(join(CONF, 'agents', 'sandbox.json'), 'utf8')).sandbox.filesystem
  const under = (p, dir) => p === dir || p.startsWith(`${dir}/`)
  const message = 'environments.json moved where a sandboxed agent can write it. Keep it in ~/.config/dominus, because an agent that changes a URL there would send a test password to its own server.'
  for (const p of [environments, secrets]) assert.deepEqual(fs.allowWrite.filter(w => under(p, w)), [], `${p}: ${message}`)
  assert.ok(fs.denyRead.includes(secrets), `${secrets} stays in denyRead, so no sandboxed agent reads a test password`)
})

test('the sandbox may not write log-center, where the logs screen keeps what drives its agents', () => {
  const { center } = homePaths()
  const fs = JSON.parse(readFileSync(join(CONF, 'agents', 'sandbox.json'), 'utf8')).sandbox.filesystem
  assert.ok(fs.denyWrite.includes(center), `${center}: log-center left the sandbox’s denyWrite. The logs screen’s chats, watchers and reports drive agents, so agents must not be able to write them.`)
})

test('dominusd, the approval guard and install all read a worktree’s .env from its main checkout', async () => {
  const { envFileFor } = await import(join(CONF, 'settings', 'env.ts'))
  const { envFile } = await import(join(REPO, 'plugins', 'dominus', 'lib', 'ts', 'envfile.ts'))
  const box = sandbox('env-file')
  try {
    const { DOMINUS_ENV_FILE: _, ...env } = box.env
    const main = join(realpathSync(box.root), 'main')
    const wt = join(realpathSync(box.root), 'wt')
    mkdirSync(main)
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args], { cwd: main, env, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
    }
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'first')
    git('worktree', 'add', '-q', wt)
    const installed = join(box.home, '.local', 'share', 'dominus')
    mkdirSync(installed, { recursive: true })
    symlinkSync(wt, join(installed, 'current'))
    const install = spawnSync('bash', ['-c', 'source "$1"; checkout_of "$2"', 'bash', join(REPO, 'install.sh'), wt], { env, encoding: 'utf8' })
    const want = join(main, '.env')
    assert.deepEqual(
      { dominusd: envFileFor(wt, env), guard: envFile(env), install: join(install.stdout.trim(), '.env') },
      { dominusd: want, guard: want, install: want },
      'backend/settings/env.ts, plugins/dominus/lib/ts/envfile.ts and install.sh each work out where .env is. Change them together, or the guard protects one file while dominusd reads another.',
    )
  } finally {
    box.cleanup()
  }
})
