import * as z from 'zod'
import { MODEL_IDS } from '../../../settings/models.ts'
import { ACCEPTED, type Api, RESULT, filled, flag, image } from '../../../server/endpoint.ts'
import { CATEGORIES, HandoffWhere, ItemBy, TYPES, category, taskType } from './words.ts'

const namesOf = <T extends string>(all: readonly { name: T }[]): T[] => all.map(x => x.name)
const FOLDER = 'Left out or empty: Settings’ Default folder, else home'
const text = z.string().nullable()
const when = z.number().nullable()

const Category = z.enum(namesOf(CATEGORIES))
const TaskType = z.enum(namesOf(TYPES))

const TodoFields = z.object({
  title: z.string().trim().min(1),
  category: z.preprocess(v => category(v) ?? v, Category).optional(),
  type: z.preprocess(v => { const known = taskType(v); return known === undefined ? v : known }, TaskType.nullable()).optional(),
  note: z.string().optional(),
  isDone: z.boolean().optional(),
})

export const NewTodo = TodoFields.extend({
  folder: z.string().optional().describe(`The folder it’s about, whose repo it’s filed under. ${FOLDER}`),
  replaces: z.string().optional().describe('A failed filing this takes the place of, keeping its repo; its filer is stopped'),
  images: z.array(image).optional(),
})

const Todo = z
  .object({
    id: z.string(),
    title: z.string(),
    category: z.string(),
    type: text,
    note: z.string(),
    by: z.enum(ItemBy),
    createdAt: z.number(),
    doneAt: when,
    root: z.string(),
    repo: z.string(),
    branch: text,
    filing: z.enum(['filing', 'failed']).nullable(),
    filingError: text,
    filingStartedAt: when,
    handoff: z
      .object({
        name: z.string(),
        where: z.enum(HandoffWhere),
        at: z.number(),
        pane: text,
        server: text,
        jobId: text.describe('The background job it was handed to, null for a hand-off recorded before jobs were'),
        agentId: text.describe('The agent it was handed to as the watch sees it now, null when none is (yet, or any longer). A pane is only matched on the tab server it was recorded on.'),
      })
      .nullable(),
    images: z.array(image),
    origin: z
      .object({ cwd: text, worktree: text, pane: text, paneServer: text, session: text.describe('The Claude session that added it'), agentId: text })
      .describe('Where it was added from, which the Todo pane’s g goes back to'),
  })
  .meta({ id: 'Todo' })

const tag = 'Todos'
const params = { todoId: 'The todo’s whole id (a prefix is not looked up)' }

export const TODO_API = {
  'GET /v1/todos': {
    id: 'listTodos', scope: 'read', tag,
    dependsOn: ['todos'],
    summary: 'The todo list across every repo',
    query: z.object({ done: flag(true).describe('false leaves done ones out') }),
    replies: { 200: { says: 'The todos', schema: z.object({ todos: z.array(Todo), categories: z.array(Category), types: z.array(TaskType) }) } },
  },
  'POST /v1/todos': {
    id: 'addTodo', scope: 'act', tag,
    summary: 'Add a todo by hand',
    body: NewTodo,
    replies: { 201: { says: 'Added', schema: Todo } },
  },
  'PATCH /v1/todos/{todoId}': {
    id: 'changeTodo', scope: 'act', tag, params,
    summary: 'Change a todo, or mark it done or not',
    body: TodoFields.partial().extend({
      pane: z.string().optional().describe('The tab pane reopened for it'),
      paneServer: z.string().optional().describe('The tab server pane belongs to'),
      repo: z.string().optional().describe('Moves it to this repo (‘none’ for none), at its main checkout; needs root'),
      root: z.string().optional().describe('The repo’s root, or home for none'),
      images: z.array(image).optional(),
    }),
    replies: { 200: { says: 'Changed', schema: Todo } },
    refuses: [404],
  },
  'DELETE /v1/todos/{todoId}': {
    id: 'deleteTodo', scope: 'act', tag, params,
    summary: 'Delete a todo, or drop a filing and stop its filer',
    isExact: true,
    query: z.strictObject({ ifFiling: flag(false).describe('Only while it’s still a filing; one Claude filed meanwhile stays (409)') }),
    replies: { 204: { says: 'Deleted' } },
    refuses: [404, 409],
  },
  'POST /v1/todos/file': {
    id: 'fileTodos', scope: 'spawn', tag,
    summary: 'Have Claude file a message as todos, as the Todo pane’s a does',
    body: z.object({ text: filled, folder: z.string().optional().describe(FOLDER), images: z.array(image).optional() }),
    replies: { 200: RESULT },
  },
  'POST /v1/todos/{todoId}/retry': {
    id: 'retryTodoFiling', scope: 'spawn', tag, params,
    summary: 'File a todo whose filing failed again',
    replies: { 200: RESULT },
    refuses: [404],
  },
  'POST /v1/todos/handoff': {
    id: 'handOffTodos', scope: 'spawn', tag,
    summary: 'Start an agent on each of these todos',
    body: z.object({ todoIds: z.array(z.string()).min(1), folder: z.string().optional().describe(FOLDER), inWorktree: z.boolean().optional(), model: z.enum(MODEL_IDS).optional() }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409],
  },
  'GET /v1/repos': {
    id: 'listRepos', scope: 'read', tag: 'Repos',
    dependsOn: ['todos'],
    summary: 'The repos Dominus knows on this machine',
    description: "The repos the todos are in, and every other git repo in the same parent folders, as dominus-todo repos lists them. The repo pickers read them from here. Each one's repo and root are what changeTodo takes to move a todo there.",
    replies: {
      200: { says: 'The repos, by root', schema: z.object({ repos: z.array(z.strictObject({ repo: z.string().describe("The repo's name, its folder's"), root: z.string().describe("The repo's main checkout") })) }) },
    },
  },
} as const satisfies Api
