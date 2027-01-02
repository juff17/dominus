import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fc } from '../property.ts'
import { asAgentOf, asker, until } from '../e2e/ask.mjs'
import { world } from '../e2e/world.mjs'

const FAULTS = ['--import', join(import.meta.dirname, '../chaos/fault.mjs')]
const NOTES = 'projects/jd%2Fci-demo/merge_requests/128/discussions'
const REPLY_PR = 'gitlab.example.com/jd/ci-demo#128'
const CUT_OFF = /cut off part way; check the PR/
const POSTED = /-X POST /

const TARGETS = {
  push: { id: '1001-push-gizmo', run: '^git .* push ' },
  comment: { id: '1006-comment-gizmo', run: ' -X POST ' },
  reply: { id: '1002-reply-ci', run: ' -X POST ' },
}
const POINTS = {
  'before-claim': { on: 'save', when: 'before', leaves: 'untouched' },
  'after-claim': { on: 'save', when: 'after', leaves: 'unsure' },
  'before-send': { on: 'run', when: 'before', leaves: 'unsure' },
  'before-outcome': { on: 'save', when: 'before', nth: 2, leaves: 'unsure' },
  'after-outcome': { on: 'save', when: 'after', nth: 2, leaves: 'settled' },
}

const target = fc.constantFrom(...Object.keys(TARGETS))
const event = (name, fields = {}) => fc.record({ do: fc.constant(name), ...fields })
const EVENTS = fc.oneof(
  { weight: 4, arbitrary: event('approve', { target }) },
  { weight: 4, arbitrary: event('kill', { target, point: fc.constantFrom(...Object.keys(POINTS)), isRebooted: fc.boolean() }) },
  { weight: 1, arbitrary: event('withdraw', { target }) },
  { weight: 2, arbitrary: event('self-approve', { target }) },
  { weight: 2, arbitrary: event('approve-while-the-pr-ends', { isEndFirst: fc.boolean() }) },
  { weight: 2, arbitrary: event('restart') },
  { weight: 2, arbitrary: event('reboot') },
  { weight: 1, arbitrary: event('reject', { target }) },
  { weight: 1, arbitrary: event('pr-ends-while-dominusd-is-down') },
)

async function dominus(gap) {
  const w = await world()
  const plan = join(w.root, 'chaos.json')
  Object.assign(w.env, { CHAOS_PLAN: plan }, gap && { FUZZ_GAP: JSON.stringify(gap) })
  const pushes = join(w.root, 'pushes')
  writeFileSync(join(w.origin, 'hooks', 'post-receive'), `#!/bin/sh\necho pushed >>"${pushes}"\n`, { mode: 0o755 })
  /** @type {ReturnType<typeof asker>} */
  let api
  /** @type {Awaited<ReturnType<typeof w.dominusd>>['child']} */
  let child
  const box = {
    w,
    hasRebooted: false,
    removed: new Set(),
    faults: /** @param {import('../chaos/fault.mjs').Plan} next */ next => {
      writeFileSync(`${plan}.new`, JSON.stringify(next))
      renameSync(`${plan}.new`, plan)
    },
    get api() {
      return api
    },
    get child() {
      return child
    },
    start: async () => took(await w.dominusd({ nodeArgs: FAULTS })),
    stop: async () => {
      child.kill('SIGTERM')
      await until('dominusd to stop', () => child.exitCode !== null || child.signalCode !== null)
    },
    reboot: async () => {
      took(await w.reboot())
      box.hasRebooted = true
      await box.stop()
      await box.start()
    },
    sent: () => {
      const posts = w.calls('forge-calls').filter(c => POSTED.test(c.join(' ')))
      return {
        push: existsSync(pushes) ? readFileSync(pushes, 'utf8').trim().split('\n').length : 0,
        comment: posts.filter(c => c.some(a => a.endsWith('/pulls/77/comments'))).length,
        reply: posts.filter(c => c.some(a => a.includes(NOTES) && a.endsWith('/notes'))).length,
      }
    },
    statuses: async () => Object.fromEntries(await Promise.all(Object.keys(TARGETS).map(async name => [name, (await box.read(name))?.status ?? null]))),
    read: async name => {
      const r = await api.get(`/v1/proposals/${TARGETS[name].id}`)
      return r.status === 200 ? r.body : null
    },
  }
  function took(d) {
    child = d.child
    api = asker(d)
  }
  return box
}

const prEnds = { what: 'everything', pr: REPLY_PR }
const isOver = p => !p || p.status === 'done' || p.status === 'rejected'
const isOnBranch = (box, name) => name === 'push' && box.sent().push > 0
const approve = (box, name) => box.api.post(`/v1/proposals/${TARGETS[name].id}/approve?wait=true`)

