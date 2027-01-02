import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'

import type { Agent } from '../../agents/classify.ts'
import type { Again } from '../../agents/holds.ts'
import { type DraftSpec, launch } from '../../agents/launch.ts'
import { CONF } from '../../core/paths.ts'
import type { Settings } from '../../settings/catalog.ts'
import { Nudged } from '../../agents/nudge.ts'
import { type DraftWorld, draftsService, ticketOf, withPictures } from './draft-service.ts'
import { draftOf, draftStore, newDraft, saveByAgent } from './drafts.ts'
import type { FiledTicket, NewTicket, Result, TicketFields, TicketWriter } from '../../clients/jira/tracker.ts'

const FIELDS: TicketFields = {
  project: 'AB',
  types: [{ id: '10012', name: 'Story', fields: [{ id: 'priority', name: 'Priority', required: false, multi: false, options: [{ id: '3', name: 'Medium' }] }] }],
  sprints: [
    { id: '7', name: 'AB Sprint 2', state: 'active' },
    { id: '8', name: 'AB Sprint 3', state: 'future' },
  ],
  teams: [],
  defaults: {},
}

function world(o: { agents?: Agent[]; hasSession?: boolean; startErr?: (s: DraftSpec) => string; closeFiled?: boolean; told?: () => Nudged['how']; file?: (t: NewTicket) => Result<FiledTicket> } = {}) {
  let now = 1_800_000_000_000
  const started: DraftSpec[] = []
  const stopped: string[] = []
  const told: [string, string][] = []
  const filed: NewTicket[] = []
  const repo = mkdtempSync(join(tmpdir(), 'repo-'))
  const writer: TicketWriter = {
    id: 'jira',
    fields: async () => ({ ok: true, value: FIELDS }),
    file: async t => {
      filed.push(t)
      return o.file ? o.file(t) : { ok: true, value: { key: 'AB-71', url: 'https://x/browse/AB-71', attached: t.images.length, warnings: [] } }
    },
  }
  const dir = mkdtempSync(join(tmpdir(), 'drafts-'))
  const w: DraftWorld & { dir: string } = {
    dir,
    store: draftStore(dir),
    now: () => now,
    agents: () => o.agents ?? [],
    start: async spec => {
      started.push(spec)
      return { err: o.startErr?.(spec) ?? '', name: launch(spec).name, jobId: `job${started.length}` }
    },
    stop: async jobId => {
      stopped.push(jobId)
      return { ok: true, err: '' }
    },
    tell: async (a, prompt) => {
      told.push([a.id, prompt])
      return { how: o.told?.() ?? Nudged.Sent, err: '' }
    },
    hasSession: () => o.hasSession ?? true,
    writer: () => writer,
    board: () => ({ id: '3', name: 'AB board', sprint: { id: '7', name: 'AB Sprint 2' } }),
    provider: 'jira',
    settings: () => ({ 'general.coder': 'claude', 'tickets.write.model': 'sonnet', 'tickets.write.effort': 'medium', 'tickets.write.skill': 'dominus:ticket-write', automations: rulesWith({ 'jira-filed-draft-close': { isOn: o.closeFiled ?? false } }) }) as unknown as Settings,
    folder: () => repo,
    installed: s => s === 'docify:ticket-write',
  }
  return { w, svc: draftsService(w), started, stopped, told, filed, repo, tick: (ms: number) => (now += ms) }
}

const bg = (jobId: string, state: Agent['state'] = 'working'): Agent => ({ id: `a-${jobId}`, kind: 'bg', title: 'x', jobId, state, stopped: false, pid: 9 }) as Agent

test('Create ticket starts a read-only writer in the repo with the skill and the ask', async () => {
  const { svc, started, repo } = world()
  const r = await svc.create({ ask: 'gates show their wait', repo, images: ['/img/a.png'] })
  assert.ok(r.ok)
  const spec = started[0]
  assert.deepEqual([spec.cwd, spec.readOnly, spec.revise, spec.skill], [repo, undefined, false, undefined])
  const plan = launch(spec)
  assert.match(plan.argv.at(-1) ?? '', new RegExp(`^/dominus:ticket-write write draft ${r.value.id}\\nDraft: ${r.value.id} \\(jira\\)\\nBoard: AB board\\nRepo: .*\\nAsked: gates show their wait\\n`))
  assert.match(plan.argv[plan.argv.indexOf('--append-system-prompt') + 1], /You write a ticket draft and never touch the repo/)
  const settings = JSON.parse(plan.argv[plan.argv.indexOf('--settings') + 1])
  for (const rule of ['Edit', 'Write', 'Bash(git commit*)', 'Bash(git push*)']) assert.ok(settings.permissions.deny.includes(rule), rule)
  assert.equal(settings.env.DOMINUS_READ_ONLY, '1')
  assert.equal(r.value.writer?.jobId, 'job1')
})

test('a writer that finds the repo itself starts in a folder holding the Dominus checkout, never refused', async () => {
  const { w, started } = world()
  const parent = dirname(dirname(CONF))
  const svc = draftsService({ ...w, folder: () => parent })
  assert.ok((await svc.create({ ask: 'x' })).ok)
  const plan = launch(started[0])
  assert.deepEqual([plan.cwd, plan.refused], [parent, undefined])
})

