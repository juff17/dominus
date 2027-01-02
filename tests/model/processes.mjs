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
  { weight: 4, arbitrary: event('kill', { target, point: fc.constantFrom(...Object.keys(POINTS)) }) },
  { weight: 2, arbitrary: event('self-approve', { target }) },
  { weight: 2, arbitrary: event('approve-while-the-pr-ends') },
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
    const r = await box.api.call('POST', `/v1/proposals/${TARGETS[e.target].id}/self-approve?wait=true`, {}, asAgentOf(box.w))
    assert.notEqual(r.status, 200, `an agent approved the ${e.target}, which only you may`)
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
    await box.start()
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
    await box.stop()
    await box.start()
    return {}
  },
  async reboot(box) {
    await box.reboot()
    return {}
  },
  async reject(box, e) {
    await box.api.post(`/v1/proposals/${TARGETS[e.target].id}/reject`)
    return {}
  },
  async 'approve-while-the-pr-ends'(box) {
    const before = await box.read('reply')
    const [approved, withdrawn] = await Promise.all([approve(box, 'reply'), box.api.post('/v1/watched/withdraw', prEnds)])
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body))
    const isSent = approved.body.isOk === true
    const isWithdrawn = !(await box.read('reply'))
    if (isWithdrawn) box.removed.add('reply')
    assert.ok(isOver(before) || isSent || isWithdrawn, `the reply was neither sent nor withdrawn: ${JSON.stringify(approved.body)}`)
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