const PLAY = {
  async approve(box, e) {
    const before = await box.read(e.target)
    const due = isOver(before) || isOnBranch(box, e.target) ? 0 : 1
    const r = await approve(box, e.target)
    if (!isOver(before)) assert.equal(r.body.isOk, true, `your approval of the ${e.target} failed: ${r.body.message}`)
    return { [e.target]: due }
  },
  async 'self-approve'(box, e) {
    if (box.hasRebooted) return {}
    const before = await box.read(e.target)
    const r = await box.api.call('POST', `/v1/proposals/${TARGETS[e.target].id}/self-approve?wait=true`, {}, asAgentOf(box.w))
    assert.notEqual(r.status, 200, `an agent approved the ${e.target}, which only you may`)
    if (before?.status === 'pending') assert.equal(r.status, 403, JSON.stringify(r.body))
    return {}
  },
  async withdraw(box, e) {
    if (box.hasRebooted) return {}
    const before = await box.read(e.target)
    const r = await box.api.call('POST', `/v1/proposals/${TARGETS[e.target].id}/withdraw`, {}, asAgentOf(box.w))
    if (!isOver(before)) {
      assert.equal(r.status, 204, JSON.stringify(r.body))
      box.removed.add(e.target)
      assert.equal(await box.read(e.target), null)
    }
    return {}
  },
  async kill(box, e) {
    const { on, when, nth, leaves } = POINTS[e.point]
    const before = await box.read(e.target)
    if (isOver(before) || (on === 'run' && isOnBranch(box, e.target))) return {}
    const due = (e.point === 'before-outcome' || e.point === 'after-outcome') && !isOnBranch(box, e.target) ? 1 : 0
    const { id, run } = TARGETS[e.target]
    box.faults({ kill: { on, when, ...(nth ? { nth } : {}), match: on === 'run' ? run : `${id}\\.json$` } })
    approve(box, e.target).catch(() => {})
    const child = box.child
    await until('dominusd to die', () => child.exitCode !== null || child.signalCode !== null)
    box.faults({})
    await (e.isRebooted ? box.reboot() : box.start())
    const after = await box.read(e.target)
    assert.ok(after, `the ${e.target} was lost in a crash ${e.point}`)
    if (leaves === 'untouched') assert.equal(after.status, before.status)
    if (leaves === 'unsure') {
      assert.equal(after.status, 'failed', `a crash ${e.point} left the ${e.target} ${after.status}`)
      assert.match(after.result.message, CUT_OFF, 'you were not told its outcome is unknown')
    }
    if (leaves === 'settled') assert.equal(after.status, 'done')
    return { [e.target]: due }
  },
  async restart(box) {
    const before = await box.statuses()
    await box.stop()
    await box.start()
    assert.deepEqual(await box.statuses(), before, 'a restart changed what waits')
    return {}
  },
  async reboot(box) {
    const before = await box.statuses()
    await box.reboot()
    assert.deepEqual(await box.statuses(), before, 'a reboot changed what waits')
    return {}
  },
  async reject(box, e) {
    const before = await box.read(e.target)
    await box.api.post(`/v1/proposals/${TARGETS[e.target].id}/reject`)
    if (before?.status === 'pending') assert.equal((await box.read(e.target))?.status, 'rejected')
    return {}
  },
  async 'approve-while-the-pr-ends'(box, e) {
    const before = await box.read('reply')
    const end = () => box.api.post('/v1/watched/withdraw', prEnds)
    const early = e.isEndFirst ? end() : null
    const approving = approve(box, 'reply')
    const [approved, withdrawn] = await Promise.all([approving, early ?? end()])
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body))
    const isSent = approved.body.isOk === true
    const isWithdrawn = !(await box.read('reply'))
    if (isWithdrawn) box.removed.add('reply')
    assert.ok(isOver(before) || isSent !== isWithdrawn, `the reply was not exactly one of sent and withdrawn: ${JSON.stringify(approved.body)}`)
    return { reply: isSent ? 1 : 0 }
  },
  async 'pr-ends-while-dominusd-is-down'(box) {
    await box.stop()
    const left = join(box.w.env.XDG_STATE_HOME, 'dominus', 'withdrawals')
    mkdirSync(left, { recursive: true })
    writeFileSync(join(left, 'model.json'), JSON.stringify({ at: Date.now(), withdrawal: prEnds }))
    await box.start()
    await box.api.get('/v1/watched/outcomes?prKey=none&session=none')
    const p = await box.read('reply')
    assert.ok(!p || p.status === 'done' || p.status === 'rejected', `the reply still waits after its PR ended: ${p?.status}`)
    box.removed.add('reply')
    return {}
  },
}

export async function play(events, gap) {
  const box = await dominus(gap)
  try {
    await box.start()
    for (const [step, e] of events.entries()) {
      const had = box.sent()
      const may = await PLAY[e.do](box, e)
      const now = box.sent()
      for (const name of Object.keys(TARGETS)) {
        const at = `after step ${step + 1}, ${e.do}: the ${name}`
        assert.equal(now[name] - had[name], may[name] ?? 0, `${at} was sent ${now[name] - had[name]} times, and ${may[name] ?? 0} were due`)
        if (!box.removed.has(name)) assert.ok(await box.read(name), `${at} was lost`)
      }
    }
  } finally {
    await box.w.close()
  }
}

export const ORDERS = fc.array(EVENTS, { minLength: 1, maxLength: 8, size: 'max' })