test('another installed skill writes the draft by its own name; one not installed is refused', async () => {
  const { svc, started } = world()
  assert.ok((await svc.create({ ask: 'x', skill: 'docify:ticket-write' })).ok)
  assert.match(launch(started[0]).argv.at(-1) ?? '', /^\/docify:ticket-write write draft /)
  const r = await svc.create({ ask: 'x', skill: 'nope:skill' })
  assert.ok(!r.ok)
  assert.equal(started.length, 1)
})

test('a note resumes a writer in Claude Code, where its session is, and a new writer starts in the coding agent in Settings', async () => {
  for (const [hasSession, coder] of [[true, 'claude'], [false, 'antigravity']] as const) {
    const { w, svc, started, tick, id, rest } = await savedDraft({ hasSession })
    assert.equal(started[0].coder, 'claude')
    const was = w.settings()
    w.settings = () => ({ ...was, 'general.coder': 'antigravity' })
    rest('job1')
    tick(6000)
    assert.ok((await svc.note(id, { text: 'split it' })).ok)
    assert.deepEqual([started.at(-1)?.resume, started.at(-1)?.coder], [hasSession ? 'a-job1' : undefined, coder])
  }
})

async function savedDraft(o: Parameters<typeof world>[0] = {}) {
  const agents: Agent[] = []
  const x = world({ agents, ...o })
  const made = await x.svc.create({ ask: 'x' })
  assert.ok(made.ok)
  const id = made.value.id
  x.tick(60_000)
  agents.push(bg('job1'))
  x.svc.saveFromAgent(id, agents[0], { title: 'T', body: 'b', version: 0 })
  const rest = (jobId: string) => {
    agents[0] = { ...bg(jobId, 'done'), id: 'a-job1', since: x.w.now() }
  }
  return { ...x, agents, id, rest, writer: () => x.svc.view(x.svc.get(id)).writer.state }
}

test('a saved writer rests, and a note stops its job and resumes the same session with the same rules', async () => {
  const { svc, started, stopped, tick, id, rest, writer } = await savedDraft()
  rest('job1')
  assert.equal(writer(), 'working')
  tick(6000)
  assert.equal(writer(), 'waiting')
  await svc.wakeWriters()
  assert.equal(started.length, 1)
  tick(3 * 24 * 3600_000)
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  assert.deepEqual([stopped, started.length, started[1].resume, started[1].revise], [['job1'], 2, 'a-job1', true])
  assert.equal(started[1].coder, 'claude', 'its session is Claude Code’s, whichever coding agent new agents get')
  const { argv } = launch(started[1])
  assert.deepEqual(argv.slice(argv.indexOf('--resume'), argv.indexOf('--resume') + 2), ['--resume', 'a-job1'])
  assert.ok(JSON.parse(argv[argv.indexOf('--settings') + 1]).permissions.deny.includes('Edit'))
  assert.match(argv.at(-1) ?? '', /revise draft [\s\S]*\nOpen notes: 1\. Read them with get_ticket_draft\./)
  assert.equal(writer(), 'starting')
  assert.equal(svc.get(id).writer?.session, 'a-job1')
})

test('a note resumes a writer whose job is already gone, without stopping anything', async () => {
  const { svc, started, stopped, tick, id, agents, writer } = await savedDraft()
  agents.length = 0
  tick(60_000)
  assert.equal(writer(), 'waiting')
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  assert.deepEqual([stopped, started[1].resume], [[], 'a-job1'])
})

test('a note starts a new writer when the session is gone or refuses to resume', async () => {
  const gone = await savedDraft({ hasSession: false })
  gone.rest('job1')
  gone.tick(6000)
  assert.ok((await gone.svc.note(gone.id, { text: 'split it' })).ok)
  assert.deepEqual([gone.stopped, gone.started.map(s => s.resume)], [['job1'], [undefined, undefined]], 'the old writer is not left running')
  const refused = await savedDraft({ startErr: s => (s.resume ? 'no conversation found' : '') })
  refused.rest('job1')
  refused.tick(6000)
  assert.ok((await refused.svc.note(refused.id, { text: 'split it' })).ok)
  assert.deepEqual(refused.started.map(s => s.resume), [undefined, 'a-job1', undefined])
  assert.deepEqual([refused.svc.get(refused.id).writer?.jobId, refused.svc.get(refused.id).writer?.session], ['job3', undefined])
})

test('a note sent while the writer works wakes it once its turn ends, and only once if it goes unanswered', async () => {
  const { svc, started, tick, id, rest, agents } = await savedDraft()
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  await svc.wakeWriters()
  assert.equal(started.length, 1)
  rest('job1')
  await svc.wakeWriters()
  assert.equal(started.length, 1)
  tick(6000)
  await svc.wakeWriters()
  assert.deepEqual([started.length, started[1].resume], [2, 'a-job1'])
  tick(60_000)
  rest('job2')
  tick(6000)
  await svc.wakeWriters()
  assert.equal(started.length, 2)
  assert.equal(svc.view(svc.get(id)).writer.state, 'ended')
  agents.length = 0
  await svc.wakeWriters()
  assert.equal(started.length, 2)
})

