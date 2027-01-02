import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { asAgentOf, asker, until } from '../e2e/ask.mjs'
import { changeJobs } from '../e2e/jobs.mjs'
import { world } from '../e2e/world.mjs'
import { GITLAB_HOST } from '../fixtures/names.ts'
import { LATE } from './late.mjs'
import { UNREAD } from './unread.mjs'
import { UNANSWERED } from './unanswered.mjs'

/**
 * @typedef {{ file: string, from: string, to: string, says: RegExp }} Gap
 * @typedef {{ name: string, says: string, isSlow?: boolean, gaps: Gap[], run: (h: Harness) => Promise<void> }} Case
 * @typedef {Awaited<ReturnType<typeof harness>>} Harness
 */

const PUSH = '1001-push-gizmo'
const FAULTS = ['--import', join(import.meta.dirname, 'fault.mjs')]
const DISK_FULL = /ENOSPC/
const ALIVE_MS = 8000

/** @param {Gap} [gap] */
async function harness(gap) {
  const w = await world()
  const plan = join(w.root, 'chaos.json')
  /** @type {Record<string, string | undefined>} */
  const env = w.env
  Object.assign(env, { CHAOS_PLAN: plan }, gap && { FUZZ_GAP: JSON.stringify({ file: gap.file, from: gap.from, to: gap.to }) })
  const pushes = join(w.root, 'pushes')
  writeFileSync(join(w.origin, 'hooks', 'post-receive'), `#!/bin/sh\necho pushed >>"${pushes}"\n`, { mode: 0o755 })
  const started = new Set()
  const start = async () => {
    const d = await w.dominusd({ nodeArgs: FAULTS })
    started.add(d.child)
    return Object.assign(asker(d), { child: d.child, raw: d.call })
  }
  return {
    w,
    env,
    plan,
    start,
    close: () => {
      for (const child of started) child.kill('SIGKILL')
      return w.close()
    },
    /** @param {import('./fault.mjs').Plan} next */
    faults(next) {
      writeFileSync(`${plan}.new`, JSON.stringify(next))
      renameSync(`${plan}.new`, plan)
    },
    state: join(w.env.XDG_STATE_HOME, 'agent-hub'),
    pushed: () => spawnSync('git', ['-C', w.origin, 'rev-parse', 'refs/heads/jd/sync-retry'], { encoding: 'utf8' }).stdout.trim() === w.shas.head,
    pushes: () => (existsSync(pushes) ? readFileSync(pushes, 'utf8').trim().split('\n').length : 0),
    log: name => {
      const path = join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs', `${name}.log`)
      return textOf(path)
    },
  }
}

const textOf = path => (existsSync(path) ? readFileSync(path, 'utf8') : '')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const dead = child => until('dominusd to die', () => child.exitCode !== null || child.signalCode !== null)

/** @param {string} otherwise @param {() => boolean} isSo @param {number} ms */
async function stays(otherwise, isSo, ms) {
  const end = performance.now() + ms
  await until('the wait to end', () => {
    assert.ok(isSo(), otherwise)
    return performance.now() > end
  })
}

/** @param {Awaited<ReturnType<Harness['start']>>} api @param {string} what */
async function answersFast(api, what) {
  const started = performance.now()
  for (const path of ['/v1/health', '/v1/snapshot', '/v1/todos', '/v1/settings']) assert.equal((await api.get(path)).status, 200, path)
  const ms = performance.now() - started
  assert.ok(ms < ALIVE_MS, `the rest of Dominus took ${Math.round(ms)} ms to answer while ${what}`)
}

const SETTLES_CUT = { file: '/daemon/connect.ts', from: 'approvals.engine.settleCutOff()', to: '', says: /looks like it was never approved/ }

