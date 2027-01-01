import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, filled } from '../../server/endpoint.ts'

export const Environment = z.object({
  id: z.string(),
  name: z.string().max(40).describe('The nickname shown when an agent is started on it, and the name an agent is told in its chat'),
  instructions: z.string().max(4000).describe('Given to every agent that uses it'),
  variables: z.array(z.object({
    name: z.string(),
    isSecret: z.boolean().describe("A secret's value is never returned"),
    value: z.string().describe("Only for a variable that isn't secret").optional(),
  })),
}).meta({ id: 'Environment' })
export type Environment = z.output<typeof Environment>

export const Environments = z.object({
  environments: z.array(Environment),
  store: z.enum(['keyring', 'file']).describe('Where the secrets are kept: the system keyring, or a private file when there is none or some were saved before it'),
  hasKeyring: z.boolean().describe('Whether dominusd can reach a system keyring (secret-tool)'),
}).meta({ id: 'Environments' })
export type Environments = z.output<typeof Environments>

export const EnvironmentInput = z.object({
  name: filled.meta({ maxLength: 40 }),
  instructions: z.string().meta({ maxLength: 4000 }).default(''),
  variables: z.array(z.object({
    name: z.string(),
    isSecret: z.boolean().default(false),
    value: z.string().describe('Left out to keep a secret as it is').optional(),
    from: z.string().describe("The variable's name before, when it was renamed").optional(),
  })).meta({ maxItems: 50 }),
}).meta({ id: 'EnvironmentInput' })
export type EnvironmentInput = z.output<typeof EnvironmentInput>

export const Login = z.object({
  cli: z.enum(['gh', 'glab']),
  host: z.string(),
  state: z.enum(['checking', 'in', 'out', 'missing', 'failed']).describe("in: logged in; out: not logged in or refused; missing: the CLI isn't installed; failed: the check itself failed"),
  account: z.string().describe('The account the CLI says it is logged in as, or empty'),
  source: z.enum(['keyring', 'file', 'env']).nullable().describe('Where the CLI read the token from; env means an exported variable wins over the keyring'),
  envVar: z.string().describe('The exported variable the token came from, when source is env'),
  missingScopes: z.array(z.string()).describe('Classic token scopes Monitors needs that the token lacks'),
  err: z.string().describe("The CLI's reason when not logged in"),
  at: z.number().describe('When it was last checked, in ms since the epoch; 0 for never'),
  argv: z.array(z.string()).describe('The command that logs the CLI in to this host'),
  command: z.string().describe('argv as one line, to show or copy'),
  scopesArgv: z.array(z.string()).describe('The command that adds missingScopes to the gh token, or empty'),
  install: z.string().describe('Where to install the CLI from'),
  isEnterprise: z.boolean().describe('A GitHub host other than github.com, which needs a login of its own'),
}).meta({ id: 'Login' })
export type Login = z.output<typeof Login>

const Choice = z.object({ value: z.string(), label: z.string() })

export const SettingsRow = z.looseObject({
  key: z.string().optional(),
  type: z.enum(['choice', 'number', 'bool', 'flags', 'order', 'file', 'hosts', 'list', 'text', 'skill']).optional(),
  label: z.string().optional(),
  sub: z.string().optional(),
  note: z.string().optional(),
  default: z.unknown().optional(),
  value: z.unknown().optional(),
  choices: z.array(Choice).optional(),
  look: z.enum(['radio', 'menu']).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
  none: z.boolean().optional(),
  when: z.string().optional(),
  dir: z.boolean().optional(),
  exec: z.boolean().optional(),
  empty: z.string().optional(),
  cli: z.enum(['gh', 'glab']).optional(),
  item: z.string().describe('The pattern each item must match').optional(),
  keep: z.array(z.string()).optional(),
  warn: z.string().optional(),
  hidden: z.boolean().optional(),
  head: z.string().optional(),
  prompt: z.string().optional(),
  login: z.enum(['jira', 'gh', 'glab']).optional(),
  picker: z.enum(['board', 'environments', 'speechModel']).optional(),
}).meta({ id: 'SettingsRow' })
export type SettingsRow = z.output<typeof SettingsRow>

const Settings = z.object({
  sections: z.array(z.object({
    id: z.string(),
    name: z.string(),
    where: z.string(),
    group: z.string().describe('The group the section is listed under (App, Agents, Monitors)').optional(),
    rows: z.array(SettingsRow).describe("A setting (key, type, label, sub, default, value, and its type's own fields: choices, min/max/step/unit…), or a line shown with them: a heading, a prompt file or an environment variable. A hosts or number row's `when` names the on/off setting that must be on for it to show."),
  })),
}).meta({ id: 'Settings' })

const Prompt = z.object({
  id: z.enum(['general', 'flags', 'task', 'todo-handoff', 'ticket', 'review', 'logs']),
  path: z.string(),
  body: z.string(),
  default: z.string(),
  custom: z.boolean().describe('The file exists, so this text replaces the default'),
}).meta({ id: 'Prompt' })

