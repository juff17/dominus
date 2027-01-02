import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate as settle } from 'node:timers/promises'
import { fc } from '../property.ts'
import { orphanSweeper } from '../../backend/agents/orphans.ts'
import { logger } from '../../backend/core/log.ts'
import { engine, fileStore, realClock } from '../../backend/services/approvals/engine.ts'
import { takeWithdrawals } from '../../backend/services/approvals/left-withdrawals.ts'
import { OnlyUserError, ProposeError } from '../../backend/services/approvals/types.ts'
import { watched } from '../../backend/services/approvals/watched.ts'
import { rulesWith } from '../../backend/settings/rule-fixtures.test.ts'
import { PROJECT, REPO_NAME, pullUrl } from '../fixtures/names.ts'

const KINDS = ['reply', 'retry', 'move']
const SESSIONS = ['s-1', 's-2']
const THINGS = [0, 1]
const DAY = 24 * 3600_000
const DEAD_PID = 999_999_999
const DOC = new URL('../../docs/approval-states.md', import.meta.url)

export const MOVES = new Set(
  [...readFileSync(DOC, 'utf8').split('## Moves')[1].matchAll(/^\| (\S+) \| (\S+) \| (\S+) \|$/gm)].slice(1).map(m => m.slice(1).join(' ')),
)

const prOf = thing => ({ key: `github.com/${PROJECT}#${70 + thing}`, url: pullUrl(70 + thing), host: 'github.com', project: PROJECT, number: 70 + thing, forge: 'github', repo: REPO_NAME, ref: `#${70 + thing}` })

const pick = fc.nat(7)
const thing = fc.constantFrom(...THINGS)
const diesAt = fc.constantFrom(0, 0, 0, 0, 1, 2)
const session = fc.constantFrom(...SESSIONS)
const event = (name, fields = {}) => fc.record({ do: fc.constant(name), ...fields })
export const EVENTS = fc.oneof(
  { weight: 6, arbitrary: event('propose', { kind: fc.constantFrom(...KINDS), thing, session, diesAt, sha: fc.constantFrom('a', 'b') }) },
  { weight: 5, arbitrary: event('approve', { pick, by: fc.constantFrom('user', 'user', 'agent'), isDropped: fc.boolean() }) },
  { weight: 5, arbitrary: event('answer', { pick, outcome: fc.constantFrom('sent', 'sent', 'refused', 'unanswered', 'later'), diesAt }) },
  { weight: 3, arbitrary: event('restart') },
  { weight: 2, arbitrary: event('due') },
  { weight: 1, arbitrary: event('week') },
  { weight: 2, arbitrary: event('gate', { gate: fc.constantFrom('ask', 'agent', 'auto') }) },
  { weight: 1, arbitrary: event('reject', { pick }) },
  { weight: 1, arbitrary: event('dismiss', { pick }) },
  { weight: 1, arbitrary: event('withdraw', { pick }) },
  { weight: 1, arbitrary: event('session-closed', { session }) },
  { weight: 1, arbitrary: event('told', { thing, session }) },
  { weight: 1, arbitrary: event('pr-over', { thing, isLeft: fc.boolean() }) },
  { weight: 1, arbitrary: event('new-head', { thing, sha: fc.constantFrom('a', 'b') }) },
)