/** @type {[string, string, import('./fault.mjs').Kill, 'waiting' | 'unclear' | 'finished'][]} */
const STEPS = [
  ['before-claim', 'before the approval is marked as running', { on: 'save', match: `${PUSH}\\.json$`, when: 'before' }, 'waiting'],
  ['after-claim', 'after the approval is marked as running', { on: 'save', match: `${PUSH}\\.json$`, when: 'after' }, 'unclear'],
  ['before-send', 'just before the push', { on: 'run', match: '^git .* push ', when: 'before' }, 'unclear'],
  ['while-sending', 'while the push runs', { on: 'run', match: '^git .* push ', when: 'after' }, 'unclear'],
  ['after-send', 'after the push, before its outcome is saved', { on: 'save', match: `${PUSH}\\.json$`, nth: 2, when: 'before' }, 'unclear'],
  ['after-outcome', 'after the outcome is saved', { on: 'save', match: `${PUSH}\\.json$`, nth: 2, when: 'after' }, 'finished'],
]

/** @type {Case[]} */
const KILLED = STEPS.map(([step, when, kill, expected]) => ({
  name: `approval-killed-${step}`,
  says: `dominusd killed ${when}: the push is ${expected}, and never sent twice`,
  gaps:
    expected === 'unclear'
      ? [SETTLES_CUT]
      : expected === 'finished'
        ? [{ file: '/services/approvals/engine.ts', from: 'saveSettled(p)\n    } catch (err) {\n      if (!was)', to: '} catch (err) {\n      if (!was)', says: /timed out waiting for dominusd to die/ }]
        : [{ file: '/services/approvals/engine.ts', from: 'w.store.save(p)\n    return { p, kind, handed, wasCutOff }', to: 'return { p, kind, handed, wasCutOff }', says: /was pushed before it was marked as running/ }],
  run: async h => {
    const first = await h.start()
    h.faults({ kill })
    first.post(`/v1/proposals/${PUSH}/approve`).catch(() => {})
    await dead(first.child)
    h.faults({})
    if (step === 'after-send' || step === 'after-outcome') assert.ok(h.pushed(), 'the push had not gone out yet')
    if (step === 'before-claim') assert.ok(!h.pushed(), 'it was pushed before it was marked as running')

    const api = await h.start()
    const p = (await api.get(`/v1/proposals/${PUSH}`)).body
    if (expected === 'finished') {
      assert.equal(p.status, 'done')
      assert.equal(h.pushes(), 1)
      return
    }
    if (expected === 'waiting') {
      assert.deepEqual([p.status, p.isRunning], ['pending', false])
      assert.equal((await api.post(`/v1/proposals/${PUSH}/approve?wait=true`)).body.isOk, true)
      assert.equal(h.pushes(), 1)
      return
    }
    assert.notEqual(p.status, 'pending', 'an approval cut off part way looks like it was never approved')
    assert.deepEqual([p.status, p.isRunning, p.result.isOk], ['failed', false, false])
    assert.match(p.result.message, /cut off part way; check the PR/)
    assert.ok((await api.snapshot()).proposals.some(x => x.id === PUSH), 'it is no longer in Approvals')
    if (step === 'while-sending') await until('the push left running to land', () => h.pushes() > 0)
    assert.equal(h.pushes(), step === 'after-send' || step === 'while-sending' ? 1 : 0)
  },
}))

const WRITES_ASIDE = { file: '/core/json.ts', from: 'const tmp = `${file}.${randomBytes(8).toString(\'hex\')}.tmp`\n  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL', to: 'const tmp = file\n  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC', says: /what was saved is gone/ }

