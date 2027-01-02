import * as z from 'zod'
import { type Api, RESULT, filled, from0, image } from '../../server/endpoint.ts'
import { EFFORTS, MODEL_IDS } from '../../settings/models.ts'
import { BackgroundCommand, ChatItem, Question, Subagent, Task } from './items.ts'

const MOST_CHARS = 100_000
const SwitchMode = { Default: 'default', AcceptEdits: 'acceptEdits', Auto: 'auto' } as const

const Command = z
  .object({
    name: z.string().describe('Without its /'),
    what: z.string().describe('What it does'),
    args: z.string().describe('A hint for what to write after it'),
    from: z.string().describe('The plugin it comes with, Claude for a built-in one, or empty for your own'),
    aliases: z.array(z.string()),
  })
  .meta({ id: 'ChatCommand' })
export type Command = z.output<typeof Command>

const CommandList = z.object({ commands: z.array(Command), isPartial: z.boolean().describe('Claude Code didn’t answer, so only the names of installed skills are here') })
export type CommandList = z.output<typeof CommandList>

const Ask = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('permission'),
      id: z.string().describe('This very prompt. Choosing takes it back, so a prompt that changed is never answered'),
      tool: z.string(),
      what: z.string().describe('What it wants to run, whole, or empty when only its terminal shows it'),
      about: z.string().describe('What the agent says it is for'),
      isScreen: z.boolean().describe('what is the prompt as its terminal shows it, not the command alone'),
      choices: z.array(z.object({ n: z.int(), label: z.string() })).describe('As the agent words them'),
    }),
    z.object({ kind: z.literal('question'), id: z.string(), prompt: z.string().describe('What the terminal shows of it now, for denies'), questions: z.array(Question) }),
    z.object({ kind: z.literal('terminal') }).describe('It waits for something only its terminal can show'),
  ])
  .meta({ id: 'ChatAsk' })
export type Ask = z.output<typeof Ask>

const tag = 'Chat'
const params = { agentId: 'The agent’s session id' }