function world() {
  const root = mkdtempSync(join(tmpdir(), 'model-'))
  const dir = join(root, 'approvals')
  const sessionsDir = join(root, 'sessions')
  const left = join(root, 'withdrawals')
  for (const d of [dir, sessionsDir, left]) mkdirSync(d)
  const files = fileStore(dir)
  const runs = []
  /** @type {import('../../backend/services/approvals/engine.ts').Engine} */
  let running
  const box = { root, dir, sessionsDir, left, store: files, runs, now: Date.now(), gate: 'ask', isDue: false, diesAt: 0, writes: 0, expected: 0, start: () => {}, get engine() {
    return running
  } }
  const dying = name => (...args) => {
    if (box.diesAt && ++box.writes >= box.diesAt) throw new Error('dominusd died')
    return files[name](...args)
  }
  box.store = { ...files, save: dying('save'), takeOut: dying('takeOut'), keep: dying('keep'), logSettled: dying('logSettled') }
  const store = box.store
  const kind = {
    kinds: KINDS,
    isEditable: false,
    build: async req => ({ kind: req.kind, title: `Do ${req.kind}`, key: `${req.kind}:${req.thing}`, thing: req.thing, pr: prOf(req.thing), body: '', job: { sha: req.sha } }),
    handBack: (p, drop) => (p.kind === 'move' || (p.kind === 'reply' && drop.length) ? { message: 'Approved: the session does the rest' } : null),
    isDue: async () => box.isDue,
    run: p => {
      const run = { id: p.id, answered: false }
      runs.push(run)
      return new Promise((resolve, reject) => {
        run.answer = outcome => {
          run.answered = true
          if (outcome === 'sent') resolve({ message: 'Sent' })
          else if (outcome === 'later') resolve({ message: 'Runs later', isLater: true })
          else reject(outcome === 'refused' ? new Error('The forge said no') : new OnlyUserError('No answer came back'))
        }
      })
    },
  }
  box.start = () => {
    running = engine({
      store,
      kind: name => (KINDS.includes(name) ? kind : undefined),
      exec: async () => ({ ok: true, out: '', err: '', exit: 0 }),
      fetch: async () => ({ ok: true, status: 200, text: async () => '' }),
      rules: () => rulesWith().map(r => (r.gate ? { ...r, gate: /** @type {import('../../backend/settings/automations.ts').Gate} */ (box.gate) } : r)),
      mayRunManual: () => true,
      env: {},
      now: () => box.now,
      clock: s => realClock(s),
    })
    running.settleCutOff()
  }
  box.start()
  return box
}

const stateOf = p => {
  if (!p) return 'gone'
  if (p.running) return 'sending'
  if (p.status === 'pending') return 'waiting'
  if (p.status === 'failed' && (p.result?.isCutOff || p.result?.isForUser)) return 'unsure'
  return p.status
}

function model() {
  const items = new Map()
  const unsure = new Map()
  const live = () => [...items.values()].filter(i => i.state !== 'gone')
  const move = (item, name, to) => {
    assert.ok(MOVES.has(`${item.state} ${name} ${to}`), `docs/approval-states.md has no move: ${item.state} ${name} ${to}`)
    item.state = to
  }
  const nth = n => live()[n % (live().length || 1)]
  const place = i => `${i.kind}:${i.thing}`
  return { items, unsure, live, move, nth, place }
}

const AGENT_MAY = new Set(['agent', 'auto'])

function claim(w, m, item, name, by, isDropped = false) {
  item.by = by
  if (item.kind === 'move' || (item.kind === 'reply' && isDropped)) {
    item.reported = by === 'agent'
    m.move(item, name, 'handed')
    return
  }
  item.was = item.state
  m.move(item, name, 'sending')
  w.expected += 1
}

function finish(m, item, outcome) {
  const wasUnsure = item.was === 'unsure'
  if (outcome === 'sent') {
    m.unsure.set(m.place(item), false)
    return m.move(item, 'sent', 'done')
  }
  if (outcome === 'later') {
    item.hadSchedule = true
    return m.move(item, 'later', 'scheduled')
  }
  const isUnsure = wasUnsure || outcome === 'unanswered'
  if (isUnsure) m.unsure.set(m.place(item), true)
  return m.move(item, outcome, isUnsure ? 'unsure' : 'failed')
}

function restart(w, m) {
  w.diesAt = 0
  for (const p of w.store.every()) if (p.running) w.store.save({ ...p, running: { ...p.running, pid: DEAD_PID } })
  for (const run of w.runs) run.answered = true
  for (const item of m.live().filter(i => i.state === 'sending')) {
    m.unsure.set(m.place(item), true)
    m.move(item, 'restart', 'unsure')
  }
  w.start()
}

async function proposeAndDie(w, m, e) {
  const same = m.live().filter(i => i.thing === e.thing && i.kind === e.kind && i.session === e.session)
  Object.assign(w, { diesAt: e.diesAt, writes: 0 })
  try {
    const made = await w.engine.propose({ kind: e.kind, thing: e.thing, sha: e.sha }, { session: e.session, pane: '', tmux: '' })
    await made.started
  } catch {}
  restart(w, m)
  const added = w.store.every().filter(p => !m.items.has(p.id))
  for (const old of same.filter(i => !w.store.load(i.id))) {
    assert.ok(added.length, `a crash while proposing lost the ${old.state} one it replaced`)
    m.move(old, 'replaced', 'gone')
  }
  for (const p of added) {
    const item = { id: p.id, kind: e.kind, thing: e.thing, session: e.session, state: 'none', sha: e.sha }
    m.items.set(item.id, item)
    m.move(item, 'propose', 'waiting')
  }
}