/** @type {Case[]} */
const ASKED_AGAIN = [
  {
    name: 'agent-asks-again-after-crash',
    says: 'an agent whose own approval was cut off after it went out asks again, and nothing goes out twice',
    gaps: [{ file: '/services/approvals/settled.ts', from: ', ...RUNS])', to: '])', says: /its agent may still approve it/ }],
    run: async h => {
      const first = await h.start()
      const rules = (await first.get('/v1/automations')).body.rules.filter(x => x.app === 'gitlab' && x.event === 'flaky')
      await first.put('/v1/automations/gitlab/flaky', { rules: rules.map(x => ({ ...x, gate: 'agent' })) })
      const mine = asAgentOf(h.w)
      const job = { id: '9000', name: 'scan', stage: 'test' }
      const made = await first.call('POST', '/v1/proposals', { kind: 'retry', pipelineUrl: `https://${GITLAB_HOST}/platform/api/-/pipelines/4512`, job, reason: 'The runner died' }, mine)
      const { id } = made.body
      const sent = () => h.w.calls('forge-calls').filter(c => c.includes('-X')).length
      h.faults({ kill: { on: 'save', match: `${id}\\.json$`, nth: 2, when: 'before' } })
      first.call('POST', `/v1/proposals/${id}/self-approve`, {}, mine).catch(() => {})
      await dead(first.child)
      h.faults({})
      assert.equal(sent(), 1)

      const api = await h.start()
      const again = await api.call('POST', `/v1/proposals/${id}/self-approve?wait=true`, {}, asAgentOf(h.w))
      assert.equal(sent(), 1, 'it went out twice')
      assert.equal(again.status, 403, 'its agent may still approve it')
      assert.match((await api.get(`/v1/proposals/${id}`)).body.result.message, /cut off part way/)
    },
  },
]