test('a draft answered, submitted or discarded while another’s writer is woken starts no writer', async () => {
  const x = await savedDraft()
  const { svc, w, agents, started, tick } = x
  const write = async (job: string) => {
    const made = await svc.create({ ask: job })
    assert.ok(made.ok)
    const agent = bg(job)
    agents.push(agent)
    svc.saveFromAgent(made.value.id, agent, { title: job, body: 'b', version: 0, fields: { type: 'Story' } })
    return { id: made.value.id, agent }
  }
  const others = [await write('job2'), await write('job3'), await write('job4')]
  for (const id of [x.id, ...others.map(o => o.id)]) {
    tick(1)
    assert.ok((await svc.note(id, { text: 'split it' })).ok)
  }
  tick(60_000)
  for (const a of agents) Object.assign(a, { state: 'done', since: w.now() - 10_000 })
  w.store.all = () => [x.id, ...others.map(o => o.id)].flatMap(id => w.store.get(id) ?? [])
  const { start } = w
  const before = started.length
  w.start = async (...asked) => {
    if (started.length === before) {
      const [answered, submitted, discarded] = others
      svc.saveFromAgent(answered.id, answered.agent, { title: 'done', body: 'b2', version: 1, answering: svc.get(answered.id).notes.map(n => n.id) })
      assert.ok((await svc.file(submitted.id, 1)).ok)
      svc.discard(discarded.id)
    }
    return start(...asked)
  }
  await svc.wakeWriters()
  assert.deepEqual(started.slice(before).map(s => s.id), [x.id])
})

test('a writer that cannot start for a left-over note is tried once, not on every tick', async () => {
  let isDown = false
  const { svc, started, tick, id, rest } = await savedDraft({ startErr: () => (isDown ? 'claude not found' : '') })
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  rest('job1')
  tick(6000)
  isDown = true
  await svc.wakeWriters()
  const once = [undefined, 'a-job1', undefined]
  assert.deepEqual(started.map(s => s.resume), once, 'one try to resume, then one fresh start')
  tick(6000)
  await svc.wakeWriters()
  assert.deepEqual(started.map(s => s.resume), once)
})

test('notes sent while a writer starts join it instead of starting another, and a draft discarded meanwhile stays gone', async () => {
  const { svc, w, started, tick, id, rest } = await savedDraft()
  rest('job1')
  tick(6000)
  const { start } = w
  let go = () => {}
  w.start = async (spec, again, title) => {
    await new Promise<void>(r => (go = r))
    return start(spec, again, title)
  }
  const first = svc.note(id, { text: 'one' })
  await new Promise(r => setImmediate(r))
  assert.ok((await svc.note(id, { text: 'two' })).ok)
  svc.discard(id)
  go()
  await first
  assert.equal(started.length, 2)
  assert.equal(w.store.get(id), undefined)
})

test('only the draft’s own writer saves to it', async () => {
  const { svc } = world()
  const made = await svc.create({ ask: 'x' })
  assert.ok(made.ok)
  assert.throws(() => svc.saveFromAgent(made.value.id, bg('other'), { title: 'T', body: 'b', version: 0 }), /another session/)
  assert.equal(svc.saveFromAgent(made.value.id, bg('job1'), { title: 'T', body: 'b', version: 0 }).state, 'ready')
  assert.equal(svc.unseen(), 1)
})

test('filing sends the current version to the active sprint, with images in place, then keeps it as history', async () => {
  const { svc, filed } = world()
  const made = await svc.create({ ask: 'x', images: ['/img/a.png'] })
  assert.ok(made.ok)
  const id = made.value.id
  svc.saveFromAgent(id, bg('job1'), { title: 'T', body: 'See [Image #1]', version: 0, fields: { type: '10012', priority: '3' } })
  const r = await svc.file(id, 1)
  assert.ok(r.ok)
  assert.deepEqual(filed[0], { project: 'AB', type: '10012', title: 'T', body: 'See ![](/img/a.png)', priority: '3', sprint: '7', images: ['/img/a.png'] })
  assert.equal(svc.get(id).state, 'filed')
  assert.equal(svc.get(id).filed?.key, 'AB-71')
  assert.throws(() => svc.edit(id, { body: 'x', version: 1 }), /filed as AB-71/)
})

test('a note from an older version gives the writer that version, and filing sends it', async () => {
  const { svc, filed } = world()
  const made = await svc.create({ ask: 'x' })
  assert.ok(made.ok)
  const id = made.value.id
  svc.saveFromAgent(id, bg('job1'), { title: 'One', body: 'one', version: 0, fields: { type: '10012' } })
  svc.saveFromAgent(id, bg('job1'), { title: 'Two', body: 'two', version: 1 })
  assert.ok((await svc.note(id, { text: 'shorter', version: 1 })).ok)
  const v = svc.view(svc.get(id))
  assert.deepEqual([v.version, v.label, v.title, v.body], [1, '1', 'One', 'one'])
  assert.deepEqual(v.versions.map(x => [x.label, x.from]), [['1', 0], ['2', 1]])
  assert.ok((await svc.file(id, 1)).ok)
  assert.equal(filed[0].title, 'One')
})

