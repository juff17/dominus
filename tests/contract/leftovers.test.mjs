import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { REPO } from '../harness.mjs'
import { sweep } from '../leftovers.mjs'

const RUN = `
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sandbox } from ${JSON.stringify(join(REPO, 'tests/harness.mjs'))}
const box = sandbox('made-up')
const child = spawn('sh', ['-c', 'sleep 600 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
const grandchild = Number(await new Promise(r => child.stdout.once('data', r)))
spawnSync('tmux', ['-L', 'dominus-carry-on', '-f', '/dev/null', 'new-session', '-d', 'sleep 600'], { env: box.env })
const pane = Number(spawnSync('tmux', ['-L', 'dominus-carry-on', 'display-message', '-p', '#{pane_pid}'], { env: box.env, encoding: 'utf8' }).stdout)
const pidFile = join(box.runtime, 'agent-hub', 'dominusd.pid')
mkdirSync(dirname(pidFile), { recursive: true })
spawnSync('sh', ['-c', 'sleep 600 >>"$1" 2>/dev/null </dev/null & echo $! >"$2"', 'sh', join(box.state, 'data.db'), pidFile])
console.log(JSON.stringify({ root: box.root, pids: [child.pid, grandchild, pane, Number(readFileSync(pidFile, 'utf8'))] }))
setInterval(() => {}, 1000)
`

const skip = existsSync('/proc/self/stat') ? false : 'needs /proc'
const statOf = pid => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  } catch {
    return ['Z']
  }
}
const isUp = pid => statOf(pid)[0] !== 'Z'
const ownerLine = (pid, start = statOf(pid)[19]) => `${pid} ${start} ${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()} ${readlinkSync('/proc/self/ns/pid')}\n`

let base
const started = []

async function until(what, isSo) {
  for (let i = 0; i < 400; i++) {
    if (isSo()) return
    // ast-grep-ignore: await-in-loop
    await sleep(50)
  }
  assert.fail(`timed out waiting for ${what}`)
}

function start(cmd, args, env = {}) {
  const child = spawn(cmd, args, { env: { ...process.env, TMPDIR: base, ...env }, stdio: ['ignore', 'pipe', 'inherit'] })
  started.push(child.pid)
  return child
}

async function madeUpRun() {
  const child = start(process.execPath, ['--input-type=module', '-e', RUN])
  const [line] = await once(createInterface({ input: child.stdout }), 'line')
  const run = { child, ...JSON.parse(line) }
  started.push(...run.pids)
  assert.ok(run.pids.every(isUp), 'the made-up run started its programs')
  return run
}

const childrenOf = pid => readdirSync('/proc').filter(p => /^\d+$/.test(p) && isUp(p) && statOf(p)[1] === String(pid)).map(Number)
const keeperOf = pid => childrenOf(pid).find(p => readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('leftovers.mjs'))

before(() => {
  base = mkdtempSync(join(tmpdir(), 'left-'))
})
after(() => {
  for (const pid of started) if (isUp(pid)) process.kill(pid, 'SIGKILL')
  rmSync(base, { recursive: true, force: true, maxRetries: 3 })
})

test('a killed run takes its programs, its tmux servers and its folder with it, and no other run’s', { skip }, async () => {
  const [dead, living] = [await madeUpRun(), await madeUpRun()]
  dead.child.kill('SIGKILL')
  await until('the killed run to be cleared', () => !dead.pids.some(isUp) && !existsSync(dead.root))
  assert.ok(living.pids.every(isUp), 'the living run lost a program')
  assert.ok(existsSync(join(living.root, 'home')))
})

