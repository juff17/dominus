import assert from 'node:assert/strict'
import type { ChangeMessage } from '../core/changes.ts'
import { type Whole, followState } from '../core/follow-state.ts'
import { logger } from '../core/log.ts'
import type { Api } from '../server/endpoint.ts'
import { joined, resource } from '../server/module.ts'
import { fc, holds } from '../../tests/property.ts'
import { type Hub, createHub } from './context.ts'
import type { Snapshot } from './snapshot.ts'

const READS: Api = { 'GET /v1/todos': { id: 'listTodos', scope: 'read', tag: 'Todos', summary: 'All', replies: {}, dependsOn: ['todos'] }, 'GET /v1/agents/{agentId}/chat': { id: 'getChat', scope: 'read', tag: 'Chat', summary: 'The chat', replies: {}, dependsOn: ['chat/{agentId}'] } }
const item = fc.record({ id: fc.constantFrom('a', 'b', 'c', 'd', 'e'), title: fc.constantFrom('one', 'two', 'three') })
const items = fc.uniqueArray(item, { selector: x => x.id, maxLength: 5 })

const Do = { Agents: 'agents', Notes: 'notes', Stale: 'stale', Todo: 'todo', Chat: 'chat', Hear: 'hear', Lose: 'lose', Twice: 'twice', Swap: 'swap', Answer: 'answer', AnswerLate: 'answer late', NoAnswer: 'no answer', Restart: 'restart', Reconnect: 'reconnect', Switch: 'switch', Check: 'check' } as const
type Step = { do: (typeof Do)[keyof typeof Do]; items: { id: string; title: string }[] }
const plain = (what: Step['do']) => fc.constant<Step>({ do: what, items: [] })
const change = fc.oneof(
  { weight: 4, arbitrary: items.map((x): Step => ({ do: Do.Agents, items: x })) },
  { weight: 2, arbitrary: items.map((x): Step => ({ do: Do.Notes, items: x })) },
  { weight: 1, arbitrary: plain(Do.Stale) },
  { weight: 2, arbitrary: plain(Do.Todo) },
  { weight: 2, arbitrary: plain(Do.Chat) },
)
const faults = [Do.Lose, Do.Twice, Do.Swap, Do.Answer, Do.AnswerLate, Do.NoAnswer, Do.Restart, Do.Reconnect, Do.Switch, Do.Check]
const step: fc.Arbitrary<Step> = fc.oneof({ weight: 5, arbitrary: change }, { weight: 6, arbitrary: plain(Do.Hear) }, ...faults.map(what => ({ weight: 1, arbitrary: plain(what) })))

type Message = { event: string; data: unknown }
type Asked = { taken: Whole<Snapshot>; done: (state: Whole<Snapshot> | null) => void }

const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

function world() {
  const now = { agents: [] as object[], notes: [] as object[], stale: '', todos: 0, chat: 0, sendsChanges: true }
  const open = (): Hub => createHub({ log: logger('dominusd'), apis: [READS], sendsChanges: () => now.sendsChanges, modules: () => [joined({ resources: [resource('todos', () => now.todos)] })], snapshot: () => wire({ at: 1, agents: now.agents, notes: now.notes, stale: now.stale }) as Snapshot })
  let hub = open()
  let queue: Message[] = []
  let asked: Asked[] = []
  let drop = () => {}
  let read = now.todos
  let chatRead = now.chat
  const mismatches: unknown[] = []
  const app = followState<Snapshot>({
    askWhole: () => new Promise(done => void asked.push({ taken: wire(hub.whole()), done })),
    onState: (_, stale) => {
      if (stale === 'all' || stale.includes('/v1/todos')) read = now.todos
      if (stale === 'all' || stale.includes('/v1/agents/a/chat')) chatRead = now.chat
    },
    onMismatch: what => void mismatches.push(what),
  })
  const connect = () => {
    drop()
    drop = hub.subscribe({ send: (event, data) => void queue.push(wire({ event, data })), close: () => {} }, { takesChanges: true })
  }
  const hear = (m: Message | undefined) => {
    if (m?.event === 'changes') app.changes(m.data as ChangeMessage)
    else if (m) app.whole(m.data as Whole<Snapshot>)
  }
  const answer = async (how: (a: Asked) => Whole<Snapshot> | null) => {
    const [first, ...rest] = asked
    asked = rest
    first?.done(how(first))
    await new Promise(setImmediate)
  }
  const tries: Record<Step['do'], (s: Step) => void | Promise<void>> = {
    agents: s => void (now.agents = s.items),
    notes: s => void (now.notes = s.items.map(({ id, title }) => ({ file: id, title }))),
    stale: () => void (now.stale += 'x'),
    todo: () => void now.todos++,
    chat: () => {
      now.chat++
      if (now.sendsChanges) hub.outdated('chat', 'a')
      else chatRead = now.chat
    },
    switch: () => void (now.sendsChanges = !now.sendsChanges),
    hear: () => hear(queue.shift()),
    lose: () => void queue.shift(),
    twice: () => void (queue = [...queue.slice(0, 1), ...queue]),
    swap: () => void (queue = [...queue.slice(1, 2), ...queue.slice(0, 1), ...queue.slice(2)]),
    answer: () => answer(() => wire(hub.whole())),
    'answer late': () => answer(a => a.taken),
    'no answer': () => answer(() => null),
    check: () => void app.check(),
    reconnect: connect,
    restart: () => {
      drop()
      hub = open()
      connect()
    },
  }
  const calmDown = async (): Promise<void> => {
    now.stale += '!'
    hub.publish()
    for (let left = 200; (queue.length || asked.length) && left > 0; left--) {
      while (queue.length) hear(queue.shift())
      // ast-grep-ignore: await-in-loop
      await answer(() => wire(hub.whole()))
    }
    assert.deepEqual([queue.length, asked.length], [0, 0], 'the app never stops asking for the whole state')
  }
  connect()
  hear(queue.shift())
  return {
    run: async (s: Step) => {
      await tries[s.do](s)
      hub.publish()
    },
    calmDown,
    app,
    mismatches,
    whole: () => wire(hub.snapshot()),
    reads: () => ({ read: [read, chatRead], now: [now.todos, now.chat] }),
  }
}

async function play(steps: readonly Step[]) {
  const w = world()
  for (const s of steps) {
    // ast-grep-ignore: await-in-loop
    await w.run(s)
  }
  await w.calmDown()
  return w
}

holds('whatever is lost, repeated, out of order or restarted, the state the app builds from changes ends as the backend’s whole state, and what it read as fresh', fc.asyncProperty(fc.array(step, { maxLength: 40 }), async steps => {
  const w = await play(steps)
  assert.deepEqual(w.app.held()?.state, w.whole())
  assert.deepEqual(w.reads().read, w.reads().now)
}), { numRuns: 500 })

const calm = fc.array(fc.oneof(change, plain(Do.Hear), plain(Do.Check), plain(Do.Answer)), { maxLength: 40 })
holds('with nothing lost, the state built from changes never differs from the whole one', fc.asyncProperty(calm, async steps => {
  const w = await play(steps)
  assert.deepEqual(w.mismatches, [])
  assert.deepEqual(w.app.held()?.state, w.whole())
}), { numRuns: 300 })
