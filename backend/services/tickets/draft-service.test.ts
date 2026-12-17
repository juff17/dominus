import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'

import type { Agent } from '../../agents/classify.ts'
import { type DraftSpec, launch } from '../../agents/launch.ts'
import { CONF } from '../../core/paths.ts'
import type { Settings } from '../../settings/catalog.ts'
import { type DraftWorld, draftsService, ticketOf, withPictures } from './draft-service.ts'
import { draftStore, newDraft, saveByAgent } from './drafts.ts'
import type { NewTicket, Result, TicketFields, TicketWriter } from './tracker.ts'

const FIELDS: TicketFields = {
  project: 'TB',
  types: [{ id: '10012', name: 'Story', fields: [{ id: 'priority', name: 'Priority', required: false, multi: false, options: [{ id: '3', name: 'Medium' }] }] }],
  sprints: [
    { id: '7', name: 'TB Sprint 2', state: 'active' },
    { id: '8', name: 'TB Sprint 3', state: 'future' },
  ],
  teams: [],
  defaults: {},
}

function world(o: { agents?: Agent[]; closeFiled?: boolean; file?: (t: NewTicket) => Result<{ key: string; url: string; attached: number; warnings: string[] }> } = {}) {
  let now = 1_800_000_000_000
  const started: DraftSpec[] = []
  const filed: NewTicket[] = []
  const repo = mkdtempSync(join(tmpdir(), 'repo-'))
  const writer: TicketWriter = {
    id: 'jira',
    fields: async () => ({ ok: true, value: FIELDS }),
    file: async t => {
      filed.push(t)
      return o.file ? o.file(t) : { ok: true, value: { key: 'TB-71', url: 'https://x/browse/TB-71', attached: t.images.length, warnings: [] } }
    },
  }
  const w: DraftWorld = {
    store: draftStore(mkdtempSync(join(tmpdir(), 'drafts-'))),
    now: () => now,
    agents: () => o.agents ?? [],
    start: async spec => {
      started.push(spec)
      return { err: '', name: launch(spec).name, jobId: `job${started.length}` }
    },
    writer: () => writer,
    board: () => ({ id: '3', name: 'TB board', sprint: { id: '7', name: 'TB Sprint 2' } }),
    provider: 'jira',
    settings: () => ({ 'tickets.write.model': 'sonnet', 'tickets.write.effort': 'medium', 'tickets.write.skill': 'dominus:ticket-write', automations: rulesWith({ 'jira-filed-draft-close': { isOn: o.closeFiled ?? false } }) }) as unknown as Settings,
    folder: () => repo,
    installed: s => s === 'docify:ticket-write',
  }
  return { w, svc: draftsService(w), started, filed, repo, tick: (ms: number) => (now += ms) }
}

const bg = (jobId: string, state: Agent['state'] = 'working'): Agent => ({ id: `a-${jobId}`, kind: 'bg', title: 'x', jobId, state, stopped: false, pid: 9 }) as Agent

test('Create ticket starts a read-only writer in the repo with the skill and the ask', async () => {
  const { svc, started, repo } = world()
  const r = await svc.create({ ask: 'gates show their wait', repo, images: ['/img/a.png'] })
  assert.ok(r.ok)
  const spec = started[0]
  assert.deepEqual([spec.cwd, spec.readOnly, spec.sandbox, spec.revise, spec.skill], [repo, undefined, undefined, false, undefined])
  const plan = launch(spec)
  assert.match(plan.argv.at(-1) ?? '', new RegExp(`^/dominus:ticket-write write draft ${r.value.id}\\nDraft: ${r.value.id} \\(jira\\)\\nBoard: TB board\\nRepo: .*\\nAsked: gates show their wait\\n`))
  assert.match(plan.argv[plan.argv.indexOf('--append-system-prompt') + 1], /You write a ticket draft and never touch the repo/)
  assert.equal(plan.sandboxed, false)
  const settings = JSON.parse(plan.argv[plan.argv.indexOf('--settings') + 1])
  assert.equal(settings.sandbox, undefined)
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
  assert.deepEqual([plan.cwd, plan.sandboxed, plan.refused], [parent, false, undefined])
})

test('another installed skill writes the draft by its own name; one not installed is refused', async () => {
  const { svc, started } = world()
  assert.ok((await svc.create({ ask: 'x', skill: 'docify:ticket-write' })).ok)
  assert.match(launch(started[0]).argv.at(-1) ?? '', /^\/docify:ticket-write write draft /)
  const r = await svc.create({ ask: 'x', skill: 'nope:skill' })
  assert.ok(!r.ok)
  assert.equal(started.length, 1)
})

test('a note goes to the writer while it listens, and starts a new writer once it has ended', async () => {
  const agents: Agent[] = []
  const { svc, started, w, tick } = world({ agents })
  const made = await svc.create({ ask: 'x' })
  assert.ok(made.ok)
  const id = made.value.id
  w.store.put(saveByAgent(w.store.get(id) ?? made.value, { title: 'T', body: 'b', version: 0 }, w.now()))
  agents.push(bg('job1'))
  svc.listen(id)
  assert.equal(svc.view(svc.get(id)).writer.state, 'waiting')
  assert.ok((await svc.note(id, { text: 'split it' })).ok)
  assert.equal(started.length, 1)
  tick(60_000)
  agents[0] = bg('job1', 'done')
  assert.equal(svc.view(svc.get(id)).writer.state, 'ended')
  assert.ok((await svc.note(id, { text: 'and shorter' })).ok)
  assert.equal(started.length, 2)
  assert.equal(started[1].revise, true)
  assert.match(launch(started[1]).argv.at(-1) ?? '', /revise draft [\s\S]*\nOpen notes: 2\. Read them with get_ticket_draft\./)
  assert.equal(svc.get(id).writers, 2)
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
  assert.deepEqual(filed[0], { project: 'TB', type: '10012', title: 'T', body: 'See ![](/img/a.png)', priority: '3', sprint: '7', images: ['/img/a.png'] })
  assert.equal(svc.get(id).state, 'filed')
  assert.equal(svc.get(id).filed?.key, 'TB-71')
  assert.throws(() => svc.edit(id, { body: 'x', version: 1 }), /filed as TB-71/)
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
  const { svc, filed } = world({ file: () => ({ ok: false, why: 'failed', err: 'HTTP 400: components: Component is required.' }) })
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
  assert.equal(d.versions.length, 1)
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
          { id: 'customfield_10050', name: 'Potato Squad', required: true, multi: false, options: [{ id: '1', name: 'Payments' }, { id: '2', name: 'Growth' }], kind: 'choice' },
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
  assert.equal(customOf({ customfield_10050: 'none' }), 'set Potato Squad first')
  assert.equal(ticketOf(draft(), { ...fields, defaults: {} }), 'set Potato Squad first')
})

test('a bug is filed with its own Potato Squad option and the sprint in the create call', () => {
  const own = (id: string) => ({ id: 'customfield_10050', name: 'Potato Squad', required: true, multi: false, options: [{ id, name: 'Payments' }], kind: 'choice' as const })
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