/** @type {Case[]} */
const DISK = [
  {
    name: 'disk-full-settings-and-todos',
    says: 'a full disk refuses a change to Settings and Todos, says so, and leaves what was saved',
    gaps: [WRITES_ASIDE],
    run: async h => {
      const api = await h.start()
      assert.equal((await api.patch('/v1/settings', { 'approvals.flags': true })).status, 200)
      const file = h.w.env.AGENT_HUB_SETTINGS
      const todos = async () => (await api.get('/v1/todos')).body.todos
      const had = [textOf(file), await todos()]
      h.faults({ full: [h.w.env.XDG_STATE_HOME] })
      for (const r of [await api.raw('PATCH', '/v1/settings', { 'approvals.flags': false }), await api.raw('POST', '/v1/todos', { title: 'Lost', folder: join(h.w.root, 'projects', 'web') })]) {
        assert.ok(r.status >= 400, `a change that was not saved answered ${r.status}`)
        assert.match(JSON.stringify(r.body), DISK_FULL)
      }
      assert.deepEqual([textOf(file), await todos()], had, 'what was saved is gone')
      assert.deepEqual(readdirSync(dirname(file)).filter(f => f.endsWith('.tmp')), [], 'a half-written file was left behind')
      await answersFast(api, 'the disk is full')
      h.faults({})
      assert.equal((await api.patch('/v1/settings', { 'approvals.flags': false })).status, 200)
      assert.equal(readJson(file)['approvals.flags'] ?? false, false)
    },
  },
  {
    name: 'disk-full-before-approval',
    says: 'an approval that can’t be marked as running sends nothing and still waits',
    gaps: [{ file: '/services/approvals/engine.ts', from: 'w.store.save(p)\n    return { p, kind, handed, wasCutOff }', to: 'return { p, kind, handed, wasCutOff }', says: /pushed with no mark/ }],
    run: async h => {
      const api = await h.start()
      h.faults({ full: [join(h.w.env.XDG_STATE_HOME, 'dominus')] })
      const r = await api.post(`/v1/proposals/${PUSH}/approve?wait=true`)
      assert.ok(!h.pushed(), 'it was pushed with no mark that it was running')
      assert.equal(r.body.isOk, false)
      assert.match(r.body.message, DISK_FULL)
      assert.match(h.log('approvals'), / ERROR approvals: approval failed .*ENOSPC/)
      h.faults({})
      assert.equal((await api.get(`/v1/proposals/${PUSH}`)).body.status, 'pending')
      assert.equal((await api.post(`/v1/proposals/${PUSH}/approve?wait=true`)).body.isOk, true)
    },
  },
  {
    name: 'disk-full-after-send',
    says: 'an outcome a full disk refused is told, never sent again, and saved once there is room',
    isSlow: true,
    gaps: [{ file: '/services/approvals/engine.ts', from: 'unsaved.set(p.id, { p, running: was })', to: '', says: /timed out waiting for the outcome/ }],
    run: async h => {
      const hook = join(h.w.origin, 'hooks', 'post-receive')
      const filled = join(h.w.root, 'chaos-full.json')
      writeFileSync(filled, JSON.stringify({ full: [join(h.w.env.XDG_STATE_HOME, 'dominus')] }))
      appendFileSync(hook, `cp "${filled}" "${h.plan}"\n`)
      const api = await h.start()
      const r = await api.post(`/v1/proposals/${PUSH}/approve?wait=true`)
      assert.ok(h.pushed())
      assert.equal(r.body.isOk, true, `it was pushed, and the answer was: ${r.body.message}`)
      assert.match(h.log('approvals'), / ERROR approvals: outcome not saved .*ENOSPC/)
      const again = await api.post(`/v1/proposals/${PUSH}/approve?wait=true`)
      assert.deepEqual([again.status, again.body.type], [409, 'running'])
      assert.equal(h.pushes(), 1, 'it was pushed again')
      h.faults({})
      await until('the outcome to be saved', async () => (await api.get(`/v1/proposals/${PUSH}`)).body.status === 'done', 45_000)
    },
  },
  {
    name: 'disk-full-at-start',
    says: 'dominusd starts on a full disk and shows what was saved',
    gaps: [{ file: '/core/log.ts', from: 'component, line)\n  } catch {', to: 'component, line)\n  } catch (err) {\n    throw err', says: /dominusd exited \d+: [\s\S]*ENOSPC/ }],
    run: async h => {
      h.faults({ full: [h.w.env.XDG_STATE_HOME] })
      const api = await h.start()
      assert.equal((await api.get('/v1/todos')).body.todos.length, 3)
      assert.equal((await api.snapshot()).proposals.some(p => p.id === PUSH), true)
      await answersFast(api, 'the disk is full')
      h.faults({})
      await until('monitors to be saved once there is room', () => existsSync(join(h.state, 'monitors', 'running.json')))
    },
  },
  {
    name: 'disk-full-with-a-database',
    says: 'dominusd starts on a full disk with the database it has, shows all of it, and changes no old file',
    gaps: [{ file: '/services/data/late.ts', from: "swept.failed.push(kind.path)", to: 'throw err', says: /disk is full|dominusd exited/ }],
    run: async h => {
      const first = await h.start()
      assert.equal((await first.post('/v1/todos', { title: 'In the database', folder: join(h.w.root, 'projects', 'web') })).status, 201)
      first.child.kill('SIGTERM')
      await dead(first.child)
      const old = textOf(h.w.env.TODO_FILE)
      writeFileSync(h.w.env.TODO_FILE, JSON.stringify({ v: 1, items: [...readJson(h.w.env.TODO_FILE).items, { id: 'late', title: 'By an older version', cat: 'bug', note: '', created: 1, done: null, root: '', repo: 'none' }] }))
      assert.notEqual(textOf(h.w.env.TODO_FILE), old)
      h.faults({ full: [h.w.env.XDG_STATE_HOME] })
      const api = await h.start()
      const titles = async () => (await api.get('/v1/todos')).body.todos.map(x => x.title)
      assert.ok((await titles()).includes('In the database'), 'what was saved is not shown')
      assert.equal((await api.get('/v1/data')).body.isInDatabase, true)
      h.faults({})
      assert.equal((await api.post('/v1/data/check')).body.tookIn.added, 1)
      assert.ok((await titles()).includes('By an older version'))
    },
  },
]

const HANGS_GH = 'gh-graphql.json'
const hostsOf = async api => Object.fromEntries((await api.get('/v1/prs')).body.hosts.map(x => [x.host, x]))
const prsAt = async (api, host) => (await api.get('/v1/prs')).body.prs.filter(p => p.host === host).map(p => p.url)