export const SETTINGS_API = {
  'GET /v1/environments': {
    id: 'listEnvironments', scope: 'read', tag: 'Tickets',
    dependsOn: ['environments'],
    summary: 'The environments an agent can use, without their secrets',
    replies: { 200: { says: 'The environments, in the order they were added', schema: Environments } },
  },
  'POST /v1/environments': {
    id: 'addEnvironment', scope: 'admin', tag: 'Tickets',
    summary: 'Add an environment',
    body: EnvironmentInput,
    replies: { 201: { says: 'The environment, without its secrets', schema: Environment } },
  },
  'POST /v1/environments/use': {
    id: 'useEnvironment', scope: 'propose', tag: 'Tickets',
    summary: 'Point the calling agent at an environment, by the name the user gave',
    description: "Only the MCP server's token, which names an agent, can call this. The agent's `dominus-env` command and its Playwright tools then use this environment in place of any it had. Its browser is closed, so Playwright starts again with the new secrets. No secret is in the answer: `instructions` holds the plain values, the secrets' names and how to use them. An unknown name is a 404 that lists the names there are. A secret that can't be read is refused (409).",
    body: z.object({ name: filled.describe("The environment's nickname, in any case").meta({ example: 'QA' }) }),
    replies: { 200: { says: 'The agent uses it now', schema: z.object({ instructions: z.string().describe('How the agent uses the environment') }) } },
    refuses: [404, 409],
  },
  'PUT /v1/environments/{environmentId}': {
    id: 'saveEnvironment', scope: 'admin', tag: 'Tickets',
    summary: 'Replace an environment',
    description: 'The whole environment is sent. A secret sent without a value keeps the one it has, and from names the variable it was called before. A variable left out is removed, its secret too. An agent already using it keeps the values it started with.',
    body: EnvironmentInput,
    replies: { 200: { says: 'The environment after the change', schema: Environment } },
    refuses: [404],
  },
  'DELETE /v1/environments/{environmentId}': {
    id: 'removeEnvironment', scope: 'admin', tag: 'Tickets',
    summary: 'Remove an environment and its secrets',
    replies: { 204: { says: 'Removed' } },
    refuses: [404],
  },
  'GET /v1/logins': {
    id: 'listLogins', scope: 'read', tag: 'Forge',
    dependsOn: ['logins', 'settings'],
    summary: 'Whether gh and glab are logged in to each host Settings › GitHub and GitLab list',
    description: 'One entry per host of a forge that is switched on, as dominusd last checked it with `gh auth status` or `glab auth status`. A host not checked yet, or last checked over 10 minutes ago, is checked now and reads checking until that ends. No token is read or returned.',
    replies: { 200: { says: 'The logins', schema: z.object({ logins: z.array(Login) }) } },
  },
  'POST /v1/logins/check': {
    id: 'checkLogins', scope: 'act', tag: 'Forge',
    summary: 'Check the gh or glab login of one host again, or of every host',
    query: z.object({ cli: z.enum(['gh', 'glab']).optional().describe('gh or glab; name it with host, or neither for every host'), host: z.string().regex(/^[A-Za-z0-9.-]+(:\d{1,5})?$/, { error: 'host is a hostname' }).optional() }),
    replies: { 200: RESULT, 202: ACCEPTED },
  },
  'GET /v1/settings': {
    id: 'getSettings', scope: 'read', tag: 'Settings',
    dependsOn: ['settings'],
    summary: 'Every setting by section, with its value, as Settings shows them',
    replies: { 200: { says: 'The settings', schema: Settings } },
  },
  'PATCH /v1/settings': {
    id: 'changeSettings', scope: 'admin', tag: 'Settings',
    summary: 'Change settings by key; every value is checked before any is saved',
    description: 'A keybind that another key holds, counting the others in the same change, is refused (409). A terminal path (terminal.path) must be an executable file. A change refused (409, 422) saves nothing.',
    body: z.record(z.string(), z.unknown()).meta({ example: { 'newAgent.task.model':'sonnet' } }),
    replies: { 200: { says: 'The settings after the change', schema: Settings } },
  },
  'DELETE /v1/settings': {
    id: 'resetSettings', scope: 'admin', tag: 'Settings',
    summary: 'Put every setting back to its default',
    description: 'Your instructions (the prompt files) and the rules in Automations are kept.',
    replies: { 200: { says: 'The settings after the reset', schema: Settings } },
  },
  'GET /v1/terminal': {
    id: 'getTerminal', scope: 'read', tag: 'Settings',
    dependsOn: ['settings'],
    summary: 'The terminal Show in terminal opens an agent in, as Settings chose it',
    replies: {
      200: { says: 'The terminal', schema: z.object({
        choice: z.enum(['auto', 'ghostty', 'konsole', 'gnome-terminal', 'kitty', 'alacritty', 'wezterm', 'foot', 'xfce4-terminal', 'terminator', 'xterm', 'other']),
        name: z.string().describe("The terminal's name, as the Show in terminal button's tooltip reads it"),
        problem: z.string().nullable().describe("Why it can't start: not on PATH, a path missing or not executable, or none set"),
      }) },
    },
  },
  'GET /v1/prompts': {
    id: 'listPrompts', scope: 'read', tag: 'Settings',
    dependsOn: ['prompts'],
    summary: 'Your instructions each kind of agent gets, from ~/.config/dominus/prompts',
    replies: { 200: { says: 'The prompt files', schema: z.object({ prompts: z.array(Prompt) }) } },
  },
  'PUT /v1/prompts/{promptId}': {
    id: 'savePrompt', scope: 'admin', tag: 'Settings',
    summary: 'Save one prompt file; text equal to the default removes the file',
    body: z.object({ body: z.string() }),
    replies: { 200: { says: 'Saved', schema: Prompt } },
    refuses: [404],
  },
  'DELETE /v1/prompts/{promptId}': {
    id: 'resetPrompt', scope: 'admin', tag: 'Settings',
    summary: 'Put one prompt back to its default by removing its file',
    replies: { 200: { says: 'Reset', schema: Prompt } },
    refuses: [404],
  },
} as const satisfies Api
