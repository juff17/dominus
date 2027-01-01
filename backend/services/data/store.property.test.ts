import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

import { fc, holds } from '../../../tests/property.ts'

const root = mkdtempSync(join(tmpdir(), 'store-property-'))
process.env.AGENT_HUB_LOG_DIR = join(root, 'logs')
process.env.AGENT_HUB_SETTINGS = join(root, 'saved', 'agent-hub', 'settings.json')
process.env.XDG_STATE_HOME = join(root, 'saved')
delete process.env.TODO_FILE
const { createDatabase } = await import('../../core/database.ts')
const { jsonNames, keepStateIn, stateFolder, stateLines, stateVersion, writeStateFile } = await import('../../core/state-file.ts')
const { history } = await import('../../agents/history.ts')
const { readProposals, settledIn } = await import('../../agents/proposals.ts')
const { fileStore } = await import('../approvals/engine.ts')
const { watched } = await import('../approvals/watched.ts')
const { approvalHistory } = await import('../approvals/history.ts')
const { addTry, pinTries } = await import('../approvals/tries.ts')
const { quiet } = await import('./old-state.test.ts')
const { collection } = await import('../logs/store.ts')
const todos = await import('../workspace/todos/store.ts')
const { columnsAdded } = await import('./columns.ts')
const { kinds } = await import('./kinds.ts')
const { places } = await import('./places.ts')
const { LAYOUT, TABLES, savedStore } = await import('./store.ts')
type Stored = import('../approvals/types.ts').Stored
type SettledApproval = import('../approvals/tries.ts').SettledApproval
type Job = import('../../agents/stopped.ts').Job

const all = kinds()
let n = 0
after(() => {
  keepStateIn(null)
  rmSync(root, { recursive: true, force: true })
})

type At = (name: string) => string
type Way = { use: () => void; at: At }
function ways(): { files: Way; database: Way; end: () => void } {
  const plain = join(root, `plain-${++n}`)
  mkdirSync(plain)
  const db = createDatabase(join(root, `${n}.db`), LAYOUT, TABLES)
  void columnsAdded(db, places(), { info: () => {}, warn: (message, fields) => assert.fail(`${message} ${JSON.stringify(fields)}`) }, true)
  const store = savedStore(db, all)
  const way = (s: typeof store | null, at: At): Way => ({ use: () => keepStateIn(s), at })
  const pathOf = (name: string): string => {
    const kind = all.find(k => k.name === name)
    if (!kind) throw new Error(name)
    return kind.path
  }
  return { files: way(null, name => join(plain, name)), database: way(store, pathOf), end: () => db.close() }
}

function same<Op>(make: (at: At) => (op: Op) => unknown): (ops: readonly Op[]) => void {
  return ops => {
    const w = ways()
    const made = [w.files, w.database].map(way => {
      way.use()
      const run = make(way.at)
      return (op: Op) => {
        way.use()
        return run(op)
      }
    })
    for (const op of ops) {
      const [plain, saved] = made.map(run => run(op))
      assert.deepEqual(saved, plain, JSON.stringify(op))
    }
    w.end()
  }
}

const id = fc.constantFrom('a', 'b', 'c', 'dd', '7', '__proto__')
const text = fc.string({ unit: 'binary', maxLength: 12 })
const at = fc.integer({ min: 1, max: 9 })
const many = <T>(op: fc.Arbitrary<T>) => fc.array(op, { maxLength: 25 })
const RUNS = { numRuns: 40 }

const todoOp = fc.oneof(fc.record({ do: fc.constant('add' as const), id, text }), fc.record({ do: fc.constant('edit' as const), id, text }), fc.record({ do: fc.constant('remove' as const), id, text }))
holds('todos come out of the database as they do out of their file, whatever is done to them', fc.property(many(todoOp), same(at => {
  const file = at('todos')
  return op => {
    if (op.do === 'add') todos.update(items => ({ items: [...items, { id: op.id, title: op.text, cat: 'bug', note: op.text, created: 1, done: null, root: '', repo: 'api' }] }), file)
    else if (op.do === 'edit') todos.change(op.id, { note: op.text }, file)
    else todos.remove(op.id, file)
    return todos.load(file)
  }
})), RUNS)

const approvalOp = fc.record({ do: fc.constantFrom('save' as const, 'unlink' as const, 'log' as const), id: fc.constantFrom('a', 'b', 'c', 'dd', '7'), text: fc.string({ maxLength: 12 }) })
holds('approvals and the record of what was sent too', fc.property(many(approvalOp), same(at => {
  const store = fileStore(at('approvals'))
  const lines = () => stateLines(at('sent'))
  return op => {
    const p = { id: op.id, kind: 'reply', status: 'pending', title: op.text } as Stored
    const said = op.do === 'save' ? store.save(p) : op.do === 'unlink' ? store.takeOut(op.id) : lines().add({ kind: op.text }, 120)
    return [said, store.every(), lines().read()]
  }
})), RUNS)