test('a refusal keeps the draft with the tracker’s reason, and Backlog files without a sprint', async () => {
  const { svc, filed } = world({ file: () => ({ ok: false, why: 'failed', err: 'HTTP 400: components: Component is required.', status: 400 }) })
  const made = await svc.create({ ask: 'x' })
  assert.ok(made.ok)
  const id = made.value.id
  svc.saveFromAgent(id, bg('job1'), { title: 'T', body: 'b', version: 0, fields: { type: 'Story', sprint: 'backlog' } })
  const r = await svc.file(id, 1)
  assert.ok(!r.ok)
  assert.equal(filed[0].sprint, undefined)
  const d = svc.get(id)
  assert.equal(d.state, 'refused')
  assert.match(d.refused?.err ?? '', /Component is required/)
  assert.equal(d.refused?.by, 'tracker')
  assert.equal(d.versions.length, 1)
})

test('only an answer from the tracker counts as its refusal', async () => {
  for (const status of [undefined, 500]) {
    const { svc } = world({ file: () => ({ ok: false, why: 'failed', err: 'no answer', ...(status ? { status } : {}) }) })
    const made = await svc.create({ ask: 'x' })
    assert.ok(made.ok)
    svc.saveFromAgent(made.value.id, bg('job1'), { title: 'T', body: 'b', version: 0, fields: { type: 'Story' } })
    await svc.file(made.value.id, 1)
    assert.equal(svc.get(made.value.id).refused?.by, 'dominus')
  }
})

test('a filed draft keeps the names of its type and sprint, through a restart', async () => {
  for (const [sprint, name] of [['backlog', 'Backlog'], [undefined, FIELDS.sprints.find(s => s.state === 'active')?.name]] as const) {
    const { svc } = world()
    const made = await svc.create({ ask: 'x' })
    assert.ok(made.ok)
    svc.saveFromAgent(made.value.id, bg('job1'), { title: 'T', body: 'b', version: 0, fields: { type: '10012', ...(sprint ? { sprint } : {}) } })
    assert.ok((await svc.file(made.value.id, 1)).ok)
    const d = svc.get(made.value.id)
    assert.deepEqual([d.filed?.type, d.filed?.sprint], ['Story', name])
    assert.deepEqual(draftOf(JSON.parse(JSON.stringify(d)))?.filed, d.filed)
  }
})

async function typedDraft(o: Parameters<typeof world>[0] = {}) {
  const x = await savedDraft(o)
  x.svc.edit(x.id, { fields: { type: 'Story' }, version: 1 })
  x.rest('job1')
  x.tick(6000)
  return x
}

test('a draft is submitted to the board it was made for, after another one is chosen', async () => {
  const { svc, w, id } = await typedDraft()
  const writer = w.writer()
  const asked: (string | undefined)[] = []
  w.writer = board => {
    asked.push(board)
    return writer
  }
  w.board = () => ({ id: '9', name: 'CD board', sprint: null })
  await svc.fields(false, id)
  await svc.fields()
  assert.ok((await svc.file(id, 1)).ok)
  assert.deepEqual(asked, ['3', undefined, '3'])
  assert.equal(svc.writtenBy({ ...bg('job1'), draftWriter: true }), id)
  assert.equal(svc.writtenBy(bg('job1')), undefined)
})

test('a draft is submitted only to the Jira site it was made on, also after a restart; one that names no site as before', async () => {
  const { w, filed } = world()
  let site = 'acme.atlassian.net'
  const at: DraftWorld = { ...w, site: () => site }
  const made = draftsService(at).createFromSession(chat(), WRITTEN)
  const old = draftsService(w).createFromSession(chat(), WRITTEN)
  site = 'other.atlassian.net'
  const svc = draftsService({ ...at, store: draftStore(w.dir) })
  const no = await svc.file(made.id, 1)
  assert.equal(no.ok, false)
  assert.match(no.ok ? '' : no.err, /acme\.atlassian\.net/)
  assert.deepEqual([svc.get(made.id).state, filed.length, (await svc.fields(false, made.id)).ok], ['ready', 0, false])
  assert.equal((await svc.file(old.id, 1)).ok, true)
  site = ''
  assert.equal((await svc.file(made.id, 1)).ok, true, 'a login with no site is left to the writer to refuse')
})

test('a ticket Jira kept out of its sprint is filed in the backlog, with what went wrong, through a restart', async () => {
  const warnings = ['not added to the sprint: HTTP 403']
  const { svc, id } = await typedDraft({ file: () => ({ ok: true, value: { key: 'AB-71', url: 'https://x/browse/AB-71', attached: 0, warnings, isOffSprint: true } }) })
  assert.ok((await svc.file(id, 1)).ok)
  const { filed } = svc.get(id)
  assert.deepEqual([filed?.sprint, filed?.warnings], ['Backlog', warnings])
  assert.deepEqual(draftOf(JSON.parse(JSON.stringify(svc.get(id))))?.filed, filed)
})

test('a ticket Jira never confirmed says it may exist, through a restart', async () => {
  const { svc, id } = await typedDraft({ file: () => ({ ok: false, why: 'failed', err: 'timed out after 20 s', isUnsure: true }) })
  assert.ok(!(await svc.file(id, 1)).ok)
  assert.equal(draftOf(JSON.parse(JSON.stringify(svc.get(id))))?.refused?.by, 'unsure')
})

