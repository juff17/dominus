// Contract: core/contract.json names the folders, files and tmux sockets the
// hub's Node, Python and shell parts share, and each part resolves them the
// same way. Every reader is run in the same environments, with the XDG
// folders set, with none set but HOME, and with each override set, and
// must give the paths the JSON says.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BIN, CONF, REPO, sandbox } from '../harness.mjs'
import { needs, nodeJson } from '../fixtures/shell/lib.mjs'

const JSON_PATH = join(CONF, 'core', 'contract.json')
const contract = JSON.parse(readFileSync(JSON_PATH, 'utf8'))
const LIB = join(REPO, 'hub-plugin', 'lib', 'py')
const skipPython = needs('python3')

// What the JSON says, worked out here on its own rather than by the code
// under test.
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

// The box's environment, then the same with no XDG folder or override set
// (only HOME), then with every override pointed somewhere else.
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

test('the Python copy of contract.json is the same file, and contract.sh is what contract.ts makes of it', () => {
  assert.deepEqual(JSON.parse(readFileSync(join(LIB, 'agent_hub', 'contract.json'), 'utf8')), contract)
  const box = sandbox('shared-paths-sh')
  try {
    const r = spawnSync(process.execPath, [join(CONF, 'core', 'contract.ts'), 'sh'], { env: box.env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(join(BIN, 'lib', 'contract.sh'), 'utf8'), r.stdout, 'run `node ghostty/core/contract.ts sh > ghostty/bin/lib/contract.sh`')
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
  users: { run: paths.RUN, layoutRun: paths.LAYOUT_RUN, tabChanged: paths.TAB_CHANGED, claude: paths.CLAUDE_FILE,
    tabs: paths.TABS_SOCKET, layout: paths.LAYOUT_SOCKET, settings: settings.settingsFile(), logs: log.logDir(),
    todos: todo.STORE, images: images.imagesDir('todo'), recents: prefs.storePaths().recents },
}))`,
    )
    assert.deepEqual({ dirs: got.dirs, files: got.files, sockets: got.sockets }, want, name)
    assert.deepEqual(got.users, {
      run: want.dirs.run,
      layoutRun: want.dirs.layoutRun,
      tabChanged: want.files.tabChanged,
      claude: want.files.claude,
      tabs: want.sockets.tabs,
      layout: want.sockets.layout,
      settings: want.files.settings,
      logs: want.files.logs,
      todos: want.files.todos,
      images: join(want.files.images, 'todo'),
      recents: want.files.recents,
    }, name)
  })
})

test('Python: agent_hub.contract and the modules that use it resolve what the JSON says', { skip: skipPython }, () => {
  each((name, env, want) => {
    const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(LIB)})
from agent_hub import approvals, contract, files, log, notes, settings
c = contract.CONTRACT
print(json.dumps({
  "dirs": {n: str(contract.directory(n)) for n in c["dirs"]},
  "files": {n: str(contract.file(n)) for n in c["files"]},
  "sockets": {n: contract.socket(n) for n in c["sockets"]},
  "users": {"run": str(files.runtime_dir()), "logs": str(log.log_dir()), "settings": str(settings.default_path()),
            "approvals": str(approvals.root())},
}))`
    const r = spawnSync('python3', ['-I', '-c', script], { env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const got = JSON.parse(r.stdout)
    assert.deepEqual({ dirs: got.dirs, files: got.files, sockets: got.sockets }, want, name)
    assert.deepEqual(got.users, { run: want.dirs.run, logs: want.files.logs, settings: want.files.settings, approvals: want.files.approvals }, name)
  })
})

