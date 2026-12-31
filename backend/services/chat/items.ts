import * as z from 'zod'

export const ItemKind = { You: 'you', Agent: 'agent', Tool: 'tool', Notice: 'notice' } as const
export const ToolState = { Running: 'running', Done: 'done', Failed: 'failed' } as const
export const SubagentState = { Working: 'working', Done: 'done', Failed: 'failed', Stopped: 'stopped' } as const
export type SubagentState = (typeof SubagentState)[keyof typeof SubagentState]
export const TaskState = { Todo: 'todo', Doing: 'doing', Done: 'done' } as const
export type TaskState = (typeof TaskState)[keyof typeof TaskState]

const n = z.int().describe('Its place in the conversation. A later item has a higher one, not always by 1, and a tool call keeps its place when its result comes')
const at = z.number()

export const Question = z
  .object({ question: z.string(), header: z.string(), isMany: z.boolean().describe('More than one option may be picked'), options: z.array(z.object({ label: z.string(), description: z.string() })) })
  .meta({ id: 'ChatQuestion' })
export type Question = z.output<typeof Question>

export const Subagent = z
  .object({
    id: z.string().describe('Give it as subagent to read its own conversation'),
    name: z.string().describe('What it was asked to do, in a few words'),
    type: z.string().describe('The kind of agent, such as Explore'),
    state: z.enum(SubagentState),
    doing: z.string().describe('Its last tool call while it works, then the first line of its report'),
    startedAt: at,
    endedAt: at.describe('0 while it works'),
  })
  .meta({ id: 'ChatSubagent' })
export type Subagent = z.output<typeof Subagent>

export const Task = z.object({ id: z.string(), text: z.string(), state: z.enum(TaskState) }).meta({ id: 'ChatTask' })
export type Task = z.output<typeof Task>

export const ChatItem = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal(ItemKind.You), n, at, text: z.string(), command: z.string().describe('The skill or command it ran, such as /dominus:check, or empty'), images: z.int() }),
    z.object({ kind: z.literal(ItemKind.Agent), n, at, text: z.string().describe('Markdown') }),
    z.object({
      kind: z.literal(ItemKind.Tool),
      n,
      at,
      id: z.string(),
      name: z.string(),
      what: z.string().describe('What it works on, on one line'),
      input: z.string().describe('The whole command or prompt, where it has one'),
      about: z.string().describe('What the agent says a command is for'),
      state: z.enum(ToolState),
      note: z.string().describe('How it went, in a few words'),
      out: z.string().describe('Its output or patch, with the middle left out when it is long'),
      add: z.int(),
      del: z.int(),
      questions: z.array(Question).describe('What AskUserQuestion asked'),
      answers: z.array(z.string()).describe('The answer to each question, once given'),
      agent: Subagent.nullable().describe('The subagent it started, once it runs'),
    }),
    z.object({ kind: z.literal(ItemKind.Notice), n, at, text: z.string(), isBad: z.boolean() }),
  ])
  .meta({ id: 'ChatItem' })
export type ChatItem = z.output<typeof ChatItem>