export const CHAT_API = {
  'GET /v1/agents/{agentId}/chat': {
    id: 'getChat', scope: 'read', tag, params,
    dependsOn: ['chat/{agentId}'],
    summary: 'The conversation with its tool calls, and what changed in it since',
    query: z.object({
      since: z.string().optional().describe('The version of the page before. Only what changed since is sent, unless isWhole says otherwise'),
      before: from0.describe('The items before this one, for scrolling back'),
      subagent: z.string().optional().describe('The id of one of its subagents, to read that one’s conversation instead'),
    }),
    replies: {
      200: {
        says: 'The items, oldest first',
        schema: z.object({
          version: z.string(),
          isWhole: z.boolean().describe('The items take the place of all you have'),
          items: z.array(ChatItem),
          hasOlder: z.boolean().describe('There are items before the first one here. Read it when isWhole is true or before was given'),
          running: z.array(ChatItem).describe('Tool calls that began but are not in the conversation yet'),
          queued: z.array(z.object({ text: z.string(), images: z.int() })).describe('Messages that wait for the agent’s step to end'),
          undelivered: z.array(z.object({ n: z.int().describe('Where it was sent, as the n of an item'), text: z.string(), images: z.array(z.string()).describe('The paths of its images, in order') })).describe('Messages that waited when the agent’s process ended, so it never read them. One leaves once it is sent again'),
          problem: z.string().describe('Why the conversation can’t be read, or empty'),
          tasks: z.array(Task).describe('The agent’s own task list, in order. A new list takes the place of one that is all done'),
          agents: z.array(Subagent).describe('The subagents that work now, and the ones started since your last message'),
          commands: z.array(BackgroundCommand).describe('Commands and monitors that still run in the background'),
          mode: z.string().describe('The permission mode, such as auto, or empty when unknown'),
          model: z.string().describe('The name of the model in use, such as Opus 5.6, or empty when unknown'),
          effort: z.string().describe('The effort in use, such as high, or empty when unknown'),
          isWatched: z.boolean().describe('For the next 15 seconds, GET /v1/events?changes=true names this read as out of date whenever the conversation changes. Without changes=true it never does. Asking again starts them over. When false, only asking tells'),
        }),
      },
    },
    refuses: [404],
  },
  'POST /v1/agents/{agentId}/chat': {
    id: 'sendChat', scope: 'spawn', tag, params,
    summary: 'Send the agent a message, as if typed in its terminal',
    body: z.object({ text: z.string().max(MOST_CHARS).describe('May be empty when there are images'), images: z.array(image).optional(), denies: z.string().optional().describe('The id of the permission, or the prompt of the question, that the user sees and that this message turns down. Without it, an agent that asks something gets no message') }),
    replies: { 200: { says: 'How it went', schema: z.object({ isOk: z.boolean(), message: z.string(), isTyped: z.boolean().describe('It is typed in the terminal but not sent, so don’t send it again'), isMenu: z.boolean().describe('The command opened a menu that only the terminal shows') }) } },
    refuses: [404, 409],
  },
  'POST /v1/agents/{agentId}/chat/stop': {
    id: 'stopTurn', scope: 'act', tag, params,
    summary: 'Interrupt what the agent is doing now, as Esc does',
    description: 'Stopped before its first word, the agent hands your last message back. That message then leaves the conversation and the terminal, and comes in `unsent`',
    replies: { 200: { says: 'How it went', schema: z.object({ isOk: z.boolean(), message: z.string(), unsent: z.object({ text: z.string(), images: z.array(z.string()).describe('The paths of its images, in order') }).nullable().describe('The message it handed back, for you to send again or drop, or null') }) } },
    refuses: [404, 409],
  },
  'POST /v1/agents/{agentId}/chat/mode': {
    id: 'setChatMode', scope: 'approve', tag, params,
    summary: 'Switch the permission mode, as Shift+Tab does',
    description: 'Only for a Claude Code agent. Nothing is pressed while a menu is open',
    body: z.object({ mode: z.enum(SwitchMode) }),
    replies: { 200: RESULT },
    refuses: [404, 409],
  },
  'POST /v1/agents/{agentId}/chat/model': {
    id: 'setChatModel', scope: 'approve', tag, params,
    summary: 'Switch the model or the effort, for this session only',
    description: 'Only for a Claude Code agent. Uses its /model menu, and leaves the default for new sessions as it was',
    body: z.object({ model: z.enum(MODEL_IDS).optional(), effort: z.enum(EFFORTS).optional() }),
    replies: { 200: RESULT },
    refuses: [404, 409],
  },
  'GET /v1/agents/{agentId}/chat/ask': {
    id: 'getChatAsk', scope: 'read', tag, params,
    dependsOn: [],
    summary: 'The permission prompt or question the agent waits on',
    replies: { 200: { says: 'What it asks, or null when it asks nothing', schema: z.object({ ask: Ask.nullable() }) } },
    refuses: [404],
  },
  'GET /v1/agents/{agentId}/chat/limit': {
    id: 'getChatLimit', scope: 'read', tag, params,
    dependsOn: [],
    summary: 'The auto-continue notice the terminal shows after a usage limit',
    replies: { 200: { says: 'What the terminal shows, or null when it is not waiting to continue', schema: z.object({ continuing: z.string().nullable() }) } },
    refuses: [404],
  },
  'POST /v1/agents/{agentId}/chat/choose': {
    id: 'chooseInChat', scope: 'approve', tag, params,
    summary: 'Pick one of the choices of a permission prompt',
    body: z.object({ id: filled.describe('The id of the ask. When the terminal shows another prompt by now, nothing is pressed: 200 with isOk false'), n: z.int().min(1).max(9) }),
    replies: { 200: RESULT },
    refuses: [404, 409],
  },
  'POST /v1/agents/{agentId}/chat/answers': {
    id: 'answerInChat', scope: 'spawn', tag, params,
    summary: 'Answer the questions the agent asked',
    body: z.object({
      id: filled.describe('The id of the ask'),
      answers: z.array(z.object({ picks: z.array(z.int().min(0)).describe('The options picked, from 0'), other: z.string().max(4000).describe('An answer of your own, or empty') })).min(1),
    }),
    replies: { 200: RESULT },
    refuses: [404, 409],
  },
  'GET /v1/agents/{agentId}/commands': {
    id: 'listCommands', scope: 'read', tag, params,
    dependsOn: [],
    summary: 'The skills and commands that / offers in the agent’s folder',
    replies: { 200: { says: 'The commands, in the agent’s own order', schema: CommandList } },
    refuses: [404],
  },
} as const satisfies Api