const loose = fc.constantFrom<unknown>(undefined, null, false, true, 0, 1, '', 'true', [], {})
const judgedOp = fc.record({
  id: fc.constantFrom('a', 'b', 'c', 'dd'),
  status: fc.constantFrom<unknown>('pending', 'failed', 'handed', 'scheduled', 'done', 'rejected', 'Done', undefined, null, 1, ['done']),
  running: loose,
  reported: loose,
  result: fc.oneof(loose, fc.record({ isFinal: loose })),
  pr: fc.constantFrom<unknown>('h/o/r#1', undefined, { key: 'h/o/r#1' }, { key: 'h/o/r#12' }, { key: 1 }),
  session: fc.constantFrom('s', 's2'),
})
holds('the approvals that wait, and what became of one PR’s, are the same from the database as from every file', fc.property(many(judgedOp), same(at => {
  const store = fileStore(at('approvals'))
  return op => {
    store.save({ kind: 'reply', title: 'Reply', key: 'k', at: 1, ...op } as Stored)
    const running = store.every('open').filter(p => p.running).map(p => p.id)
    return [readProposals(at('approvals')), running, watched(store).outcomes('h/o/r#1', 's'), store.every()]
  }
})), { numRuns: 200 })

const settledOp = fc.record({ do: fc.constantFrom('settle' as const, 'take out' as const, 'old list' as const), id, at, text })
holds('the approval history too, with one record for each approval', fc.property(many(settledOp), same(path => {
  const store = fileStore(path('approvals'))
  const old = path('approval-history')
  const past = approvalHistory({ dir: path('approvals'), old, log: quiet().log, now: () => 10 })
  const entry = (e: { id: string; at: number; text: string }): SettledApproval => ({ id: e.id, kind: 'push', outcome: 'done', by: 'user', proposedAt: 1, settledAt: e.at, title: e.text, message: '', url: '', body: e.text, isEdited: false, thread: null, commits: [], agentId: null, work: { repo: '', forge: '', mr: null, ticket: '', branch: '', base: '', worktree: '', agent: '' } })
  let tries = 10
  return op => {
    const isPutAway = !store.load(op.id) && stateFolder(settledIn(path('approvals'))).read(`${op.id}.json`).found
    if (op.do === 'take out') store.takeOut(op.id)
    else if (op.do === 'old list') writeStateFile(old, { v: 1, approvals: [entry(op)] })
    else if (!isPutAway) {
      const p = store.load(op.id) ?? ({ id: op.id, kind: 'push', status: 'done', at: 1 } as Stored)
      pinTries(p)
      p.body = op.text
      addTry(p, entry({ ...op, at: ++tries }))
      store.save(p)
    }
    const kept = new Set(jsonNames(stateFolder(settledIn(path('approvals'))), () => {}))
    assert.deepEqual(jsonNames(stateFolder(path('approvals')), () => {}).filter(name => kept.has(name)), [], 'an approval has two records')
    return [past.list(), past.list({ q: 'a' }), past.list({ limit: 2, before: 'a:5' })]
  }
})), RUNS)

const agentOp = fc.record({ do: fc.constantFrom('record' as const, 'hide' as const), id, text, at })
holds('past agents too', fc.property(many(agentOp), same(at => {
  const file = at('history')
  const past = history({ file, projects: root, log: { warn: () => {}, info: () => {} } })
  return op => {
    const job = { id: `j-${op.id}`, sessionId: op.id, cwd: `/w/${op.id}`, name: op.text, nameSource: '', startedAt: op.at, state: 'done', live: false } as unknown as Job
    return op.do === 'record' ? past.record([job]) : past.hide(op.id)
  }
})), RUNS)

const itemOp = fc.record({ do: fc.constantFrom('put' as const, 'keep' as const, 'next' as const), id, text })
holds('log reports and chats too, read again after a restart', fc.property(many(itemOp), same(at => {
  const open = () => collection(at('log-reports'), v => v as { id: string }, { warn: () => {}, error: () => {} })
  let items = open()
  return op => {
    const said = op.do === 'put' ? items.put({ id: op.id, text: op.text } as { id: string }) : op.do === 'keep' ? items.keep(x => x.id !== op.id) : items.next()
    items = open()
    return [said, items.all()]
  }
})), RUNS)

const noteOp = fc.record({ do: fc.constantFrom('write' as const, 'remove' as const), id: fc.constantFrom('a.json', 'b.json', '7.json'), value: fc.jsonValue({ stringUnit: 'binary' }) })
holds('a folder of records too, for any JSON', fc.property(many(noteOp), same(at => op => {
  const folder = stateFolder(at('notes'))
  const said = op.do === 'write' ? folder.write(op.id, op.value) : folder.remove(op.id)
  const read = folder.read(op.id)
  return [said, jsonNames(folder, err => assert.equal((err as NodeJS.ErrnoException).code, 'ENOENT')), read.found ? read.value : null]
})), RUNS)

holds('the version of a file changes when what it holds does, and only then', fc.property(many(todoOp), ops => {
  const w = ways()
  w.database.use()
  const file = w.database.at('todos')
  let [version, was] = [stateVersion(file), JSON.stringify(todos.load(file))]
  for (const op of ops) {
    if (op.do === 'remove') todos.remove(op.id, file)
    else todos.update(items => ({ items: [...items.filter(i => i.id !== op.id), { id: op.id, title: op.text, cat: 'bug', note: '', created: 1, done: null, root: '', repo: 'api' }] }), file)
    const now = JSON.stringify(todos.load(file))
    assert.ok(now === was || stateVersion(file) !== version, 'a change went by unseen')
    ;[version, was] = [stateVersion(file), now]
  }
  w.end()
}), RUNS)
