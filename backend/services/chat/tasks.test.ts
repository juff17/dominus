import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Tasks, applyTasks, taskList } from './tasks.ts'

const create = (tasks: Tasks, id: string, subject: string, activeForm = '') => applyTasks(tasks, 'TaskCreate', { subject, activeForm }, { task: { id } })
const update = (tasks: Tasks, taskId: string, more: object) => applyTasks(tasks, 'TaskUpdate', { taskId, ...more }, { success: true })
const brief = (tasks: Tasks) => taskList(tasks).map(x => [x.id, x.state, x.text])

test('a task goes from to do to done, and says what it does only while it is being done', () => {
  const tasks: Tasks = new Map()
  create(tasks, '1', 'Fix the loop', 'Fixing the loop')
  create(tasks, '2', 'Add a test')
  assert.deepEqual(brief(tasks), [['1', 'todo', 'Fix the loop'], ['2', 'todo', 'Add a test']])
  update(tasks, '1', { status: 'in_progress' })
  assert.deepEqual(brief(tasks)[0], ['1', 'doing', 'Fixing the loop'])
  update(tasks, '1', { status: 'completed' })
  update(tasks, '2', { subject: 'Add two tests' })
  assert.deepEqual(brief(tasks), [['1', 'done', 'Fix the loop'], ['2', 'todo', 'Add two tests']])
})

test('a deleted task goes, one never seen is left alone, and a status it doesn’t know changes nothing', () => {
  const tasks: Tasks = new Map()
  create(tasks, '1', 'Fix the loop')
  update(tasks, '9', { status: 'completed' })
  update(tasks, '1', { status: 'constructor' })
  assert.deepEqual(brief(tasks), [['1', 'todo', 'Fix the loop']])
  update(tasks, '1', { status: 'deleted' })
  assert.deepEqual(brief(tasks), [])
})

test('a new task starts a new list once all of the old one is done', () => {
  const tasks: Tasks = new Map()
  create(tasks, '1', 'Fix the loop')
  update(tasks, '1', { status: 'completed' })
  create(tasks, '2', 'Something else')
  assert.deepEqual(brief(tasks), [['2', 'todo', 'Something else']])
})

test('TodoWrite sends the whole list each time', () => {
  const tasks: Tasks = new Map()
  applyTasks(tasks, 'TodoWrite', { todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'in_progress', activeForm: 'Doing B' }] }, {})
  assert.deepEqual(brief(tasks), [['1', 'done', 'A'], ['2', 'doing', 'Doing B']])
  applyTasks(tasks, 'TodoWrite', { todos: [{ content: 'C', status: 'pending' }] }, {})
  assert.deepEqual(brief(tasks), [['1', 'todo', 'C']])
})