test('a writer that starts while its draft is submitted is kept, so after a refusal it can still save', async () => {
  const { svc, w, id } = await typedDraft()
  const { start } = w
  let go = () => {}
  w.start = async (spec, again, title) => {
    await new Promise<void>(r => (go = r))
    return start(spec, again, title)
  }
  const noted = svc.note(id, { text: 'split it' })
  await new Promise(r => setImmediate(r))
  const writer = w.writer()
  assert.ok(writer)
  w.writer = () => ({
    ...writer,
    file: async () => {
      go()
      await noted
      return { ok: false, why: 'failed', err: 'HTTP 400', status: 400 }
    },
  })
  assert.ok(!(await svc.file(id, 1)).ok)
  const { state, writer: link, notes } = svc.get(id)
  assert.deepEqual([state, link?.jobId], ['refused', 'job2'])
  assert.equal(svc.saveFromAgent(id, bg('job2'), { title: 'T2', body: 'b', version: 1, answering: [notes[0].id] }).state, 'ready')
})

test('a start held for a note runs later only while the draft still waits for an answer', async () => {
  const held = async (settle: (x: Awaited<ReturnType<typeof typedDraft>>) => unknown) => {
    const x = await typedDraft()
    const { start } = x.w
    const agains: Again[] = []
    x.w.start = async (_spec, again) => {
      agains.push(again)
      return { err: 'not trusted', name: '', jobId: '' }
    }
    assert.ok(!(await x.svc.note(x.id, { text: 'split it' })).ok)
    x.w.start = start
    await settle(x)
    const r = await agains.at(-1)?.()
    return [r?.isOk, x.started.length, x.w.store.get(x.id)?.state]
  }
  assert.deepEqual(await held(({ svc, id }) => svc.discard(id)), [false, 1, undefined])
  assert.deepEqual(await held(({ svc, id }) => svc.file(id, 1)), [false, 1, 'filed'])
  assert.deepEqual(await held(() => undefined), [true, 2, 'revising'])
})

test('a draft with no type is refused before the tracker is called', () => {
  const d = saveByAgent(newDraft({ provider: 'jira', board: { id: '3', name: 'b', project: '' }, ask: 'x', repo: '', skill: '', images: [] }, 0, 'dabcdef123'), { title: 'T', body: 'b', version: 0 }, 0)
  assert.equal(ticketOf(d, FIELDS), 'pick a type')
  assert.equal(withPictures('[Image #1] and [Image #3]', ['/a.png']), '![](/a.png) and [Image #3]')
})

test('filing marks every writer to close only when the setting is on; a refusal marks none', async () => {
  const closing = async (o: Parameters<typeof world>[0]) => {
    const { svc, tick } = world(o)
    const made = await svc.create({ ask: 'x' })
    assert.ok(made.ok)
    const id = made.value.id
    svc.saveFromAgent(id, bg('job1'), { title: 'T', body: 'b', version: 0, fields: { type: 'Story' } })
    tick(60_000)
    assert.ok((await svc.note(id, { text: 'shorter' })).ok)
    await svc.file(id, 1)
    return svc.get(id).closing.map(l => l.jobId)
  }
  assert.deepEqual(await closing({ closeFiled: true }), ['job1', 'job2'])
  assert.deepEqual(await closing({}), [])
  assert.deepEqual(await closing({ closeFiled: true, file: () => ({ ok: false, why: 'failed', err: 'HTTP 400' }) }), [])
})

test('a draft fills team fields by id: its own pick, else the default in Settings, else a refusal that names the field', () => {
  const fields: TicketFields = {
    ...FIELDS,
    types: [
      {
        id: '10012',
        name: 'Story',
        fields: [
          { id: 'customfield_10001', name: 'Team', required: false, multi: false, options: [], kind: 'team' },
          { id: 'customfield_10050', name: 'Demo Squad', required: true, multi: false, options: [{ id: '1', name: 'Payments' }, { id: '2', name: 'Growth' }], kind: 'choice' },
          { id: 'customfield_10060', name: 'Areas', required: false, multi: true, options: [{ id: '9', name: 'UI' }], kind: 'choice' },
        ],
      },
    ],
    teams: [{ id: 'team-a', name: 'Alpha' }],
    defaults: { customfield_10001: 'team-a', customfield_10050: '1' },
  }
  const draft = (custom?: Record<string, string>) =>
    saveByAgent(newDraft({ provider: 'jira', board: { id: '3', name: 'b', project: '' }, ask: 'x', repo: '', skill: '', images: [] }, 0, 'dabcdef123'), { title: 'T', body: 'b', version: 0, fields: { type: 'Story', ...(custom ? { custom } : {}) } }, 0)
  const customOf = (custom?: Record<string, string>) => {
    const r = ticketOf(draft(custom), fields)
    return typeof r === 'string' ? r : r.custom
  }
  assert.deepEqual(customOf(), { customfield_10001: 'team-a', customfield_10050: { id: '1' } })
  assert.deepEqual(customOf({ customfield_10001: 'none', customfield_10050: '2', customfield_10060: '9' }), { customfield_10050: { id: '2' }, customfield_10060: [{ id: '9' }] })
  assert.equal(customOf({ customfield_10050: 'none' }), 'set Demo Squad first')
  assert.equal(ticketOf(draft(), { ...fields, defaults: {} }), 'set Demo Squad first')
})

