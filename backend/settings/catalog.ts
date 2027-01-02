import { AgentView } from './agent-view.ts'
import { ChatText } from './chat-text.ts'
import { EDITORS, EDITOR_IDS, TERMINALS, TERMINAL_IDS } from './apps.ts'
import { MERGES, Merge } from '../core/prompts/merge.ts'
import { Effort, FILER_MODELS, MODEL_IDS, ModelId } from './models.ts'
import { LoginId, PickerId, type Section, SectionGroup, type SectionRow, type SectionWords, T, bool, choice, data, define, file, flags, head, hosts, isSetting, list, login, number, order, picker, prompt, skill, textRow } from './rows.ts'
import { type Person, type Rule, SEEDS, isPeople, isRules, peopleOf, rulesOf } from './automations.ts'
import { HUB_PLUGIN, WORK_SKILL } from '../core/hub-skills.ts'
import { HOME, PAGES } from './pages.ts'
import { PIPE_FROM, PIPE_FROM_DEFAULT } from './pipe-from.ts'
import { PromptFile } from './prompts.ts'
import { TerminalChoice } from './terminal.ts'
import { TERMINAL_TEXT } from './terminal-size.ts'
import { REPLACEMENT, STANDARD_WORDS } from './dictation.ts'
import { SCOPES, Scope } from '../core/scope.ts'

