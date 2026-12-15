import { EDITORS, EDITOR_IDS } from './apps.ts'
import { MERGES } from '../core/prompts/merge.ts'
import { EFFORTS, FILER_MODELS, MODEL_IDS, type ModelId } from './models.ts'
import { type Section, type SectionGroup, type SectionRow, type SectionWords, T, bool, choice, define, file, fixed, flags, head, hosts, isSetting, list, login, number, order, picker, prompt, rules, skill, textRow } from './rows.ts'
import { HUB_PLUGIN } from '../core/hub-skills.ts'

export const MODEL = ['default', ...MODEL_IDS] as const
export const MODE = ['default', 'auto', 'acceptEdits', 'plan'] as const
export const EFFORT = ['default', ...EFFORTS] as const
const ASK_AGENT = ['ask', 'agent', 'auto'] as const
const REBASE = ['off', 'ask', 'agent', 'auto'] as const
export const CODE_COLORS = ['dominus', 'github-dark', 'github-dark-dimmed', 'one-dark', 'vs-dark', 'monokai', 'dracula', 'nord', 'tokyo-night', 'gruvbox-dark', 'solarized-dark'] as const
const agent = <P extends string>(prefix: P, model: ModelId) => [
  choice(`${prefix}.model`, MODEL, model),
  choice(`${prefix}.mode`, MODE, 'auto'),
  choice(`${prefix}.effort`, EFFORT, 'medium'),
]
const WATCH = ['pipeline', 'comments', 'rebase', 'ping']
const UNTIL = ['merged', 'pipeline', '8h', '24h'] as const
const PROJECT = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?(\/[\w.-]+){2,}$/i
const REF = /^(default branch|[\w./*+-]+)$/
const ENV = /^[\w.-]+$/
const DIGITS = /^\d{1,12}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SPRINT_TEAM = /^customfield_\d{1,12}=[\w-]{1,64}$/
const CLOUD_ID = /^[\w-]{8,64}$/
export const RULE_ACTIONS = ['fix', 'ask', 'reply', 'ignore'] as const
const FORGE_USER = /^[a-z0-9_][\w.-]{0,254}(\[bot\])?$/i

const DEFINED = [
  define('general', 'app', [
    head('folders'),
    file('general.folder', { dir: true }),
    head('sandbox'),
    choice('sandbox.agents', ['each', 'all', 'none'], 'each'),
    bool('sandbox.localSockets', false),
    head('appearance'),
    choice('general.codeColors', CODE_COLORS, 'dominus'),
  ]),
  define('editor', 'app', [
    head('opening'),
    choice('editor.app', [...EDITOR_IDS.map(id => [id, EDITORS[id].name] as const), 'other'], 'code'),
    textRow('editor.command'),
    choice('editor.window', ['default', 'new', 'reuse'], 'default'),
  ]),
  define('terminal', 'app', [
    head('showing'),
    choice('terminal.app', ['ghostty', 'installer', 'other'], 'ghostty'),
    file('terminal.installer', { exec: true }),
    file('terminal.path', { exec: true }),
    textRow('terminal.args', { def: '-e' }),
  ]),
  define('hub', 'app', [
    head('lanes'),
    choice('hub.doneUntil', ['reviewed', 'opened'], 'reviewed'),
    bool('hub.limitGroups', false),
    number('hub.groupMax', 3, { min: 1, max: 50, when: 'hub.limitGroups' }),
    head('stopping'),
    bool('hub.askStopAgent', true),
    bool('hub.closeMerged', false),
    bool('hub.closeFiled', false),
    bool('hub.removeWorktreeOnClose', false),
    head('stopped'),
    bool('hub.restartStopped', false),
    head('everyAgent'),
    prompt('general'),
  ]),
  define('github', 'integrations', [
    head('reading'),
    bool('monitors.github', true),
    hosts('monitors.githubHosts', 'gh', ['github.com'], 'monitors.github'),
    number('monitors.githubPoll', 60, { min: 30, max: 3600, step: 15, when: 'monitors.github' }),
    head('login'),
    login('gh', 'monitors.github'),
  ]),
  define('gitlab', 'integrations', [
    head('reading'),
    bool('monitors.gitlab', false),
    hosts('monitors.gitlabHosts', 'glab', ['gitlab.com'], 'monitors.gitlab'),
    number('monitors.gitlabPoll', 120, { min: 30, max: 3600, step: 15, when: 'monitors.gitlab' }),
    head('login'),
    login('glab', 'monitors.gitlab'),
  ]),
  define('jira', 'integrations', [
    head('login'),
    login('jira'),
    head('board'),
    picker('board'),
    textRow('jira.board', { item: DIGITS, hidden: true }),
    textRow('jira.boardName', { max: 200, hidden: true }),
    textRow('jira.teamId', { item: UUID }),
    textRow('jira.sprintTeam', { item: SPRINT_TEAM }),
    textRow('jira.cloudId', { item: CLOUD_ID }),
    bool('tickets.showDone', false),
  ]),
  define('newAgent', 'agents', [
    head('task'),
    ...agent('newAgent.task', 'opus'),
    choice('newAgent.task.branch', ['worktree', 'current'], 'worktree'),
    choice('newAgent.task.merge', MERGES, 'ask'),
    bool('newAgent.task.sandbox', false),
    bool('worktree.fetch', true),
    prompt('task'),
    head('folders'),
    number('newAgent.recent', 8, { min: 1, max: 8 }),
    choice('newAgent.rankBy', ['frecency', 'recent'], 'frecency'),
    bool('newAgent.gitOnly', true),
  ]),
  define('todo', 'agents', [
    head('handOff'),
    choice('todo.handoff.model', MODEL_IDS, 'opus'),
    choice('todo.handoff.mode', MODE, 'auto'),
    choice('todo.handoff.effort', EFFORT, 'medium'),
    choice('todo.handoff.branch', ['worktree', 'branch'], 'worktree'),
    choice('todo.handoff.merge', MERGES, 'ask'),
    bool('todo.handoff.sandbox', false),
    prompt('todo-handoff'),
    head('filing'),
    choice('todo.filing.model', FILER_MODELS, 'haiku'),
    choice('todo.filing.effort', ['low', 'medium', 'high'], 'medium'),
    number('todo.filing.limit', 3, { min: 1, max: 10 }),
    head('list'),
    number('todo.keepDone', 7, { min: 1, max: 60 }),
  ]),
  define('tickets', 'agents', [
    head('agents'),
    file('tickets.folder', { dir: true }),
    bool('tickets.findRepo', true),
    bool('tickets.sandbox', false),
    head('repoFinder'),
    choice('locate.model', MODEL_IDS, 'haiku'),
    choice('locate.effort', EFFORT, 'low'),
    number('locate.timeoutSecs', 90, { min: 15, max: 300, step: 15 }),
    number('locate.depth', 3, { min: 1, max: 5 }),
    head('worker'),
    choice('tickets.handoff.model', MODEL_IDS, 'opus'),
    choice('tickets.handoff.mode', MODE, 'auto'),
    choice('tickets.handoff.effort', EFFORT, 'medium'),
    skill('tickets.handoff.skill', `${HUB_PLUGIN}:ticket-work`),
    prompt('ticket'),
    head('reviewer'),
    choice('tickets.review.model', MODEL_IDS, 'opus'),
    choice('tickets.review.mode', MODE, 'auto'),
    choice('tickets.review.effort', EFFORT, 'high'),
    skill('tickets.review.skill', `${HUB_PLUGIN}:review`),
    prompt('review'),
    head('tester'),
    choice('tickets.test.model', MODEL_IDS, 'opus'),
    choice('tickets.test.mode', MODE, 'auto'),
    choice('tickets.test.effort', EFFORT, 'medium'),
    skill('tickets.test.skill', `${HUB_PLUGIN}:test`),
    prompt('test'),
    head('writer'),
    choice('tickets.write.model', MODEL_IDS, 'sonnet'),
    choice('tickets.write.effort', EFFORT, 'medium'),
    skill('tickets.write.skill', `${HUB_PLUGIN}:ticket-write`),
  ]),
  define('environments', 'agents', [picker('environments')]),
  define('monitors', 'monitors', [
    head('running'),
    number('hub.endedFor', 5, { min: 1, max: 60 }),
    number('hub.maxEvents', 20, { min: 5, max: 100, step: 5 }),
    bool('hub.askStopMonitor', true),
  ]),
  define('prs', 'monitors', [
    head('prs'),
    flags('monitors.watch', WATCH, ['pipeline', 'comments', 'rebase']),
    choice('monitors.until', UNTIL, 'merged'),
    head('agent'),
    choice('newAgent.pr.model', MODEL, 'sonnet'),
    choice('newAgent.pr.effort', EFFORT, 'medium'),
    choice('newAgent.pr.mode', MODE, 'auto'),
    head('watcher'),
    number('prBabysit.interval', 60, { min: 15, max: 600, step: 15 }),
    number('prBabysit.stuckAfter', 30, { min: 5, max: 240, step: 5 }),
    number('prBabysit.errorAfter', 5, { min: 1, max: 20 }),
    bool('prBabysit.notifyStage', false),
    bool('prBabysit.removeWorktree', false),
    head('automation'),
    bool('monitors.reviewAgents', false),
    bool('monitors.autoStart', false),
    list('monitors.autoStartAuthors', [], { item: FORGE_USER, max: 20, when: 'monitors.autoStart' }),
    number('monitors.autoStartDays', 7, { min: 1, max: 30 }),
    head('reviewComments'),
    bool('prBabysit.autoFix', true),
    rules('prBabysit.commentRules', RULE_ACTIONS, { author: FORGE_USER }),
  ]),
  define('pipelines', 'monitors', [
    head('pipelines'),
    bool('monitors.pipelines.fromPrs', true),
    list('monitors.pipelines.projects', [], { item: PROJECT, max: 20 }),
    list('monitors.pipelines.refs', ['default branch', 'v*'], { item: REF }),
    number('monitors.pipelines.keepMins', 5, { min: 1, max: 43200, none: true }),
    head('agent'),
    choice('monitors.pipelines.model', MODEL, 'haiku'),
    choice('monitors.pipelines.effort', EFFORT, 'low'),
    head('yours'),
    bool('monitors.pipelines.autoWatch', true),
  ]),
  define('logs', 'monitors', [
    head('logs'),
    list('monitors.logs.envs', ['local', 'qa', 'stage', 'eu', 'ca', 'us'], { item: ENV, keep: ['local'] }),
    file('monitors.logs.kubeconfig'),
    choice('monitors.logs.level', ['warn', 'error', 'info'], 'warn'),
    choice('monitors.logs.for', ['30m', '1h', '2h', '4h', '8h', '24h'], '2h'),
    head('agent'),
    choice('newAgent.logs.model', MODEL, 'haiku'),
    choice('newAgent.logs.effort', EFFORT, 'low'),
    choice('newAgent.logs.mode', MODE, 'auto'),
    head('watcher'),
    number('logger.dedup', 120, { min: 0, max: 3600, step: 30 }),
    number('logger.floodLimit', 25, { min: 5, max: 200, step: 5 }),
    number('logger.traceLines', 15, { min: 0, max: 100, step: 5 }),
    number('logger.lineChars', 0, { min: 80, max: 2000, step: 40, none: true }),
  ]),
  define('approvals', 'monitors', [
    head('list'),
    order('approvals.groupBy', ['mr', 'ticket', 'branch']),
    head('review'),
    bool('approvals.requireViewed', true),
    head('autoApprove'),
    choice('approvals.retry', ASK_AGENT, 'ask'),
    choice('approvals.pipelineRetry', ASK_AGENT, 'auto'),
    choice('approvals.move', ASK_AGENT, 'ask'),
    choice('approvals.manual', ASK_AGENT, 'ask'),
    choice('approvals.push', ASK_AGENT, 'ask'),
    choice('approvals.rebase', REBASE, 'ask'),
    choice('approvals.rebaseConflict', REBASE, 'ask'),
    choice('approvals.open', ASK_AGENT, 'ask'),
    choice('approvals.worktree', ['ask', 'auto'], 'ask'),
    choice('approvals.reply', ['off', 'draft', 'agent', 'post'], 'draft'),
    fixed('approveADeployment'),
    head('notes'),
    number('tray.noteMins', 30, { min: 1, max: 10080 }),
  ]),
]

type Defined = (typeof DEFINED)[number]['rows'][number]
export type SettingRow = Extract<Defined, { key: string }>
export type SettingKey = SettingRow['key']
export type RowOf<K extends SettingKey> = Extract<SettingRow, { key: K }>
export type Settings = { readonly [K in SettingKey]: RowOf<K>['default'] }

export const ROWS: SettingRow[] = DEFINED.flatMap(s => s.rows.filter(isSetting))
export const BY_KEY = new Map<string, SettingRow>(ROWS.map(r => [r.key, r]))

export function row<K extends SettingKey>(key: K): RowOf<K>
export function row(key: string): SettingRow | undefined
export function row(key: string): SettingRow | undefined {
  return BY_KEY.get(key)
}

export function section(id: string, group: SectionGroup, defs: readonly Defined[]): Section {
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
  if ('fixedId' in d) {
    const f = w.fixed?.[d.fixedId] ?? {}
    return { fixed: f.value ?? '', label: f.label ?? d.fixedId, sub: f.sub ?? '' }
  }
  return d
}

export const SECTIONS: Section[] = DEFINED.map(s => section(s.id, s.group, s.rows))
