import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { StartedBy, ensureApi, failedFile, retryAfter } from './start.ts'

const { listening, socketsBlocked }: { listening(server: Server, path: string): Promise<void>; socketsBlocked(): Promise<string | false> } = await import(new URL('../../tests/harness.mjs', import.meta.url).href)
const sockets = { skip: await socketsBlocked() }

const TMP = mkdtempSync(join(tmpdir(), 'start-'))
after(() => rmSync(TMP, { recursive: true, force: true }))

const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ok()) return true
    // ast-grep-ignore: await-in-loop
    await new Promise(r => setTimeout(r, 20))
  }
  return ok()
}

test('a dominusd that is missing is not started, and says so at once', async () => {
  const started = Date.now()
  assert.equal(await ensureApi(StartedBy.App, { socketPath: join(TMP, 'nobody.sock'), dominusd: join(TMP, 'no-such-dominusd') }), false)
  assert.ok(Date.now() - started < 4000)
})

test('a failed start waits longer each time in a row, from a record every process shares, cleared once it answers', sockets, async () => {
  assert.deepEqual([1, 2, 3, 4, 9].map(retryAfter), [10_000, 20_000, 40_000, 60_000, 60_000])
  const sock = join(TMP, 'backoff.sock')
  const record = () => JSON.parse(readFileSync(failedFile(sock), 'utf8'))
  assert.equal(await ensureApi(StartedBy.App, { socketPath: sock, waitMs: 200, dominusd: join(TMP, 'no-such-dominusd') }), false)
  assert.equal(record().n, 1)
  writeFileSync(failedFile(sock), JSON.stringify({ n: 2, at: Date.now() - 15_000 }))
  const started = Date.now()
  assert.equal(await ensureApi(StartedBy.App, { socketPath: sock, waitMs: 5000, dominusd: '/bin/true' }), false)
  assert.ok(Date.now() - started < 4000, 'no wait for a start that was never made')
  assert.equal(record().n, 2)
  writeFileSync(failedFile(sock), JSON.stringify({ n: 2, at: Date.now() - 25_000 }))
  assert.equal(await ensureApi(StartedBy.App, { socketPath: sock, waitMs: 200, dominusd: '/bin/true' }), false)
  assert.equal(record().n, 3)
  writeFileSync(failedFile(sock), JSON.stringify({ n: 3, at: Date.now() + 600_000 }))
  const blocked = Date.now()
  assert.equal(await ensureApi(StartedBy.App, { socketPath: sock, waitMs: 200, dominusd: '/bin/true' }), false)
  assert.ok(Date.now() - blocked >= 150, 'it tried')
  assert.equal(record().n, 4)
  const server = createServer((_req, res) => res.end('{}'))
  await listening(server, sock)
  try {
    assert.equal(await ensureApi(StartedBy.App, { socketPath: sock }), true)
    assert.equal(existsSync(failedFile(sock)), false)
  } finally {
    await new Promise<void>(r => server.close(() => r()))
  }
})

const START = join(fileURLToPath(new URL('.', import.meta.url)), 'start.ts')

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'api-start-'))
  const bin = join(root, 'bin')
  for (const d of ['bin', 'runtime', 'claude', 'state']) mkdirSync(join(root, d))
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\necho "$@" >> ${join(root, 'tmux.calls')}\n`, { mode: 0o755 })
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 })
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
    XDG_RUNTIME_DIR: join(root, 'runtime'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    AGENT_HUB_SETTINGS: join(root, 'state', 'settings.json'),
    AGENT_HUB_LOG_DIR: join(root, 'logs'),
    DOMINUS_MCP_PORT: '0',
    AGENT_HUB_CLAUDE: join(bin, 'claude'),
    AGENT_HUB_TABS_SOCKET: `api-test-tabs-${process.pid}`,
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

test('a slow start is waited for while it still runs, and one that ended is not', sockets, async () => {
  const [sock, slow] = [join(TMP, 'slow.sock'), join(TMP, 'slow-dominusd')]
  const serve = `setTimeout(() => require('node:http').createServer((_, res) => res.end('{}', () => process.exit())).listen(${JSON.stringify(sock)}), 1200)`
  writeFileSync(slow, `#!/bin/sh\nexec '${process.execPath}' -e ${JSON.stringify(serve)}\n`, { mode: 0o755 })
  assert.equal(await ensureApi(StartedBy.Command, { socketPath: sock, waitMs: 200, slowestMs: 20_000, dominusd: slow }), true)
  const started = Date.now()
  assert.equal(await ensureApi(StartedBy.Command, { socketPath: join(TMP, 'ended.sock'), waitMs: 200, slowestMs: 20_000, dominusd: '/bin/false' }), false)
  assert.ok(Date.now() - started < 10_000)
})

test('a client of a version no longer in use starts the dominusd of the one that is', { timeout: 30_000 }, () => {
  const b = sandbox()
  const [home, ran] = [join(b.root, 'install'), join(b.root, 'ran')]
  try {
    mkdirSync(join(home, 'current', 'backend', 'bin'), { recursive: true })
    writeFileSync(join(home, 'current', 'backend', 'bin', 'dominusd'), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 })
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', "const { mcpApi } = await import(process.argv[1]); await mcpApi(1).call('GET', '/v1/health').catch(err => process.stdout.write(err.message))", new URL('../mcp/client.ts', import.meta.url).href], { env: { ...b.env, DOMINUS_HOME: home }, encoding: 'utf8' })
    assert.match(r.stdout, /could not be started/, r.stderr)
    assert.ok(existsSync(ran))
  } finally {
    rmSync(b.root, { recursive: true, force: true })
  }
})

test('a client with no dominusd running starts the real one, which runs in its environment', { ...sockets, timeout: 30_000 }, async () => {
  const b = sandbox()
  let pid = 0
  try {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', 'const c = await import(process.argv[1]); process.exit((await c.ensureApi("command", { waitMs: 15000 })) ? 0 : 3)', START], {
      env: b.env,
      encoding: 'utf8',
      timeout: 20_000,
    })
    assert.equal(r.status, 0, `ensureApi: ${r.status} ${r.stderr}`)
    pid = Number(readFileSync(join(b.run, 'dominusd.pid'), 'utf8'))
    assert.ok(pid > 0, 'dominusd took the pid file')
    assert.ok(environ(pid).includes(`XDG_RUNTIME_DIR=${b.env.XDG_RUNTIME_DIR}`))
    assert.ok(environ(pid).includes(`CLAUDE_CONFIG_DIR=${b.env.CLAUDE_CONFIG_DIR}`))
    assert.ok(await until(() => existsSync(join(b.root, 'tmux.calls')), 5000))
    for (const c of readFileSync(join(b.root, 'tmux.calls'), 'utf8').split('\n').filter(Boolean)) assert.match(c, /^-L api-test-(tabs|layout)-\d+ /)
  } finally {
    if (pid && environ(pid).includes(`XDG_RUNTIME_DIR=${b.env.XDG_RUNTIME_DIR}`)) {
      process.kill(pid, 'SIGTERM')
      await until(() => environ(pid).length === 0, 5000)
    }
    rmSync(b.root, { recursive: true, force: true })
  }
})