test('a bug is filed with its own Demo Squad option and the sprint in the create call', () => {
  const own = (id: string) => ({ id: 'customfield_10050', name: 'Demo Squad', required: true, multi: false, options: [{ id, name: 'Payments' }], kind: 'choice' as const })
  const fields: TicketFields = {
    ...FIELDS,
    types: [
      { id: '10012', name: 'Story', fields: [own('1')] },
      { id: '10013', name: 'Bug', fields: [own('11')], sprint: { id: 'customfield_10020', required: true } },
    ],
    defaults: { customfield_10050: '1' },
  }
  const filed = (f: { custom?: Record<string, string>; sprint?: string }) =>
    ticketOf(saveByAgent(newDraft({ provider: 'jira', board: { id: '3', name: 'b', project: '' }, ask: 'x', repo: '', skill: '', images: [] }, 0, 'dabcdef124'), { title: 'T', body: 'b', version: 0, fields: { type: 'Bug', ...f } }, 0), fields)
  for (const f of [{}, { custom: { customfield_10050: '1' } }, { custom: { customfield_10050: '11' } }]) {
    const t = filed(f)
    assert.ok(typeof t !== 'string', String(t))
    assert.deepEqual([t.custom, t.sprint, t.sprintField], [{ customfield_10050: { id: '11' } }, '7', 'customfield_10020'])
  }
  assert.equal(filed({ sprint: 'backlog' }), 'set Sprint first')
})

test('a refusal keeps the fields Jira named on the draft, with their names in the message', async () => {
  const { svc, w } = world({ file: () => ({ ok: false, why: 'failed', err: 'HTTP 400: Specify a valid value', fields: ['customfield_9'] }) })
  const writer = w.writer()
  assert.ok(writer)
  const potato = { id: 'customfield_9', name: 'Potato', required: false, multi: false, options: [], kind: 'text' as const, isExtra: true }
  w.writer = () => ({ ...writer, fields: async () => ({ ok: true, value: { ...FIELDS, types: [{ id: '10012', name: 'Story', fields: [potato] }] } }) })
  const made = await svc.create({ ask: 'x' })
  assert.ok(made.ok)
  svc.saveFromAgent(made.value.id, null, { title: 'T', body: 'b', version: 0, fields: { type: 'Story' } })
  await svc.file(made.value.id, 1)
  const { refused } = svc.get(made.value.id)
  assert.deepEqual([refused?.err, refused?.fields], ['Potato: HTTP 400: Specify a valid value', ['customfield_9']])
})

const chat = (state: Agent['state'] = 'working', extra: Partial<Agent> = {}): Agent => ({ ...bg('chat', state), id: 's-chat', title: 'Fix the gates', cwd: '/code', since: 0, ...extra })
const WRITTEN = { title: '[gizmo] Show the wait', body: 'As a user', fields: { type: '10012' }, why: 'Assumed minutes' }

function chatDraft(o: Parameters<typeof world>[0] = {}) {
  const agents: Agent[] = [chat()]
  const x = world({ agents, ...o })
  const { id } = x.svc.createFromSession(agents[0], { ...WRITTEN, repo: x.repo })
  x.tick(60_000)
  const rest = () => {
    agents[0] = chat('done', { since: x.w.now() })
    x.tick(6000)
  }
  return { ...x, agents, id, rest, writer: () => x.svc.view(x.svc.get(id)).writer }
}

test('a session asked for a ticket makes a ready draft it writes itself, and no agent starts', () => {
  const { svc, w, agents, started, id, repo, writer } = chatDraft()
  const v = svc.view(svc.get(id))
  assert.deepEqual([v.state, v.version, v.title, v.body, v.fields, v.versions[0].why, v.isUnseen], ['ready', 1, WRITTEN.title, WRITTEN.body, WRITTEN.fields, WRITTEN.why, true])
  assert.deepEqual([started.length, svc.get(id).repo, v.board.name], [0, repo, 'AB board'])
  assert.deepEqual(writer(), { state: 'working', agentId: 's-chat', name: 'Fix the gates', isSession: true })
  assert.equal(draftOf(JSON.parse(JSON.stringify(svc.get(id))))?.writer?.isSession, true)
  assert.throws(() => svc.createFromSession(chat('working', { draftWriter: true }), WRITTEN), /save_ticket_draft/)
  assert.throws(() => svc.createFromSession(agents[0], { ...WRITTEN, repo: '/no/such/repo' }), /isn’t a folder/)
  assert.throws(() => svc.createFromSession(agents[0], { ...WRITTEN, repo: 'backend' }), /isn’t a folder/)
  assert.throws(() => draftsService({ ...w, board: () => null }).createFromSession(agents[0], WRITTEN), /choose a board/)
})

test('a session’s draft never shows its writer as starting, and nothing takes over while the agents are unknown', async () => {
  const { svc, w, started, told } = world({ agents: [chat('done', { since: 0 })] })
  const { id } = svc.createFromSession(chat(), WRITTEN)
  assert.equal(svc.view(svc.get(id)).writer.state, 'waiting')
  const early = draftsService({ ...w, agents: () => null })
  assert.ok((await early.note(id, { text: 'split it' })).ok)
  await early.wakeWriters()
  assert.deepEqual([started, told], [[], []])
})

