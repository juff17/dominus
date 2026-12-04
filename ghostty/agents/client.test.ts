// Safety: the runtime folder is a temp one, and dominusd is never started:
// follow and ensureDaemon get a spawn that only records, except in the one
// test that starts a real dominusd, in a child process whose environment is a
// sandbox (its own runtime and Claude folders, private tmux socket names and
// a tmux stub first on PATH). That test checks the dominusd it stops is the
// sandbox's, from /proc/<pid>/environ.
//   node --test ghostty/agents/client.test.ts
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

// client.ts reads its runtime folder once, as it loads.
const TMP = mkdtempSync(join(tmpdir(), 'hub-client-'))
process.env.XDG_RUNTIME_DIR = TMP
after(() => rmSync(TMP, { recursive: true, force: true }))
const { RUN } = await import('../core/paths.ts')
const { alivePid } = await import('../core/procfs.ts')
const { ensureDaemon, follow, markReviewed, markStopped, readState } = await import('./client.ts')
type SpawnDetached = import('./client.ts').SpawnDetached

// A spawn that starts nothing: it records what it was asked, and its child
// raises `error` when `fails` says so.
function fakeSpawn(fails?: Error) {
  const calls: { cmd: string; args: string[]; detached: boolean }[] = []
  const spawn: SpawnDetached = (cmd, args, opts) => {
    calls.push({ cmd, args, detached: opts.detached })
    return {
      pid: 4242,
      on: (_event, fn) => {
        if (fails) queueMicrotask(() => fn(fails))
      },
      unref: () => {},
    }
  }
  return { spawn, calls }
}

const writeState = (s: unknown) => writeFileSync(join(RUN, 'state.json'), JSON.stringify(s))
const until = async (ok: () => boolean, ms = 2000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ok()) return true
    await new Promise(r => setTimeout(r, 20))
  }
  return ok()
}

test('the runtime folder is agent-hub under XDG_RUNTIME_DIR', () => {
  assert.equal(RUN, join(TMP, 'agent-hub'))
})

test('readState is null until agentd has written a state it can read', () => {
  rmSync(RUN, { recursive: true, force: true })
  assert.equal(readState(), null)
  mkdirSync(RUN, { recursive: true })
  writeFileSync(join(RUN, 'state.json'), '{"at": 1, "agents": [')
  assert.equal(readState(), null)
  writeState({ at: 2, agents: [] })
  assert.deepEqual(readState(), { at: 2, agents: [] })
})

test('markReviewed and markStopped leave a file agentd reads, making their folders', () => {
  rmSync(RUN, { recursive: true, force: true })
  markReviewed('s1')
  markStopped('s1', 'b5sky', 'python3 watch_pr.py 7')
  assert.ok(existsSync(join(RUN, 'reviewed', 's1')))
  assert.ok(existsSync(join(RUN, 'stopped', 's1.b5sky')))
  // The watcher the session re-arms reads the command it was stopped with.
  assert.equal(readFileSync(join(RUN, 'stop-requests', 's1.b5sky'), 'utf8'), 'python3 watch_pr.py 7')
  // Again is fine.
  markReviewed('s1')
})

test('alivePid: this process yes, none or a gone pid no, another user\'s yes', () => {
  assert.equal(alivePid(process.pid), true)
  assert.equal(alivePid(0), false)
  assert.equal(alivePid(undefined), false)
  assert.equal(alivePid(2 ** 30), false)
  // init answers EPERM to a signal from us: it runs, it just isn't ours.
  assert.equal(alivePid(1), true)
})

test('follow registers, hands over each new state once, and skips one it has seen', async () => {
  rmSync(RUN, { recursive: true, force: true })
  mkdirSync(RUN, { recursive: true })
  // A dominusd that's alive, so follow doesn't start a real one.
  writeFileSync(join(RUN, 'dominusd.pid'), String(process.pid))
  writeState({ at: 1, agents: [] })
  const seen: number[] = []
  const { spawn, calls } = fakeSpawn()
  const stop = follow(s => seen.push(s.at), spawn)
  try {
    assert.deepEqual(calls, [], 'a live dominusd is left to run')
    assert.ok(existsSync(join(RUN, 'clients', String(process.pid))))
    assert.deepEqual(seen, [1])
    writeState({ at: 1, agents: ['same at'] })
    writeState({ at: 2, agents: [] })
    assert.ok(await until(() => seen.includes(2)), `saw ${seen}`)
    assert.deepEqual(seen, [1, 2])
  } finally {
    stop()
  }
})