test('shell: contract.sh and the libraries that source it resolve what the JSON says', () => {
  const vars = { dirs: contract.dirs, files: contract.files }
  const shName = n => `AH_${n.replace(/[A-Z]/g, c => `_${c}`).toUpperCase()}`
  each((name, env, want) => {
    // ghostty-lib.sh as every bin/ script sources it, then what it set.
    const lines = [
      ...Object.keys(vars.dirs).map(n => `dirs.${n}=$${shName(n)}`),
      ...Object.keys(vars.files).map(n => `files.${n}=$${shName(n)}`),
      'sockets.tabs=$AH_TABS_SOCKET',
      'sockets.layout=$AH_LAYOUT_SOCKET',
      'users.cache=$AH_LAYOUT_CACHE',
    ]
    const script = `source "$GHOSTTY_CONF/bin/ghostty-lib.sh" || exit 9
printf '%s\\n' ${lines.map(l => `"${l}"`).join(' ')}
ah_log_dir; printf 'users.logs=%s\\n' "$REPLY"`
    const r = spawnSync('bash', ['-c', script], { env: { ...env, GHOSTTY_CONF: CONF }, encoding: 'utf8' })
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

// Two scripts can't source the libraries: the Claude Code hook runs at the
// end of every turn, and the plugin's hook runs from Claude Code's copy of
// the plugin. Their own settings line must still give the same file.
test('the settings path the per-turn hook and the plugin hook work out is the contract’s', () => {
  const lineOf = path => readFileSync(path, 'utf8').split('\n').find(l => l.startsWith('settings='))
  const scripts = [join(BIN, 'ghostty-claude-ping'), join(REPO, 'hub-plugin', 'hooks', 'fetch-before-worktree.sh')]
  each((name, env, want) => {
    for (const path of scripts) {
      const line = lineOf(path)
      assert.ok(line, `${path} sets settings=`)
      const r = spawnSync('bash', ['-c', `${line}\nprintf %s "$settings"`], { env, encoding: 'utf8' })
      assert.equal(r.stdout, want.files.settings, `${path} in ${name}`)
    }
  })
})

// ghostty-claude-start looks at $TMUX before it sources the libraries, so it
// spells the socket's name itself.
test('the session-start hook’s tab socket and the ticket guard’s runtime folder are the contract’s', { skip: skipPython }, () => {
  const start = readFileSync(join(BIN, 'ghostty-claude-start'), 'utf8')
  const tabs = contract.sockets.tabs
  assert.ok(start.includes(`\${${tabs.env}:-${tabs.default}}`), 'ghostty-claude-start checks the tab socket the contract names')
  const guard = join(REPO, 'hub-plugin', 'hooks', 'ticket-guard.py')
  each((name, env, want) => {
    const script = `import importlib.util, sys
spec = importlib.util.spec_from_file_location("guard", ${JSON.stringify(guard)})
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
print(guard.state_dir())`
    const r = spawnSync('python3', ['-I', '-c', script], { env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), join(want.dirs.run, 'ticket-guard'), name)
  })
})

test('tmux.conf touches the tab-changed file, and the sandbox protects the state folder the contract names', () => {
  // tmux hands run-shell's command to sh with the \\ gone.
  const conf = readFileSync(join(CONF, 'tmux.conf'), 'utf8')
  const touches = [...conf.matchAll(/touch \\"(.+?)\\"'/g)].map(m => m[1].replaceAll('\\', ''))
  assert.ok(touches.length > 0, 'tmux.conf touches a file')
  each((name, env, want) => {
    for (const path of touches) {
      const r = spawnSync('sh', ['-c', `printf %s "${path}"`], { env, encoding: 'utf8' })
      assert.equal(r.stdout, want.files.tabChanged, name)
    }
  })
  const box = sandbox('shared-paths-tmux')
  try {
    // The sandbox's paths are written as ~/…, as Claude Code reads them.
    const state = `${contract.dirs.state.fallback}/${contract.dirs.state.name}`
    const sandboxJson = JSON.parse(readFileSync(join(CONF, 'agents', 'sandbox.json'), 'utf8')).sandbox.filesystem
    assert.ok(sandboxJson.allowWrite.includes(state))
    assert.ok(sandboxJson.denyWrite.includes(`${state}/${contract.files.settings.path}`))
  } finally {
    box.cleanup()
  }
})