test('a session writes several drafts, in a tab or in the background, and no other session saves to them', () => {
  const tab = chat('working', { kind: 'tab' as Agent['kind'], jobId: null })
  const { svc } = world({ agents: [tab] })
  const one = svc.createFromSession(tab, WRITTEN).id
  const two = svc.createFromSession(tab, { ...WRITTEN, title: 'Two' }).id
  svc.saveFromAgent(two, tab, { title: 'Two, shorter', body: 'b', version: 1 })
  assert.deepEqual([one, two].map(id => svc.view(svc.get(id)).title), [WRITTEN.title, 'Two, shorter'])
  assert.deepEqual([svc.owns(one, tab), svc.owns(one, { ...tab, id: 's-other' })], [true, false])
  assert.throws(() => svc.saveFromAgent(one, { ...tab, id: 's-other' }, { title: 'T', body: 'b', version: 1 }), /another session/)
})

test('a note reaches the session as a message, once its turn ends, without stopping, resuming or replacing it', async () => {
  const { svc, started, stopped, told, tick, id, rest, writer } = chatDraft()
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  await svc.wakeWriters()
  assert.deepEqual(told, [])
  rest()
  await svc.wakeWriters()
  tick(60_000)
  rest()
  await svc.wakeWriters()
  assert.deepEqual([told.length, told[0][0], started, stopped], [1, 's-chat', [], []], 'told once, though the note is still open')
  assert.match(told[0][1], new RegExp(`^[^\\n]*${id}[^\\n]*$`), 'one line, because a new line sends what is typed so far')
  assert.deepEqual([svc.get(id).writer?.session, svc.get(id).writers], ['s-chat', 1])
  assert.equal(writer().isSession, true)
  assert.ok((await svc.note(id, { text: 'and shorter' })).ok)
  assert.equal(told.length, 2)
})

test('notes on two drafts of one session reach it one at a time, so neither is lost', async () => {
  const x = chatDraft()
  const two = x.svc.createFromSession(x.agents[0], { ...WRITTEN, title: 'Two' }).id
  x.rest()
  const sending: ((r: Nudged) => void)[] = []
  const sent: string[] = []
  x.w.tell = (_, prompt) => {
    sent.push(prompt)
    return new Promise(r => sending.push(r))
  }
  const first = x.svc.note(x.id, { text: 'split it' })
  assert.ok((await x.svc.note(two, { text: 'shorter' })).ok)
  assert.equal(sent.length, 1)
  sending[0]({ how: Nudged.Sent, err: '' })
  assert.ok((await first).ok)
  x.tick(10_000)
  const second = x.svc.wakeWriters()
  await new Promise(r => setImmediate(r))
  sending[1]({ how: Nudged.Sent, err: '' })
  await second
  assert.deepEqual(sent.map(s => s.includes(x.id)), [true, false])
  assert.match(sent[1], new RegExp(two))
  assert.deepEqual(x.started, [])
})

test('what changes while a session is being told is kept, and a draft that needs no answer any more starts no writer', async () => {
  const telling = async (how: Nudged['how'], meanwhile: (x: ReturnType<typeof chatDraft>) => Promise<unknown> | unknown) => {
    const x = chatDraft()
    x.rest()
    let answer = (_: Nudged) => {}
    x.w.tell = () => new Promise(r => (answer = r))
    const noted = x.svc.note(x.id, { text: 'split it' })
    await new Promise(r => setImmediate(r))
    x.tick(1)
    await meanwhile(x)
    answer({ how, err: '' })
    assert.ok((await noted).ok)
    return x
  }
  const sent = await telling(Nudged.Sent, x => x.svc.note(x.id, { text: 'and shorter' }))
  assert.deepEqual(sent.svc.get(sent.id).notes.map(n => n.text), ['split it', 'and shorter'])
  const discarded = await telling(Nudged.Failed, x => x.svc.discard(x.id))
  assert.deepEqual([discarded.started, discarded.w.store.get(discarded.id)], [[], undefined])
  const answered = await telling(Nudged.Failed, x => x.svc.saveFromAgent(x.id, chat(), { title: 'Two', body: 'b', version: 1, answering: x.svc.get(x.id).notes.map(n => n.id), reply: 'Done' }))
  assert.deepEqual([answered.started, answered.writer().isSession], [[], true])
})

test('a session whose prompt box holds text is told later, and still counts as waiting', async () => {
  let how: Nudged['how'] = Nudged.Busy
  const { svc, started, told, tick, id, rest, writer } = chatDraft({ told: () => how })
  rest()
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  await svc.wakeWriters()
  assert.deepEqual([told.length, writer().state], [1, 'waiting'])
  how = Nudged.Sent
  tick(10_000)
  await svc.wakeWriters()
  await svc.wakeWriters()
  assert.deepEqual([told.length, started.length], [2, 0])
})

test('with the clock set back an hour, a session that was busy is still told later', async () => {
  let how: Nudged['how'] = Nudged.Busy
  const { svc, told, tick, id, rest } = chatDraft({ told: () => how })
  rest()
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  how = Nudged.Sent
  tick(-3_600_000)
  rest()
  await svc.wakeWriters()
  assert.equal(told.length, 1)
  tick(10_000)
  await svc.wakeWriters()
  assert.equal(told.length, 2)
})