export const ModelChoice = { Default: 'default', ...ModelId } as const
export type ModelChoice = (typeof ModelChoice)[keyof typeof ModelChoice]
const MODEL: readonly ModelChoice[] = Object.values(ModelChoice)
export const Mode = { Default: 'default', Auto: 'auto', AcceptEdits: 'acceptEdits', Plan: 'plan' } as const
type Mode = (typeof Mode)[keyof typeof Mode]
const MODE: readonly Mode[] = Object.values(Mode)
export const EffortChoice = { Default: 'default', ...Effort } as const
export type EffortChoice = (typeof EffortChoice)[keyof typeof EffortChoice]
export const EFFORT: readonly EffortChoice[] = Object.values(EffortChoice)
const AGENT_VIEWS: readonly AgentView[] = Object.values(AgentView)
const CHAT_TEXTS: readonly ChatText[] = Object.values(ChatText)
const CodeColor = { Dominus: 'dominus', GithubDark: 'github-dark', GithubDarkDimmed: 'github-dark-dimmed', OneDark: 'one-dark', VsDark: 'vs-dark', Monokai: 'monokai', Dracula: 'dracula', Nord: 'nord', TokyoNight: 'tokyo-night', GruvboxDark: 'gruvbox-dark', SolarizedDark: 'solarized-dark' } as const
type CodeColor = (typeof CodeColor)[keyof typeof CodeColor]
const CODE_COLORS: readonly CodeColor[] = Object.values(CodeColor)
const agent = <P extends string>(prefix: P, model: ModelId) => [
  choice(`${prefix}.model`, MODEL, model),
  choice(`${prefix}.mode`, MODE, Mode.Auto),
  choice(`${prefix}.effort`, EFFORT, EffortChoice.Medium),
]
const WATCH = ['pipeline', 'comments', 'rebase', 'ping']
export const Until = { Merged: 'merged', Pipeline: 'pipeline', Hours8: '8h', Hours24: '24h' } as const
export type Until = (typeof Until)[keyof typeof Until]
const UNTIL: readonly Until[] = Object.values(Until)
const PROJECT = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?(\/[\w.-]+){2,}$/i
const REF = /^(default branch|[\w./*+-]+)$/
const CONTEXT = /^[^\s,-][^\s,]{0,200}$/
const DIGITS = /^\d{1,12}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const FIELD_DEFAULT = /^(customfield_\d{1,12}|[a-zA-Z]{1,60})=[\w-]{1,64}(\/[\w-]{1,64})?$/
const CLOUD_ID = /^[\w-]{8,64}$/

const DEFINED = [
  define('general', SectionGroup.App, [
    head('startup'),
    choice('general.coder', [['claude', 'Claude'], ['antigravity', 'AGY']] as const, 'claude'),
    choice('general.homePage', PAGES.map(p => [p.id, p.label] as const), HOME),
    bool('general.tray', true),
    head('folders'),
    file('general.folder', { dir: true }),
    head('appearance'),
    choice('general.agentView', AGENT_VIEWS, AgentView.Terminal),
    choice('general.chatTextSize', CHAT_TEXTS, ChatText.Default),
    choice('general.codeColors', CODE_COLORS, CodeColor.Dominus),
    number('general.terminalTextSize', TERMINAL_TEXT.start, { min: TERMINAL_TEXT.min, max: TERMINAL_TEXT.max }),
  ]),
  define('editor', SectionGroup.App, [
    head('opening'),
    choice('editor.app', [...EDITOR_IDS.map(id => [id, EDITORS[id].name] as const), 'other'], 'code'),
    textRow('editor.command'),
    choice('editor.window', ['default', 'new', 'reuse'], 'default'),
  ]),
  define('terminal', SectionGroup.App, [
    head('showing'),
    choice('terminal.app', [TerminalChoice.Auto, ...TERMINAL_IDS.map(id => [id, TERMINALS[id].name] as const), TerminalChoice.Other], TerminalChoice.Auto),
    file('terminal.path', { exec: true }),
    textRow('terminal.args', { def: '-e' }),
  ]),
  define('hub', SectionGroup.App, [
    head('lanes'),
    choice('hub.doneUntil', ['reviewed', 'opened'], 'reviewed'),
    bool('hub.limitGroups', false),
    number('hub.groupMax', 3, { min: 1, max: 50, when: 'hub.limitGroups' }),
    head('load'),
    bool('hub.limitLoad', false),
    head('stopping'),
    bool('hub.askStopAgent', true),
    head('stopped'),
    bool('hub.restartStopped', false),
    head('diagrams'),
    bool('diagrams.removeOnClose', false),
    head('work'),
    skill('agents.skill', `${HUB_PLUGIN}:${WORK_SKILL}`),
    head('everyAgent'),
    prompt(PromptFile.General),
  ]),
  define('dictation', SectionGroup.App, [
    head('speaking'),
    bool('dictation.on', false),
    picker(PickerId.SpeechModel),
    head('replacing'),
    bool('dictation.replaceWords', false),
    list('dictation.words', STANDARD_WORDS, { item: REPLACEMENT, max: 200, when: 'dictation.replaceWords' }),
  ]),
  define('github', SectionGroup.Integrations, [
    head('reading'),
    bool('monitors.github', true),
    hosts('monitors.githubHosts', LoginId.Gh, ['github.com'], 'monitors.github'),
    number('monitors.githubPoll', 60, { min: 30, max: 3600, step: 15, when: 'monitors.github' }),
    head('login'),
    login(LoginId.Gh, 'monitors.github'),
  ]),
  define('gitlab', SectionGroup.Integrations, [
    head('reading'),
    bool('monitors.gitlab', false),
    hosts('monitors.gitlabHosts', LoginId.Glab, ['gitlab.com'], 'monitors.gitlab'),
    number('monitors.gitlabPoll', 120, { min: 30, max: 3600, step: 15, when: 'monitors.gitlab' }),
    head('login'),
    login(LoginId.Glab, 'monitors.gitlab'),
  ]),
  define('jira', SectionGroup.Integrations, [
    head('login'),
    login(LoginId.Jira),
    head('board'),
    picker(PickerId.Board),
    textRow('jira.board', { item: DIGITS, hidden: true }),
    textRow('jira.boardName', { max: 200, hidden: true }),
    textRow('jira.teamId', { item: UUID }),
    list('jira.fieldDefaults', [], { item: FIELD_DEFAULT, max: 40 }),
    textRow('jira.cloudId', { item: CLOUD_ID }),
    bool('tickets.showDone', false),
  ]),
  define('newAgent', SectionGroup.Agents, [
    head('task'),
    ...agent('newAgent.task', ModelChoice.Opus),
    choice('newAgent.task.branch', ['worktree', 'current'], 'worktree'),
    choice('newAgent.task.merge', MERGES, Merge.Pr),
    bool('worktree.fetch', true),
    prompt(PromptFile.Task),
    head('folders'),
    number('newAgent.recent', 8, { min: 1, max: 8 }),
    choice('newAgent.rankBy', ['frecency', 'recent'], 'frecency'),
    bool('newAgent.gitOnly', true),
  ]),
  define('todo', SectionGroup.Agents, [
    head('handOff'),
    choice('todo.handoff.model', MODEL_IDS, ModelChoice.Opus),
    choice('todo.handoff.mode', MODE, Mode.Auto),
    choice('todo.handoff.effort', EFFORT, EffortChoice.Medium),
    choice('todo.handoff.branch', ['worktree', 'branch'], 'worktree'),
    choice('todo.handoff.merge', MERGES, Merge.Pr),
    prompt(PromptFile.TodoHandoff),
    head('filing'),
    choice('todo.filing.model', FILER_MODELS, ModelChoice.Haiku),
    choice('todo.filing.effort', ['low', 'medium', 'high'], EffortChoice.Medium),
    number('todo.filing.limit', 3, { min: 1, max: 10 }),
    head('list'),
    number('todo.keepDone', 7, { min: 1, max: 60 }),
  ]),
  define('tickets', SectionGroup.Agents, [
    head('agents'),
    file('tickets.folder', { dir: true }),
    bool('tickets.findRepo', true),
    head('repoFinder'),
    choice('locate.model', MODEL_IDS, ModelChoice.Haiku),
    choice('locate.effort', EFFORT, EffortChoice.Low),
    number('locate.timeoutSecs', 90, { min: 15, max: 300, step: 15 }),
    number('locate.depth', 3, { min: 1, max: 5 }),
    head('worker'),
    choice('tickets.handoff.model', MODEL_IDS, ModelChoice.Opus),
    choice('tickets.handoff.mode', MODE, Mode.Auto),
    choice('tickets.handoff.effort', EFFORT, EffortChoice.Medium),
    prompt(PromptFile.Ticket),
    head('reviewer'),
    choice('tickets.review.model', MODEL_IDS, ModelChoice.Opus),
    choice('tickets.review.mode', MODE, Mode.Auto),
    choice('tickets.review.effort', EFFORT, EffortChoice.High),
    choice('tickets.review.scope', SCOPES, Scope.Both),
    choice('tickets.review.proof', ['jira', 'pr', 'both'], 'jira'),
    skill('tickets.review.skill', `${HUB_PLUGIN}:check`),
    prompt(PromptFile.Review),
    head('writer'),
    choice('tickets.write.model', MODEL_IDS, ModelChoice.Sonnet),
    choice('tickets.write.effort', EFFORT, EffortChoice.Medium),
    skill('tickets.write.skill', `${HUB_PLUGIN}:ticket-write`),
  ]),
  define('environments', SectionGroup.Agents, [picker(PickerId.Environments)]),
  define('monitors', SectionGroup.Monitors, [
    head('running'),
    number('hub.endedFor', 5, { min: 1, max: 60 }),
    number('hub.maxEvents', 50, { min: 5, max: 200, step: 5 }),
    bool('hub.askStopMonitor', true),
  ]),
  define('prs', SectionGroup.Monitors, [
    head('prs'),
    flags('monitors.watch', WATCH, ['pipeline', 'comments', 'rebase']),
    choice('monitors.until', UNTIL, Until.Merged),
    head('agent'),
    choice('newAgent.pr.model', MODEL, ModelChoice.Sonnet),
    choice('newAgent.pr.effort', EFFORT, EffortChoice.Medium),
    choice('newAgent.pr.mode', MODE, Mode.Auto),
    head('watcher'),
    number('prBabysit.interval', 60, { min: 15, max: 600, step: 15 }),
    number('prBabysit.stuckAfter', 30, { min: 5, max: 240, step: 5 }),
    number('prBabysit.errorAfter', 5, { min: 1, max: 20 }),
    bool('prBabysit.notifyStage', false),
  ]),
  define('pipelines', SectionGroup.Monitors, [
    head('pipelines'),
    flags('monitors.pipelines.show', PIPE_FROM, [...PIPE_FROM_DEFAULT]),
    list('monitors.pipelines.projects', [], { item: PROJECT, max: 20 }),
    list('monitors.pipelines.refs', ['default branch', 'v*'], { item: REF }),
    number('monitors.pipelines.keepMins', 5, { min: 1, max: 43200, none: true }),
    bool('monitors.pipelines.runManual', false),
    head('agent'),
    choice('monitors.pipelines.model', MODEL, ModelChoice.Haiku),
    choice('monitors.pipelines.effort', EFFORT, EffortChoice.Low),
  ]),
  define('logs', SectionGroup.Monitors, [
    head('reading'),
    file('monitors.logs.kubeconfig'),
    list('logs.contexts', [], { item: CONTEXT, max: 40 }),
    head('chat'),
    prompt(PromptFile.Logs),
    head('watchers'),
    number('logs.maxWatchers', 10, { min: 1, max: 50 }),
    choice('newAgent.logs.model', MODEL, ModelChoice.Haiku),
    choice('newAgent.logs.effort', EFFORT, EffortChoice.Low),
    head('watcher'),
    number('logger.dedup', 120, { min: 0, max: 3600, step: 30 }),
    number('logger.floodLimit', 25, { min: 5, max: 200, step: 5 }),
    number('logger.traceLines', 15, { min: 0, max: 100, step: 5 }),
    number('logger.lineChars', 0, { min: 80, max: 2000, step: 40, none: true }),
  ]),
  define('approvals', SectionGroup.Monitors, [
    head('list'),
    order('approvals.groupBy', ['mr', 'ticket', 'branch']),
    head('review'),
    bool('approvals.requireViewed', true),
    bool('approvals.flags', false),
    prompt(PromptFile.Flags, 'approvals.flags'),
    head('notes'),
    number('tray.noteMins', 30, { min: 1, max: 10080 }),
  ]),
]

const isBool = (v: unknown): v is boolean => typeof v === 'boolean'
const DATA = [data<'api.sendChanges', boolean>('api.sendChanges', true, isBool, v => v !== false), data<'automations', readonly Rule[]>('automations', SEEDS, isRules, rulesOf), data<'automations.people', readonly Person[]>('automations.people', [], isPeople, peopleOf)]

type Defined = (typeof DEFINED)[number]['rows'][number]
type Shown = Extract<Defined, { key: string }>
export type SettingRow = Shown | (typeof DATA)[number]
export type SettingKey = SettingRow['key']
export type RowOf<K extends SettingKey> = Extract<SettingRow, { key: K }>
export type Settings = { readonly [K in SettingKey]: RowOf<K>['default'] }

export const ROWS: SettingRow[] = [...DEFINED.flatMap(s => s.rows.filter(isSetting)), ...DATA]
export const BY_KEY = new Map<string, SettingRow>(ROWS.map(r => [r.key, r]))

export function row<K extends SettingKey>(key: K): RowOf<K>
export function row(key: string): SettingRow | undefined
export function row(key: string): SettingRow | undefined {
  return BY_KEY.get(key)
}

function section(id: string, group: SectionGroup, defs: readonly Defined[]): Section {
  const w = T.sections?.[id] ?? {}
  return { id, group: T.groups?.[group] ?? group, name: w.name ?? id, where: w.where ?? '', rows: defs.map(d => sectionRow(d, w)) }
}

function sectionRow(d: Defined, w: SectionWords): SectionRow {
  if ('head' in d) {
    const h = w.heads?.[d.head]
    return typeof h === 'object' ? { head: h.name, ...(h.sub ? { sub: h.sub } : {}) } : { head: h ?? d.head }
  }
  if ('loginId' in d) return { login: d.loginId, label: w.login?.[d.loginId]?.label ?? d.loginId, sub: w.login?.[d.loginId]?.sub ?? '', ...(d.when ? { when: d.when } : {}) }
  if ('pickerId' in d) return { picker: d.pickerId, label: w.pickers?.[d.pickerId]?.label ?? d.pickerId, sub: w.pickers?.[d.pickerId]?.sub ?? '' }
  return d
}

export const SECTIONS: Section[] = DEFINED.map(s => section(s.id, s.group, s.rows))