/** @type {Case[]} */
const ANSWERS = [
  {
    name: 'gh-hangs',
    says: 'a gh that never answers and ignores being stopped is given up on, and GitLab and the rest keep working',
    isSlow: true,
    gaps: [
      { file: '/core/forge.ts', from: 'await run(cmd, { timeout: timeoutMs,', to: 'await run(cmd, {', says: /timed out waiting for gh to be given up on/ },
      { file: '/core/proc.ts', from: "child.kill('SIGKILL')", to: 'null', says: /timed out waiting for gh to be given up on/ },
    ],
    run: async h => {
      const api = await h.start()
      h.w.forgeSays(`${HANGS_GH}.hang`, '')
      const asked = api.post('/v1/prs/refresh')
      await until('gh to be asked', () => h.w.calls('forge-calls').some(c => c[0] === 'gh'))
      await until('GitLab’s PRs', async () => (await prsAt(api, GITLAB_HOST)).length > 0)
      await answersFast(api, 'gh hangs')
      await until('gh to be given up on', async () => /no answer in 30 s/.test((await hostsOf(api))['github.com']?.err ?? ''), 50_000)
      await asked
      assert.equal((await hostsOf(api))[GITLAB_HOST].isOk, true)
    },
  },
  {
    name: 'glab-hangs-in-approval',
    says: 'an approval whose glab never answers fails in time, and the rest keeps working',
    isSlow: true,
    gaps: [{ file: '/agents/proposals.ts', from: 'if (opts.timeout) timers.push(setTimeout(timeUp, opts.timeout))', to: '', says: /timed out waiting for the approval to fail/ }],
    run: async h => {
      const api = await h.start()
      h.w.forgeSays('glab/projects_jd%2Fci-demo_merge_requests_128_discussions.json.hang', '')
      await api.post('/v1/proposals/1002-reply-ci/approve')
      const read = async () => (await api.get('/v1/proposals/1002-reply-ci')).body
      await until('the approval to run', async () => (await read()).isRunning)
      await answersFast(api, 'glab hangs')
      assert.equal((await api.post(`/v1/proposals/${PUSH}/approve?wait=true`)).body.isOk, true, 'another approval waited for it')
      await until('the approval to fail', async () => (await read()).status === 'failed', 150_000)
      assert.match((await read()).result.message, /no answer in 120 s/)
      assert.ok(!h.w.calls('forge-calls').some(c => c.includes('-X')), 'it was sent all the same')
    },
  },
  {
    name: 'jira-hangs',
    says: 'a Jira that never answers is given up on, and the rest keeps working',
    isSlow: true,
    gaps: [{ file: '/jira/jira.ts', from: ", signal: AbortSignal.timeout(timeoutMs) })", to: ' })', says: /timed out waiting for Jira to be given up on/ }],
    run: async h => {
      h.w.jiraSaid.set('/configuration', { after: new Promise(() => {}), body: {} })
      const api = await h.start()
      await api.get('/v1/tickets')
      await answersFast(api, 'Jira hangs')
      await until('Jira to be given up on', async () => /timed out after 10 s/.test(JSON.stringify((await api.get('/v1/tickets')).body.fetch)), 25_000)
    },
  },
  {
    name: 'gh-answers-rubbish',
    says: 'a gh that fails or answers with rubbish says so, and the PRs read before stay',
    gaps: [{ file: '/clients/forge/prs.ts', from: 'const prs = keepsData(why) ? (before?.prs ?? []) : []', to: 'const prs = []', says: /the PRs read before are gone/ }],
    run: async h => {
      const api = await h.start()
      await api.post('/v1/prs/refresh?wait=true')
      const had = await prsAt(api, 'github.com')
      assert.ok(had.length)
      for (const [name, answer] of [[HANGS_GH, '<html>502 Bad Gateway</html>'], [`${HANGS_GH}.err`, 'panic: runtime error\n']]) {
        h.w.forgeSays(name, answer)
        await api.post('/v1/prs/refresh?wait=true')
        const hosts = await hostsOf(api)
        assert.equal(hosts['github.com'].isOk, false, 'its rubbish was taken as an answer')
        assert.ok(hosts['github.com'].err)
        assert.equal(hosts[GITLAB_HOST].isOk, true)
        assert.deepEqual(await prsAt(api, 'github.com'), had, 'the PRs read before are gone')
      }
    },
  },
  {
    name: 'jira-answers-rubbish',
    says: 'a Jira that fails or answers with rubbish says so, and the board read before stays',
    gaps: [{ file: '/jira/jira.ts', from: 'if (!r.ok) {', to: 'if (!r.ok && r.status !== 500) {', says: /timed out waiting for Jira’s error/ }, { file: '/jira/jira.ts', from: 'if (!Array.isArray(found)) throw', to: 'if (!Array.isArray(found)) return []; if (!found) throw', says: /after a 200/ }],
    run: async h => {
      const api = await h.start()
      const read = async () => (await api.get('/v1/tickets')).body
      const had = await until('the tickets', async () => {
        const { tickets } = await read()
        return tickets.length ? tickets.map(x => x.key) : null
      })
      for (const status of [500, 200]) {
        h.w.jiraSaid.set('/sprint/8/issue', { status, body: '<html>Bad Gateway</html>' })
        await api.post('/v1/tickets/refresh?wait=true')
        if (status === 500) await until('Jira’s error', async () => /HTTP 500/.test(JSON.stringify((await read()).fetch)))
        assert.deepEqual((await read()).tickets.map(x => x.key), had, `after a ${status}`)
      }
    },
  },
]

