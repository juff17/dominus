import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Context } from '../../../server/context.ts'
import type { Reply } from '../../../server/http.ts'
import { askRoute } from '../../../../tests/ask-route.ts'
import type { Item } from './store.ts'

const scratch = mkdtempSync(join(tmpdir(), 'todo-routes-test-'))
process.env.TODO_FILE = join(scratch, 'todos.json')
process.env.AGENT_HUB_SETTINGS = join(scratch, 'settings.json')
const { logger } = await import('../../../core/log.ts')
const { add, change, remove } = await import('./store.ts')
const { todoRoutes } = await import('./routes.ts')
const { todoServices } = await import('./work.ts')

const ctx = { log: logger('todo'), publish: () => {}, state: () => null, act: async (_asked: unknown, _name: string, _fields: unknown, work: () => Promise<unknown>): Promise<Reply> => ({ status: 200, json: await work() }) } as unknown as Context

test('each todo of a hand-off is read when its turn comes: one done or removed by then starts nothing, and an edit counts', async () => {
  const made = (title: string): Item => {
    const item = add({ title, root: scratch, repo: 'none' })
    assert.ok(item)
    return item
  }
  const [first, done, gone, edited] = ['Count the gizmos', 'Name the widgets', 'Drop the old list', 'Sort the parts'].map(made)
  const handed: string[] = []
  const real = todoServices({ spawn: () => assert.fail('no filer'), kill: () => {}, isFiler: () => false, settings: () => assert.fail('not asked'), start: () => assert.fail('no agent'), node: 'node', todoCli: 'dominus-todo' })
  const svc = {
    ...real,
    handOffOne: async (item: Item) => {
      handed.push(item.title)
      if (item.id === first?.id) {
        change(done?.id ?? '', { done: Date.now() })
        remove(gone?.id ?? '')
        change(edited?.id ?? '', { title: 'Sort the parts by size' })
      }
      return { name: 'agent' }
    },
  }
  const reply = await askRoute(todoRoutes(ctx, svc).routes, 'POST /v1/todos/handoff', { body: { todoIds: [first, done, gone, edited].map(i => i?.id), folder: scratch } })
  const { isOk, message } = ('json' in reply ? reply.json : {}) as { isOk: boolean; message: string }
  assert.deepEqual(handed, ['Count the gizmos', 'Sort the parts by size'])
  assert.equal(isOk, false)
  assert.match(message, /^Started 2; couldn’t start .*Name the widgets is done or gone.*Drop the old list is done or gone/)
})
