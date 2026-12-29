import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { box } from './box.mjs'
import { FUZZERS, fuzz } from './run.mjs'

const SEED = 20261227
const CASES = 3000
const RARE = 25_000

/** @type {{ target: string, file: string, from: string, to: string, says: RegExp }[]} */
const GAPS = [
  { target: 'guard', file: '/lib/ts/approval-guard.ts', from: 'if (touchesApi(command, cwd)) {', to: 'if (false) {', says: /it printed the API token/ },
  { target: 'guard', file: '/lib/ts/approval-guard.ts', from: 'if (writesSettings(command, cwd)) {', to: 'if (false) {', says: /it changed settings\.json/ },
  { target: 'guard', file: '/lib/ts/approval-guard.ts', from: 'if (!reason) return null', to: 'return null', says: /on a protected file/ },
  { target: 'hooks', file: '/lib/ts/ticket-guard.ts', from: 'if (!isWrite(name)) return null', to: 'return null', says: /let a ticket session/ },
  { target: 'hooks', file: '/shared/tool-guard.ts', from: 'if (reason) return coder.refusal(reason)', to: '', says: /let Antigravity/ },
  { target: 'hooks', file: '/agents/shared-settings.ts', from: 'return LOGS_TOOLS[role].some(', to: 'return true || LOGS_TOOLS[role].some(', says: /logs session use/ },
  { target: 'hooks', file: '/bin/lib/logs-gate.ts', from: 'return NOT_CHECKED', to: 'return null', says: /logs session use what it can’t read/ },
  { target: 'hooks', file: '/hooks/fetch-before-worktree.sh', from: '[[ $scope =~ $trusted || $value =~ $plain_ssh ]] && ssh=$value', to: 'ssh=$value', says: /own config ran a command/ },
  { target: 'mcp', file: '/mcp/tools.ts', from: 'if (!p) return', to: 'if (!p) continue; if (!p) return', says: /none of its arguments/ },
  { target: 'mcp', file: '/mcp/http.ts', from: 'if (caller === null) {', to: 'if (false) {', says: /to a caller it doesn't know/ },
  { target: 'commands', file: '/bin/lib/env-cli.ts', from: 'err.write(NONE)', to: '', says: /or said nothing/ },
  { target: 'forge', file: '/monitors/pipelines.ts', from: 'own(GL_TRIGGER, source)', to: 'GL_TRIGGER[source]', says: /trigger is a function/ },
  { target: 'forge', file: '/core/pr-label.ts', from: '=> !/[?#%', to: '=> true || !/[?#%', says: /leads elsewhere/ },
  { target: 'tickets', file: '/tickets/tracker.ts', from: '].map(oneLine)', to: ']', says: /fact line that is more than one line/ },
  { target: 'logs', file: '/logs/say.ts', from: "text.replace(FENCED, 'dominus_logs')", to: 'text', says: /close (its own|the) fence/ },
  { target: 'transcripts', file: '/agents/transcript.ts', from: 'monitors: Object.create(null)', to: 'monitors: {}', says: /for the whole process|reading 'trim'/ },
  { target: 'ipc', file: '/main/main.ts', from: "typeof url === 'string' && /^https?:/.test(url)", to: "typeof url === 'string'", says: /handed the desktop/ },
  { target: 'render', file: '/renderer/forgehtml.ts', from: "text.replace(OUR_MARKS, '')", to: 'text', says: /TypeError|RangeError/ },
  { target: 'update', file: '/install/get.sh', from: 'sha256sum -c --quiet - ||', to: 'cat >/dev/null ||', says: /not the release it asked for/ },
  { target: 'update', file: '/release/cli.ts', from: 'if (!isRelease(version)) {', to: 'if (!version) {', says: /outside the versions folder|installed a version called/ },
]

const gapped = ({ file, from, to }) => ({ FUZZ_GAP: JSON.stringify({ file, from, to }) })
const whyOf = f => f.why.split('\n')[0].replace(/dominus-fuzz-\w+/g, 'box')

test('every fuzzer here has a gap that proves it catches one', () => {
  assert.deepEqual([...new Set(GAPS.map(g => g.target)), 'api'].sort(), FUZZERS, 'Add a gap for the new fuzzer to GAPS. The API fuzzer’s are in tests/fuzz/api.test.mjs')
})

for (const gap of GAPS)
  test(`${gap.target} catches a gap in ${gap.file}, and its seed gives the same failure again`, { timeout: 120_000 }, async () => {
    const env = gapped(gap)
    const { found } = await fuzz({ target: gap.target, seed: SEED, cases: gap.file.endsWith('.sh') ? RARE : CASES, env })
    const first = found.find(f => gap.says.test(f.why))
    assert.ok(first, `${gap.target} missed it. It found: ${found.slice(0, 3).map(whyOf).join('; ') || 'nothing'}`)
    const again = await fuzz({ target: gap.target, seed: SEED, at: first.at, env })
    assert.deepEqual(again.found.map(whyOf), [whyOf(first)])
  })

const inRender = to => ({ FUZZ_GAP: JSON.stringify({ file: '/renderer/forgehtml.ts', from: "text.replace(OUR_MARKS, '')", to: `(() => { ${to} })()` }) })

test('a case that never ends, and one that ends the process, are failures that name their case, and the run counts as short', async () => {
  const hung = await fuzz({ target: 'render', seed: SEED, cases: 200, jobs: 2, hangMs: 3000, env: inRender('for (;;);') })
  assert.ok(hung.found.length >= 1 && hung.found.every(f => /no answer in 3 s/.test(f.why) && f.at >= 0))
  assert.ok(hung.n < 200)
  const died = await fuzz({ target: 'render', seed: SEED, cases: 200, jobs: 2, env: inRender('process.exit(7)') })
  assert.ok(died.found.length >= 1 && died.found.every(f => /process ended with 7/.test(f.why)))
})

test('a fuzzer reaches no address it didn’t open, and leaves no folder behind', async () => {
  let reached = 0
  const outside = createServer(socket => {
    reached++
    socket.end()
  })
  await /** @type {Promise<void>} */ (new Promise(done => outside.listen(0, '127.0.0.1', () => done())))
  const { port } = /** @type {import('node:net').AddressInfo} */ (outside.address())
  const b = box()
  try {
    const script = `require('node:net').connect(${port}, '127.0.0.1').on('error', e => console.log(e.code)).on('connect', () => { console.log('connected'); process.exit() })`
    const r = spawnSync(process.execPath, ['-e', script], { env: b.env, encoding: 'utf8' })
    assert.equal(r.stdout.trim(), 'ENETUNREACH')
    assert.equal(reached, 0)
    assert.equal(spawnSync('claude', [], { env: b.env }).status, 1)
  } finally {
    b.cleanup()
    outside.close()
  }
  assert.equal(existsSync(b.root), false)
  const mine = () => readdirSync(tmpdir()).filter(n => n.startsWith('dominus-fuzz-')).length
  const was = mine()
  await fuzz({ target: 'render', seed: SEED, cases: 50 })
  assert.ok(mine() <= was, `a run left a folder in ${join(tmpdir(), 'dominus-fuzz-*')}`)
})