const agentIn = async (api, id) => (await api.snapshot()).agents.find(a => a.id === id)

/** @param {number | undefined} pid */
const kill9 = pid => process.kill(Number(pid), 'SIGKILL')

/** @param {Harness} h @param {number | undefined} pid */
function killAgents(h, pid) {
  kill9(pid)
  changeJobs(h.w.root, jobs => {
    for (const job of jobs) if (job.pid === pid) delete job.pid
  })
}

/** @type {Case[]} */
const DEATHS = [
  {
    name: 'agent-dies',
    says: 'an agent and a monitor whose sessions die are shown as stopped',
    gaps: [{ file: '/agents/tick.ts', from: 'agents.push(...stopped.filter(a => !live.has(a.id)))', to: "agents.push(...stopped.filter(a => a.id === 's-stopped'))", says: /timed out waiting for s-work to show as stopped/ }],
    run: async h => {
      const api = await h.start()
      killAgents(h, h.w.agentPid)
      killAgents(h, h.w.monPid)
      for (const id of ['s-work', 's-mon']) await until(`${id} to show as stopped`, async () => (await agentIn(api, id))?.isStopped)
    },
  },
  {
    name: 'agent-dies-and-restarts',
    says: 'with Restart stopped agents on, an agent that dies is restarted once',
    gaps: [{ file: '/agents/tick.ts', from: 'restartStopped(stopped)\n  }', to: 'void 0\n  }', says: /timed out waiting for s-stopped to run again/ }],
    run: async h => {
      h.w.box.settings({ ...readJson(h.w.env.AGENT_HUB_SETTINGS), 'hub.restartStopped': true })
      const { agentPid, monPid } = h.w
      h.w.env.E2E_AGENT_PID = String(monPid)
      const api = await h.start()
      const isRunning = async id => (await agentIn(api, id))?.isStopped === false
      await until('s-stopped to run again', () => isRunning('s-stopped'))
      killAgents(h, agentPid)
      const respawns = () => h.w.calls('claude-calls').filter(c => c.args[0] === 'respawn' && c.args[1] === 'job-work').length
      await until('s-work to run again', async () => respawns() > 0 && (await isRunning('s-work')))
      await stays('it was restarted twice', () => respawns() === 1, 7000)
    },
  },
  {
    name: 'watcher-dies',
    says: 'a watcher whose process dies while its session lives is shown as no longer watching',
    gaps: [{ file: '/agents/classify.ts', from: 'context.alive(m.command, m.runningAt) === false ? MonitorState.Stale : MonitorState.Watching', to: 'MonitorState.Watching', says: /timed out waiting for the watcher to show as gone/ }],
    run: async h => {
      const api = await h.start()
      const state = async () => (await api.get('/v1/monitors')).body.monitors.find(m => m.agentId === 's-mon')?.state
      await until('the watcher', async () => (await state()) === 'watching')
      kill9(h.w.monitorPid)
      await until('the watcher to show as gone', async () => (await state()) === 'stale', 30_000)
    },
  },
  {
    name: 'computer-sleeps',
    says: 'after a sleep that cut an agent off, it’s told once to carry on, and only when the internet is back',
    isSlow: true,
    gaps: [{ file: '/services/agents/carry-on.ts', from: 'if (!isOnline) return', to: 'if (isOnline) return', says: /while there was no internet/ }, { file: '/services/agents/carry-on.ts', from: 'if (!agents || !w.isOn()) return', to: 'return', says: /timed out waiting for Dominus to see it is offline/ }],
    run: async h => {
      const internet = createServer(socket => socket.end())
      const listen = port => /** @type {Promise<void>} */ (new Promise(done => internet.listen(port, '127.0.0.1', () => done())))
      await listen(0)
      const { port } = /** @type {import('node:net').AddressInfo} */ (internet.address())
      await new Promise(done => internet.close(done))
      h.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`
      h.w.box.settings({ ...readJson(h.w.env.AGENT_HUB_SETTINGS), 'hub.restartStopped': true })
      const told = () => h.w.calls('claude-calls').filter(c => c.args[0] === '--resume' && c.args[1] === 's-work').length
      const api = await h.start()
      await until('s-work to be known as working', async () => 's-work' in ((await h.w.saved('in-work.json'))?.sessions ?? {}))

      api.child.kill('SIGSTOP')
      const session = join(h.w.box.claude, 'sessions', 's-work.json')
      const now = Date.now()
      writeFileSync(session, JSON.stringify({ ...readJson(session), status: 'idle', statusUpdatedAt: now }))
      const lost = { type: 'assistant', isApiErrorMessage: true, apiError: 'connection_failed', timestamp: new Date(now).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Connection error' }] } }
      appendFileSync(join(h.w.box.claude, 'projects', join(h.w.root, 'projects', 'web').replace(/[^a-zA-Z0-9]/g, '-'), 's-work.jsonl'), `${JSON.stringify(lost)}\n`)
      api.child.kill('SIGCONT')
      try {
        await until('Dominus to see it is offline', () => told() > 0 || h.log('carry-on').includes('connection gone'), 30_000)
        await stays('it was told to carry on while there was no internet', () => told() === 0, 6000)
        await answersFast(api, 'the internet is gone')
        await listen(port)
        await until('s-work to be told to carry on', () => told() > 0, 30_000)
        await until('it to be known', () => h.log('carry-on').includes('agent carried on'), 40_000)
        await stays('it was told twice', () => told() === 1, 7000)
      } finally {
        internet.close()
      }
    },
  },
]

/** @type {Case[]} */
export const CASES = [...KILLED, ...ASKED_AGAIN, ...DISK, ...ANSWERS, ...UNANSWERED, ...UNREAD, ...LATE, ...DEATHS]

/** @param {string} name */
export const repeatOf = name => `npm run chaos -- ${name}`

/** @param {Case} c @param {Gap} [gap] */
async function attempt(c, gap) {
  const h = await harness(gap)
  try {
    await c.run(h)
  } finally {
    await h.close()
  }
}

/** @param {Case} c */
export async function runCase(c) {
  try {
    await attempt(c)
  } catch (err) {
    if (err instanceof Error) err.message = `${err.message}\nRun it again with: ${repeatOf(c.name)}`
    throw err
  }
}

/** @param {Case} c @param {Gap} gap */
export const proveCase = (c, gap) =>
  assert.rejects(attempt(c, gap), gap.says, `${c.name} did not fail as it should without this line of ${gap.file}: ${gap.from}\nRun it again with: ${repeatOf(c.name)}`)