test('a note starts a writer agent when the session has ended or can’t be reached, and never resumes the session', async () => {
  const ended = chatDraft()
  ended.agents.length = 0
  assert.equal(ended.writer().state, 'ended')
  const unreachable = chatDraft({ told: () => Nudged.NoWay })
  unreachable.rest()
  const noted = await Promise.all([ended, unreachable].map(x => x.svc.note(x.id, { text: 'split it' })))
  assert.deepEqual(noted.map(r => r.ok), [true, true])
  for (const x of [ended, unreachable]) {
    assert.deepEqual([x.started.map(s => [s.revise, s.resume, s.cwd]), x.stopped], [[[true, undefined, x.repo]], []])
    assert.deepEqual([x.writer().isSession, x.svc.owns(x.id, chat())], [false, false])
  }
})

test('submitting a session’s draft never marks that session to close, only a writer agent that took over', async () => {
  const x = chatDraft({ closeFiled: true })
  assert.ok((await x.svc.file(x.id, 1)).ok)
  assert.deepEqual(x.svc.get(x.id).closing, [])
  const taken = chatDraft({ closeFiled: true })
  taken.agents.length = 0
  assert.ok((await taken.svc.note(taken.id, { text: 'split it' })).ok)
  assert.ok((await taken.svc.file(taken.id, 1)).ok)
  assert.deepEqual(taken.svc.get(taken.id).closing.map(l => l.jobId), ['job1'])
})

test('discarding a draft stops its writer agent, one that was still starting too, but never the user’s own session', async () => {
  const x = await savedDraft()
  x.svc.discard(x.id)
  assert.deepEqual(x.stopped, ['job1'])
  const young = world()
  const made = await young.svc.create({ ask: 'x' })
  assert.ok(made.ok)
  young.svc.discard(made.value.id)
  assert.deepEqual(young.stopped, ['job1'])
  const mid = await savedDraft()
  mid.rest('job1')
  mid.tick(6000)
  const { start } = mid.w
  let go = () => {}
  mid.w.start = async (spec, again, title) => {
    await new Promise<void>(r => (go = r))
    return start(spec, again, title)
  }
  const noted = mid.svc.note(mid.id, { text: 'one' })
  await new Promise(r => setImmediate(r))
  mid.agents.length = 0
  mid.svc.discard(mid.id)
  go()
  await noted
  assert.deepEqual(mid.stopped, ['job1', 'job1', 'job2'])
  const ended = await savedDraft()
  ended.agents.length = 0
  ended.tick(60_000)
  ended.svc.discard(ended.id)
  assert.deepEqual(ended.stopped, ['job1'], 'a writer no longer listed keeps its job record until it is stopped')
  const replaced = await savedDraft()
  replaced.agents.length = 0
  replaced.tick(60_000)
  replaced.w.hasSession = () => false
  assert.ok((await replaced.svc.note(replaced.id, { text: 'split it' })).ok)
  replaced.svc.discard(replaced.id)
  assert.deepEqual(replaced.stopped, ['job1', 'job2'], 'a writer an earlier run left behind is stopped too')
  const own = chatDraft()
  own.svc.discard(own.id)
  assert.deepEqual(own.stopped, [])
})

test('a session that wrote a draft still owns it after a /clear, and is told of a note', async () => {
  const agents = [{ ...bg('job-s', 'idle'), id: 's-chat', cwd: '/', since: 0 }] as Agent[]
  const x = world({ agents })
  const { id } = x.svc.createFromSession(agents[0], { title: 'T', body: 'b' })
  agents[0] = { ...agents[0], id: 's-cleared', formerIds: ['s-chat'] }
  x.tick(60_000)
  assert.equal(x.svc.owns(id, agents[0]), true)
  assert.ok((await x.svc.note(id, { text: 'split it' })).ok)
  assert.deepEqual([x.told.map(([to]) => to), x.started.length], [['s-cleared'], 0])
  x.svc.saveFromAgent(id, agents[0], { title: 'T', body: 'c', version: 1 })
  assert.equal(x.svc.get(id).writer?.session, 's-cleared')
})

test('a writer reopened under a new job still owns its draft, and a note goes to it, not to a second writer', async () => {
  const { svc, started, stopped, tick, id, agents } = await savedDraft()
  agents[0] = { ...bg('job-new', 'done'), id: 'a-job1', since: 0 }
  tick(60_000)
  assert.equal(svc.owns(id, agents[0]), false)
  svc.reopened('job-other', 'job-x')
  assert.equal(svc.owns(id, agents[0]), false)
  svc.reopened('job1', 'job-new')
  assert.equal(svc.owns(id, agents[0]), true)
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  assert.deepEqual([stopped, started.length, started[1].resume], [['job-new'], 2, 'a-job1'])
})

test('a writer that started or ended just before the clock was set back is not starting or at work for hours', async () => {
  const gone = world()
  const made = await gone.svc.create({ ask: 'x' })
  assert.ok(made.ok)
  const state = () => gone.svc.view(gone.svc.get(made.value.id)).writer.state
  assert.equal(state(), 'starting')
  gone.tick(-3_600_000)
  assert.equal(state(), 'ended')
  const rested = chatDraft()
  rested.rest()
  rested.tick(-3_600_000)
  assert.equal(rested.writer().state, 'waiting')
})

test('a note sent after the clock was set back still wakes the writer', async () => {
  const { svc, started, tick, id, rest } = await savedDraft()
  tick(-3_600_000)
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  tick(1000)
  rest('job1')
  tick(6000)
  await svc.wakeWriters()
  assert.deepEqual(started.map(s => s.resume), [undefined, 'a-job1'])
})
