import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { cgroups, freeMemory } from './groups.ts'

const quiet = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, enabled: () => false } as never
const SCOPE = 'dominus-agent-50-1.scope'
type Process = { pid: number; parent: number; exe: string; argv?: string[]; group?: string }

function box(t: TestContext, { isOk = true } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'groups-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const [root, proc] = [join(top, 'cgroup'), join(top, 'proc')]
  const slice = join(root, 'user.slice/user-7.slice/user@7.service/dominus.slice')
  const own = join(slice, SCOPE, 'agent')
  mkdirSync(own, { recursive: true })
  const put = (path: string, body: string) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, body)
  }
  put(join(slice, SCOPE, 'cgroup.procs'), '')
  put(join(slice, SCOPE, 'cgroup.subtree_control'), 'cpu memory')
  put(join(slice, 'cgroup.controllers'), 'cpuset cpu io memory pids')
  const calls: string[][] = []
  const run = async (cmd: string[]) => {
    calls.push(cmd)
    return { ok: isOk, out: '', err: isOk ? '' : 'no systemd', exit: isOk ? 0 : 1 }
  }
  const has = (...all: Process[]) => {
    for (const p of all) {
      const dir = join(proc, String(p.pid))
      put(join(dir, 'stat'), `${p.pid} (x) S ${p.parent} 1 1 0 -1 0 0 0 0 0 0 0 0 0 0 0 0 0 1000 0`)
      put(join(dir, 'cmdline'), `${(p.argv ?? [p.exe]).join('\0')}\0`)
      put(join(dir, 'cgroup'), `0::${p.group ?? '/app.slice/tmux.scope'}\n`)
      symlinkSync(p.exe, join(dir, 'exe'))
      symlinkSync('/srv', join(dir, 'cwd'))
    }
    put(join(own, 'cgroup.procs'), all.map(p => `${p.pid}\n`).join(''))
  }
  return { slice, proc, own, put, has, calls, groups: cgroups({ run, log: quiet, cores: 16, memory: 1000, uid: 7, root, proc, self: 999, now: () => 9 }) }
}

test('the caps are set for all agents together, and taken away again', async t => {
  const b = box(t)
  assert.equal(await b.groups.ready(true), true)
  assert.deepEqual(b.calls[1].slice(-4), ['CPUQuota=1360%', 'MemoryMax=800', 'MemoryHigh=760', 'CPUWeight=20'])
  await b.groups.ready(false)
  assert.deepEqual(b.calls[2].slice(-4), ['CPUQuota=', 'MemoryMax=infinity', 'MemoryHigh=infinity', 'CPUWeight='])
  assert.equal(await box(t, { isOk: false }).groups.ready(true), false)
  for (const has of ['memory pids', 'cpuset cpu']) {
    const old = box(t)
    old.put(join(old.slice, 'cgroup.controllers'), has)
    assert.equal(await old.groups.ready(true), false, has)
  }
})

test('an agent joins with every process it has, once', async t => {
  const b = box(t)
  b.has({ pid: 50, parent: 1, exe: '/bin/claude' }, { pid: 51, parent: 50, exe: '/bin/node' }, { pid: 52, parent: 51, exe: '/bin/node' }, { pid: 90, parent: 1, exe: '/bin/other' })
  assert.equal(await b.groups.adopt(50), true)
  const call = b.calls[0].join(' ')
  assert.match(call, /StartTransientUnit \S+ dominus-agent-50-9\.scope fail 4 PIDs au 3 50 51 52 Slice s dominus\.slice Delegate b true/)
  b.has({ pid: 60, parent: 1, exe: '/bin/claude', group: `/user.slice/dominus.slice/${SCOPE}/agent` })
  await b.groups.adopt(60)
  await b.groups.adopt(404)
  assert.equal(b.calls.length, 1)
})

test('a command is whatever the agent’s own program starts, with everything under it', t => {
  const b = box(t)
  b.has(
    { pid: 50, parent: 1, exe: '/bin/claude' },
    { pid: 51, parent: 50, exe: '/bin/claude' },
    { pid: 60, parent: 50, exe: '/bin/zsh', argv: ['zsh', '-c', 'make'] },
    { pid: 61, parent: 60, exe: '/bin/make' },
    { pid: 70, parent: 51, exe: '/bin/node' },
  )
  const found = b.groups.started(b.groups.agents()[0])
  assert.deepEqual(found.map(f => [f.pid, f.pids]), [[60, [60, 61]], [70, [70]]])
  assert.deepEqual(found[0].argv.slice(0, 3), ['zsh', '-c', 'make'])
  assert.equal(found[0].cwd, '/srv')
})

