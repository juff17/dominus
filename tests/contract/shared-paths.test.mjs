import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BIN, CONF, REPO, sandbox } from '../harness.mjs'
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

const resolved = (fixture, env) => nodeJson({ env }, `await import(${JSON.stringify(join(REPO, 'tests', 'fixtures', 'paths', fixture))})`)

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
    const got = resolved('backend-paths.mjs', env)
    assert.deepEqual({ dirs: got.dirs, files: got.files, sockets: got.sockets }, want, name)
    assert.deepEqual(got.users, {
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
    const got = resolved('plugin-paths.mjs', env)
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
      'sockets.jobs=$AH_JOBS_SOCKET',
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

test('the hooks’ tab socket is the contract’s', () => {
  const tabs = contract.sockets.tabs
  for (const hook of ['dominus-claude-start'])
    assert.ok(readFileSync(join(BIN, hook), 'utf8').includes(`\${${tabs.env}:-${tabs.default}}`), `${hook} checks the tab socket the contract names`)
})

test('dominusd, the approval guard and install agree on where .env is', async () => {
  const dominusd = (await import(join(CONF, 'settings', 'env.ts'))).envFile
  const guard = (await import(join(REPO, 'plugins', 'dominus', 'lib', 'ts', 'envfile.ts'))).envFiles
  const box = sandbox('env-file')
  try {
    const { DOMINUS_ENV_FILE: _, ...env } = box.env
    const install = spawnSync('bash', ['-c', 'source "$1"; printf %s "$ENV_DEST"', 'bash', join(REPO, 'install.sh')], { env, encoding: 'utf8' })
    const want = join(box.config, 'dominus', '.env')
    assert.deepEqual(
      { dominusd: dominusd(env), guard: guard(env)[0], install: install.stdout },
      { dominusd: want, guard: want, install: want },
      'backend/settings/env.ts, plugins/dominus/lib/ts/envfile.ts and install.sh each name where .env is. Change them together, or the guard protects one file while dominusd reads another.',
    )
  } finally {
    box.cleanup()
  }
})

test('every file in the runtime folder says why losing it in a reboot is fine', () => {
  const silent = Object.entries(contract.files).filter(([, f]) => f.dir === 'run' && !/^[A-Z].{20,}\.$/.test(f.lostInReboot ?? ''))
  assert.deepEqual(silent.map(([name]) => name), [], 'A reboot empties the runtime folder. Say in lostInReboot in backend/core/contract.json, in a sentence, why losing this file is fine. With no good reason, keep it in the state folder')
  const kept = Object.entries(contract.files).filter(([, f]) => f.dir !== 'run' && f.lostInReboot)
  assert.deepEqual(kept.map(([name]) => name), [], 'A reboot does not touch these files, so they need no lostInReboot')
})

test('no script names a file of the runtime folder without its entry', () => {
  const hooks = join(REPO, 'plugins', 'dominus', 'hooks')
  const scripts = [BIN, hooks].flatMap(dir => readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(f => join(dir, f))).filter(f => f !== join(BIN, 'lib', 'contract.sh') && statSync(f).isFile())
  assert.ok(scripts.length > 10)
  const found = scripts.filter(f => /\bAH_RUN\b|XDG_RUNTIME_DIR/.test(readFileSync(f, 'utf8')) && !f.endsWith('.test.ts'))
  assert.deepEqual(found, [], 'Add the file to backend/core/contract.json with why losing it in a reboot is fine, and use its own AH_ name')
})