test('ensureDaemon starts dominusd, detached, when dominusd.pid is missing or names a dead process', () => {
  rmSync(RUN, { recursive: true, force: true })
  const missing = fakeSpawn()
  ensureDaemon(missing.spawn)
  mkdirSync(RUN, { recursive: true })
  writeFileSync(join(RUN, 'dominusd.pid'), String(2 ** 30))
  const dead = fakeSpawn()
  ensureDaemon(dead.spawn)
  for (const { calls } of [missing, dead]) {
    assert.equal(calls.length, 1)
    assert.equal(calls[0].cmd, process.execPath)
    assert.match(calls[0].args[0], /daemon\/dominusd\.ts$/)
    assert.equal(calls[0].detached, true)
  }
})

test('a dominusd that cannot be started is logged, not thrown', async () => {
  rmSync(RUN, { recursive: true, force: true })
  ensureDaemon(fakeSpawn(Object.assign(new Error('spawn EAGAIN'), { code: 'EAGAIN' })).spawn)
  await new Promise(resolve => setImmediate(resolve))
  const logged = readFileSync(join(process.env.AGENT_HUB_LOG_DIR!, 'client.log'), 'utf8')
  assert.match(logged, /WARN client: dominusd not started \{.*"err":"spawn EAGAIN"/)
})

// The real thing, once: a client in a sandboxed child process starts the
// real dominusd, which inherits the sandbox and writes its first state there.
const CLIENT = join(fileURLToPath(new URL('.', import.meta.url)), 'client.ts')

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'client-start-'))
  const bin = join(root, 'bin')
  for (const d of ['bin', 'runtime', 'claude', 'state']) mkdirSync(join(root, d))
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\necho "$@" >> ${join(root, 'tmux.calls')}\n`, { mode: 0o755 })
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
    XDG_RUNTIME_DIR: join(root, 'runtime'),
    XDG_STATE_HOME: join(root, 'state'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    AGENT_HUB_SETTINGS: join(root, 'state', 'settings.json'),
    AGENT_HUB_LOG_DIR: join(root, 'logs'),
    AGENT_HUB_TABS_SOCKET: `client-test-tabs-${process.pid}`,
    GHOSTTY_LAYOUT_SOCKET: `client-test-layout-${process.pid}`,
  }
  return { root, env, run: join(root, 'runtime', 'agent-hub') }
}

const environ = (pid: number): string[] => {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
  } catch {
    return []
  }
}

test('a client with no dominusd running starts the real one, which runs in its environment and removes nothing of the client', async () => {
  const b = sandbox()
  let pid = 0
  try {
    // A client that follows for a moment and exits.
    const r = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', 'const c = await import(process.argv[1]); c.follow(() => {}); setTimeout(() => process.exit(0), 100)', CLIENT],
      { env: b.env, encoding: 'utf8', timeout: 5000 },
    )
    assert.equal(r.status, 0, r.stderr)
    assert.ok(await until(() => existsSync(join(b.run, 'dominusd.pid')) && Number(readFileSync(join(b.run, 'dominusd.pid'), 'utf8')) > 0, 5000), 'dominusd took the pid file')
    pid = Number(readFileSync(join(b.run, 'dominusd.pid'), 'utf8'))
    assert.ok(environ(pid).includes(`XDG_RUNTIME_DIR=${b.env.XDG_RUNTIME_DIR}`))
    assert.ok(environ(pid).includes(`CLAUDE_CONFIG_DIR=${b.env.CLAUDE_CONFIG_DIR}`))
    assert.deepEqual(readdirSync(join(b.run, 'clients')), [], 'the client removed its own file as it exited')
    assert.ok(await until(() => existsSync(join(b.run, 'state.json')), 5000))
    assert.deepEqual(JSON.parse(readFileSync(join(b.run, 'state.json'), 'utf8')).agents, [])
    assert.ok(await until(() => existsSync(join(b.root, 'tmux.calls')), 5000))
    for (const c of readFileSync(join(b.root, 'tmux.calls'), 'utf8').split('\n').filter(Boolean)) assert.match(c, /^-L client-test-(tabs|layout)-\d+ /)
  } finally {
    if (pid && environ(pid).includes(`XDG_RUNTIME_DIR=${b.env.XDG_RUNTIME_DIR}`)) {
      process.kill(pid, 'SIGTERM')
      await until(() => environ(pid).length === 0, 3000)
    }
    rmSync(b.root, { recursive: true, force: true })
  }
})