test('the next run clears a dead run whose keeper was killed too, and leaves all it can’t prove dead', { skip }, async () => {
  const [dead, living] = [await madeUpRun(), await madeUpRun()]
  process.kill(keeperOf(dead.child.pid) ?? assert.fail('no keeper'), 'SIGKILL')
  dead.child.kill('SIGKILL')
  await until('the run to die', () => !isUp(dead.child.pid))
  const bystander = start('sleep', ['600'])
  const gone = start('true', [])
  await once(gone, 'exit')
  const folder = (name, files) => {
    mkdirSync(join(base, name))
    for (const [file, text] of Object.entries(files)) writeFileSync(join(base, name, file), text)
    return join(base, name)
  }
  const noted = { 'test-started': `${bystander.pid} 1\n` }
  const [boot, space] = ownerLine(bystander.pid).trim().split(' ').slice(2)
  const kept = [
    folder('ah-no-owner', { ...noted }),
    folder('ah-half', { ...noted, 'test-owner': `${gone.pid} 1` }),
    folder('ah-other-start', { ...noted, 'test-owner': `${gone.pid} 1 another-boot ${space}\n` }),
    folder('ah-other-space', { ...noted, 'test-owner': `${gone.pid} 1 ${boot} pid:[1]\n` }),
    folder('ah-living', { ...noted, 'test-owner': ownerLine(bystander.pid) }),
    folder('someone-elses', { ...noted, 'test-owner': ownerLine(gone.pid, '1') }),
  ]
  const reused = folder('dt.reused', { ...noted, 'test-owner': ownerLine(bystander.pid, '1') })
  mkdirSync(join(reused, 'runtime', 'agent-hub'), { recursive: true })
  writeFileSync(join(reused, 'runtime', 'agent-hub', 'dominusd.pid'), String(bystander.pid))
  symlinkSync(join(living.root, 'tmux'), join(reused, 'tmux'))
  assert.ok(existsSync(dead.root) && dead.pids.every(isUp), 'nothing cleared the run before')

  sweep(base)
  await until('the dead run’s programs to end', () => !dead.pids.some(isUp))
  assert.deepEqual([dead.root, reused].filter(existsSync), [], 'folders of dead runs, one with a pid in use again')
  assert.deepEqual(kept.filter(dir => !existsSync(dir)), [])
  assert.ok(isUp(bystander.pid), 'a program that only has the pid of a noted one was killed')
  assert.ok(living.pids.every(isUp) && existsSync(join(living.root, 'home')), 'the living run was touched')
})

function testSh(name, text) {
  const root = join(base, name)
  for (const path of ['test.sh', 'scripts', 'backend/bin/lib', 'tests/run-folder.sh', 'tests/leftovers.mjs']) cpSync(join(REPO, path), join(root, path), { recursive: true, filter: p => !p.endsWith('.test.ts') })
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  writeFileSync(join(root, 'backend/a.test.ts'), text)
  const temp = join(root, 'temp')
  mkdirSync(temp)
  return { temp, pids: join(root, 'pids'), child: start(join(root, 'test.sh'), ['unit'], { TMPDIR: temp }) }
}
const MESS = `
import { spawn } from 'node:child_process'
import { appendFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
mkdtempSync(join(tmpdir(), 'drafts-'))
`

test('test.sh leaves no folder behind, and a SIGKILL of it ends its tests and clears their folders', { skip }, async () => {
  const mess = `${MESS}test('it works', () => {})\n`
  const done = testSh('done', mess)
  done.child.stdout.resume()
  assert.deepEqual(await once(done.child, 'exit'), [0, null])
  assert.deepEqual(readdirSync(done.temp), [])

  const file = join(base, 'killed', 'pids')
  const killed = testSh('killed', `${MESS}const child = spawn('sleep', ['600'])\nappendFileSync(${JSON.stringify(file)}, process.pid + ' ' + process.ppid + ' ' + child.pid)\ntest('it hangs', () => new Promise(r => setTimeout(r, 600_000)))\n`)
  killed.child.stdout.resume()
  await until('the test to hang', () => existsSync(file) && readFileSync(file, 'utf8').split(' ').length === 3)
  const pids = readFileSync(file, 'utf8').split(' ').map(Number)
  started.push(...pids)
  assert.ok(pids.every(isUp) && readdirSync(killed.temp).length === 1)
  killed.child.kill('SIGKILL')
  await until('its tests to end and its folder to go', () => !pids.some(isUp) && !readdirSync(killed.temp).length)
})