test('Dominus and the server its agents run in are never taken, moved or paused with a command', async t => {
  const b = box(t)
  const command = join(b.slice, SCOPE, 'cmd-5-60')
  b.has({ pid: 50, parent: 77, exe: '/bin/claude', group: `/user.slice/dominus.slice/${SCOPE}/agent` }, { pid: 60, parent: 50, exe: '/bin/zsh' }, { pid: 999, parent: 60, exe: '/bin/node', group: `/user.slice/dominus.slice/${SCOPE}/cmd-5-60` })
  await b.groups.adopt(50)
  assert.deepEqual(b.groups.started(b.groups.agents()[0]), [])
  b.put(join(command, 'cgroup.freeze'), '0')
  for (const pids of ['60\n999\n', '60\n77\n']) {
    b.put(join(command, 'cgroup.procs'), pids)
    assert.equal(b.groups.setPaused(command, true), false)
  }
  assert.equal(readFileSync(join(command, 'cgroup.freeze'), 'utf8'), '0')
  await b.groups.stepOut()
  await b.groups.stepOut()
  assert.equal(b.calls.length, 1)
  assert.match(b.calls[0].join(' '), /dominusd-999-9\.scope fail 4 PIDs au 1 999 Slice s app\.slice/)
})

test('a group that can’t be set up is not left behind', t => {
  const b = box(t)
  const agent = join(b.slice, SCOPE)
  assert.throws(() => b.groups.take(agent, { pid: 60, pids: [60], argv: [], cwd: '' }, 5), { message: 'a command’s group was not set up: ENOENT' }, 'the same words each time, so the log tells it once')
  assert.equal(existsSync(join(agent, 'cmd-5-60')), false)
})

test('a process that slipped away as its command was moved follows it', t => {
  const b = box(t)
  const command = `${SCOPE}/cmd-5-60`
  b.put(join(b.slice, command, 'cgroup.procs'), '')
  b.has({ pid: 50, parent: 1, exe: '/bin/claude' }, { pid: 62, parent: 60, exe: '/bin/cc' })
  b.put(join(b.proc, '60', 'cgroup'), `0::/user.slice/dominus.slice/${command}\n`)
  assert.deepEqual(b.groups.started(b.groups.agents()[0]), [])
  assert.equal(readFileSync(join(b.slice, command, 'cgroup.procs'), 'utf8'), '62')
})

test('what a command uses leaves out the files Linux only keeps in memory', t => {
  const b = box(t)
  const group = join(b.slice, SCOPE, 'cmd-5-60')
  b.put(join(group, 'cpu.stat'), 'usage_usec 2500000\nuser_usec 1\n')
  b.put(join(group, 'memory.stat'), 'anon 300\nfile 9000\nshmem 20\n')
  b.put(join(group, 'memory.events'), 'oom 2\noom_kill 1\n')
  b.put(join(group, 'cpu.weight'), '100')
  b.put(join(group, 'cgroup.events'), 'populated 1\nfrozen 0\n')
  b.put(join(group, 'cgroup.freeze'), '0\n')
  assert.deepEqual(b.groups.use(group), { seconds: 2.5, memory: 320, killed: 1, isEmpty: false, isPaused: false })
  assert.deepEqual(b.groups.commands(join(b.slice, SCOPE)), [{ path: group, startedAt: 5, pid: 60 }])
  assert.equal(b.groups.setPaused(group, true), true)
  b.groups.setWeight(group, 10)
  assert.deepEqual([readFileSync(join(group, 'cgroup.freeze'), 'utf8'), readFileSync(join(group, 'cpu.weight'), 'utf8')], ['1', '10'])
  assert.equal(b.groups.use(join(b.slice, 'gone')), null)
  assert.ok(existsSync(group))
})

test('the threads ready to run are counted, not the processes', t => {
  const b = box(t)
  const group = join(b.slice, SCOPE, 'cmd-5-60')
  b.put(join(group, 'cgroup.procs'), '60\n61\n404\n')
  for (const [pid, thread, state] of [[60, 60, 'S'], [60, 64, 'R'], [60, 65, 'R'], [61, 61, 'R'], [61, 66, 'D']]) b.put(join(b.proc, `${pid}`, 'task', `${thread}`, 'stat'), `${thread} (a) R) ${state} 1 1`)
  assert.equal(b.groups.wanting(group), 3)
})

test('free memory is what Linux says programs can still get', () => {
  assert.equal(freeMemory(() => 'MemTotal: 900 kB\nMemFree: 1 kB\nMemAvailable:   400 kB\n'), 400 * 1024)
})