async function answerAndDie(w, m, item, run, outcome, diesAt) {
  Object.assign(w, { diesAt, writes: 0 })
  run.answer(outcome)
  await settle()
  restart(w, { ...m, live: () => m.live().filter(i => i !== item) })
  if (outcome === 'later' && diesAt === 2) return finish(m, item, outcome)
  item.reported = false
  m.unsure.set(m.place(item), true)
  m.move(item, 'restart', 'unsure')
}

const PLAY = {
  gate: (w, _m, e) => {
    w.gate = e.gate
  },
  async propose(w, m, e) {
    if (e.diesAt) return proposeAndDie(w, m, e)
    const same = m.live().filter(i => i.thing === e.thing && i.kind === e.kind && i.session === e.session)
    const replaced = same.filter(i => ['waiting', 'failed', 'unsure', 'scheduled'].includes(i.state) || (i.state === 'handed' && i.reported))
    const isRunning = same.some(i => i.state === 'sending')
    const isAuto = w.gate === 'auto' && !(e.kind !== 'move' && m.unsure.get(m.place(e)))
    let made
    try {
      made = await w.engine.propose({ kind: e.kind, thing: e.thing, sha: e.sha }, { session: e.session, pane: '', tmux: '' })
    } catch (err) {
      assert.ok(isRunning && err instanceof ProposeError && err.status === 409, `a proposal was refused: ${String(err)}`)
      return
    }
    assert.ok(!isRunning, 'a proposal replaced one that is being sent')
    for (const i of replaced) m.move(i, 'replaced', 'gone')
    const item = { id: made.p.id, kind: e.kind, thing: e.thing, session: e.session, state: 'none', sha: e.sha }
    m.items.set(item.id, item)
    m.move(item, 'propose', 'waiting')
    assert.equal(made.policy === 'auto', isAuto, 'it was sent by itself, or held back, against the rule')
    if (isAuto) claim(w, m, item, 'approve', 'auto')
  },
  approve(w, m, e) {
    const item = m.nth(e.pick)
    if (!item) return
    const isOpen = ['waiting', 'failed', 'unsure'].includes(item.state)
    const drop = e.isDropped ? ['a commit'] : []
    if (e.by === 'user') {
      void w.engine.approve(item.id, { drop })
      if (isOpen) claim(w, m, item, 'approve', 'user', e.isDropped)
      return
    }
    const stored = w.store.load(item.id)
    const isAllowed = isOpen && item.state !== 'unsure' && AGENT_MAY.has(w.gate) && !(item.kind !== 'move' && m.unsure.get(m.place(item)))
    const isLetThrough = (stored.status === 'pending' || stored.status === 'failed') && w.engine.mayAgentApprove(stored)
    if (isLetThrough) void w.engine.approve(item.id, { by: 'agent', drop })
    if (isAllowed) claim(w, m, item, 'approve', 'agent', e.isDropped)
  },
  answer(w, m, e) {
    const open = w.runs.filter(r => !r.answered)
    const run = open[e.pick % (open.length || 1)]
    if (!run) return
    const item = m.items.get(run.id)
    const outcome = e.outcome === 'later' && item.kind !== 'retry' ? 'sent' : e.outcome
    item.reported = item.by === 'agent'
    if (!e.diesAt) {
      run.answer(outcome)
      return finish(m, item, outcome)
    }
    return answerAndDie(w, m, item, run, outcome, e.diesAt)
  },
  restart,
  async due(w, m) {
    const waiting = m.live().filter(i => i.state === 'scheduled')
    const had = w.runs.length
    w.now += 31_000
    w.isDue = true
    const ticked = w.engine.tick()
    await settle()
    w.isDue = false
    const ran = w.runs.slice(had).map(r => m.items.get(r.id))
    assert.deepEqual([...new Set(ran.map(i => i.thing))].sort(), [...new Set(waiting.map(i => i.thing))].sort(), 'a scheduled approval did not run when due')
    assert.equal(ran.length, new Set(ran.map(i => i.thing)).size, 'two ran for one PR at once')
    for (const item of ran) claim(w, m, item, 'due', item.by)
    void ticked
  },
  async week(w, m) {
    w.now += 8 * DAY
    await w.engine.tick()
    for (const i of m.live()) if (i.state === 'done' || i.state === 'rejected') m.move(i, 'week', 'gone')
  },
  async reject(w, m, e) {
    const item = m.nth(e.pick)
    if (!item) return
    await w.engine.reject(item.id)
    if (item.state === 'waiting' || item.state === 'scheduled') m.move(item, 'reject', 'rejected')
  },
  async dismiss(w, m, e) {
    const item = m.nth(e.pick)
    if (!item) return
    await w.engine.dismiss(item.id)
    if (item.state !== 'sending') m.move(item, 'dismiss', 'gone')
  },
  withdraw(w, m, e) {
    const item = m.nth(e.pick)
    if (!item) return
    const may = !['sending', 'done', 'rejected'].includes(item.state)
    /** @type {unknown} */
    let refused = null
    try {
      w.engine.withdraw(item.id)
    } catch (err) {
      refused = err
    }
    assert.equal(refused === null, may, `withdraw of a ${item.state} one: ${String(refused ?? 'went through')}`)
    if (may) m.move(item, 'withdraw', 'gone')
  },
  async 'session-closed'(w, m, e) {
    const sweeper = orphanSweeper({ dir: w.dir, sessionsDir: w.sessionsDir, dismiss: async p => ({ ok: (await w.engine.dismiss(p.id)).ok, message: '' }) })
    const live = new Set(SESSIONS.filter(s => s !== e.session))
    await sweeper.sweep(live, w.now)
    w.now += 61_000
    await sweeper.sweep(live, w.now)
    for (const i of m.live()) {
      if (i.session !== e.session || !['waiting', 'failed', 'unsure', 'handed'].includes(i.state)) continue
      if ((i.state === 'failed' || i.state === 'unsure') && i.hadSchedule) continue
      m.move(i, 'session-closed', 'gone')
    }
  },
  told(w, m, e) {
    const desk = watched(w.store)
    for (const o of desk.outcomes(prOf(e.thing).key, e.session)) desk.told(o.id, o.seen)
    for (const i of m.live()) if (i.thing === e.thing && i.session === e.session && ['done', 'rejected', 'handed'].includes(i.state)) m.move(i, 'told', 'gone')
  },
  'pr-over'(w, m, e) {
    const withdrawal = { what: /** @type {const} */ ('everything'), pr: prOf(e.thing).key }
    if (e.isLeft) {
      writeFileSync(join(w.left, 'left.json'), JSON.stringify({ at: w.now, withdrawal }))
      restart(w, m)
      takeWithdrawals(watched(w.store), logger('approvals'), w.left)
    } else watched(w.store).withdraw(withdrawal)
    for (const i of m.live()) if (i.thing === e.thing && ['waiting', 'failed', 'unsure', 'scheduled', 'handed'].includes(i.state)) m.move(i, 'pr-over', 'gone')
  },
  'new-head'(w, m, e) {
    watched(w.store).withdraw({ what: 'older', pr: prOf(e.thing).key, head: e.sha })
    for (const i of m.live()) if (i.thing === e.thing && i.kind === 'retry' && i.sha !== e.sha && ['waiting', 'failed', 'unsure', 'scheduled'].includes(i.state)) m.move(i, 'new-head', 'gone')
  },
}

export async function play(events) {
  const w = world()
  const m = model()
  try {
    for (const [step, e] of events.entries()) {
      w.now += 1
      await PLAY[e.do](w, m, e)
      await settle()
      const at = `after step ${step + 1}, ${e.do}`
      assert.equal(w.runs.length, w.expected, `${at}: something was sent ${w.runs.length > w.expected ? 'again, or without a yes' : 'less often than it was approved'}`)
      const real = Object.fromEntries(w.store.every().map(p => [p.id, stateOf(p)]))
      const simple = Object.fromEntries(m.live().map(i => [i.id, i.state]))
      assert.deepEqual(real, simple, `${at}: Dominus and the simple version differ`)
    }
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
}

export const ORDERS = fc.array(EVENTS, { minLength: 1, maxLength: 40, size: 'max' })
