import * as z from 'zod'
import { type Api, filled } from '../../server/endpoint.ts'
import { Scope } from '../../server/shared.ts'

const AutomationApp = z.enum(['jira', 'github', 'gitlab', 'sessions']).meta({ id: 'AutomationApp' })

export const AutomationRule = z.object({
  id: z.string().regex(/^[\w@:.[\]/-]{1,200}$/).describe('Yours to choose for a new rule, once per event'),
  app: AutomationApp,
  event: z.string(),
  which: z.string().describe("What it's for: one of the event's choices, `@name` for a person, `host/owner/repo`, a Jira column's id, or `rest` for the last row").meta({ example: '@alice' }),
  act: z.string().meta({ example: 'fix' }),
  opt: z.string().describe("The action's option, when it has any").optional(),
  scope: Scope.optional(),
  env: z.string().describe('The environment a worker or a reviewer that tests uses, by id').optional(),
  gate: z.enum(['ask', 'agent', 'auto']).describe('Before it goes out: ask you, let the agent decide, or go at once. Only on an action that sends something').optional(),
  isOn: z.boolean().describe('Always true on an event with a last row (`rest`), where off is an action'),
  board: z.string().describe("A Jira column's board").optional(),
}).meta({ id: 'AutomationRule' })
export type AutomationRule = z.output<typeof AutomationRule>

const AutomationChoice = z.object({ value: z.string(), label: z.string() }).meta({ id: 'AutomationChoice' })

export const AutomationTopic = z.object({
  id: z.string().meta({ example: 'opened-monitor' }),
  event: z.string(),
  name: z.string(),
  about: z.string(),
  pick: z.enum(['fixed', 'people', 'repos', 'columns']).describe('What has settings of its own'),
  which: z.string().describe('The one `which` its rule has when `pick` is `fixed`, else empty'),
  act: z.string().describe("The action a rule gets when it's turned on"),
  off: z.string().nullable().describe("The action that means off, where a rule can't just be switched off"),
  first: z.object({ value: z.string(), label: z.string() }).nullable().describe("The row that's always first"),
  last: z.object({ value: z.string(), alone: z.string(), others: z.string() }).nullable().describe("The row that's always last, for everyone or every repo without a rule of its own, with its name alone and after others"),
  fields: z.array(z.object({
    id: z.string(),
    name: z.string(),
    of: z.enum(['act', 'opt', 'scope', 'env']).describe('The part of the rule that holds it'),
    start: z.string().describe('What a new rule has'),
    options: z.array(AutomationChoice),
  })),
  answers: z.array(z.object({ value: z.enum(['off', 'ask', 'agent', 'auto']), label: z.string(), about: z.string() })).describe("What can be said before it goes out: off, or the rule's gate. Empty when it's only on or off"),
}).describe("One thing Dominus can do on its own, as the Automations screen lists it. Its rules are those of `event` with this `act` and `which`, or all of the event's when `off` is set or `last` is `rest`").meta({ id: 'AutomationTopic' })
export type AutomationTopic = z.output<typeof AutomationTopic>

const AutomationPeople = z.object({ github: z.array(z.object({ name: z.string(), isBot: z.boolean() })), gitlab: z.array(z.object({ name: z.string(), isBot: z.boolean() })) }).describe('People a rule can name without a new check').meta({ id: 'AutomationPeople' })

export const Automations = z.object({
  apps: z.array(z.object({
    id: AutomationApp,
    name: z.string(),
    where: z.array(z.string()).describe('The hosts it reads or the Jira board; empty when there is none'),
    groups: z.array(z.object({ name: z.string(), topics: z.array(AutomationTopic) })),
  })),
  rules: z.array(AutomationRule),
  savedAt: z.number().describe('When the settings file last changed, in ms: of two answers, the later one holds'),
  board: z.object({ id: z.string(), name: z.string(), columns: z.array(z.object({ id: z.string(), name: z.string() })) }).nullable(),
  people: AutomationPeople,
  repos: z.object({ github: z.array(z.string()), gitlab: z.array(z.string()) }).describe('The repos you have PRs or clones in, as host/owner/repo'),
}).meta({ id: 'Automations' })
export type Automations = z.output<typeof Automations>

const tag = 'Automations'

export const AUTOMATION_API = {
  'GET /v1/automations': {
    id: 'getAutomations', scope: 'read', tag,
    dependsOn: ['settings', 'environments', 'automations'],
    summary: 'Everything Dominus can do on its own, your rules for it, and what a rule can name',
    replies: { 200: { says: 'The automations', schema: Automations } },
  },
  'PUT /v1/automations/{app}/{event}': {
    id: 'setAutomationRules', scope: 'admin', tag,
    summary: 'Set the rules of one event',
    description: "Replaces this event's rules, in order, and leaves the others. A rule that doesn't fit its event is refused (422), and then nothing is saved. An event with a last row (`rest`) always keeps one, put back when it's left out. A person must have been checked first (see `checkPerson`), or be in a rule or on one of your PRs already. A Jira column must be on the picked board, whose rules alone are replaced; with no board read it's refused (409).",
    body: z.object({ rules: z.array(AutomationRule) }),
    replies: { 200: { says: 'The automations after the change', schema: Automations } },
    refuses: [404, 409],
  },
  'POST /v1/automations/people': {
    id: 'checkPerson', scope: 'admin', tag,
    summary: 'Check a username, so a rule can name it',
    description: 'Asks GitHub or GitLab whether the user exists and saves the name as they spell it. A name saved before, or seen on one of your PRs, is answered without asking, so each is looked up once.',
    body: z.object({ app: z.enum(['github', 'gitlab']), name: filled.meta({ example: 'renovate[bot]' }) }),
    replies: {
      200: { says: 'What the app said', schema: z.object({
        status: z.enum(['found', 'missing', 'unchecked', 'off', 'invalid']).describe('missing: no such user. unchecked: the app could not be reached. off: no host is on in Settings. invalid: not a name it allows. Only found saves it'),
        name: z.string().describe('With found, the name as the app spells it').optional(),
        isBot: z.boolean().optional(),
        bot: z.string().describe('With missing, a bot by that name, as renovate[bot] for renovate').optional(),
        message: z.string(),
      }) },
    },
  },
} as const satisfies Api
