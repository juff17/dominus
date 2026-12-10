import { EFFORTS, FILER_MODELS, MODEL_IDS, type ModelId } from './models.ts'
import { type Section, type SectionGroup, type SectionRow, type SectionWords, T, alias, bool, choice, define, envLine, file, fixed, flags, head, hosts, isSetting, list, number, prompt, rules, textRow } from './rows.ts'

export const MODEL = ['default', ...MODEL_IDS] as const
export const MODE = ['default', 'auto', 'acceptEdits', 'plan'] as const
export const EFFORT = ['default', ...EFFORTS] as const
const ASK_AGENT = ['ask', 'agent', 'auto'] as const
export const OFF_ON = ['off', 'on'] as const
const TRAY_SECTIONS = ['you', 'broke', 'work', 'watch', 'done']
export const CODE_COLOURS = ['dominus', 'github-dark', 'github-dark-dimmed', 'one-dark', 'vs-dark', 'monokai', 'dracula', 'nord', 'tokyo-night', 'gruvbox-dark', 'solarized-dark'] as const
const SOUNDS = ['message-new-instant', 'bell', 'complete', 'dialog-warning', 'message', 'custom'] as const
const agent = <P extends string>(prefix: P, model: ModelId) => [
  choice(`${prefix}.model`, MODEL, model),
  choice(`${prefix}.mode`, MODE, 'auto'),
  choice(`${prefix}.effort`, EFFORT, 'medium'),
  choice(`${prefix}.chrome`, OFF_ON, 'off'),
]
const WATCH = ['pipeline', 'comments', 'rebase', 'ping']
const UNTIL = ['merged', 'pipeline', '8h', '24h'] as const
const PROJECT = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?(\/[\w.-]+){2,}$/i
const REF = /^(default branch|[\w./*+-]+)$/
const ENV = /^[\w.-]+$/
const ENV_GLOB = /^[\w.*?-]+$/
const EVENTS = ['failed', 'manual', 'stuck', 'conflict', 'error', 'crash', 'auth', 'setup', 'blocked']
const BROKE = ['failed', 'stuck', 'conflict', 'error', 'crash']
const DIGITS = /^\d{1,12}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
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
    choice('general.codeColours', CODE_COLOURS, 'dominus'),
  ]),
  define('tray', 'app', [
    head('panelChip'),
    flags('tray.count', TRAY_SECTIONS, TRAY_SECTIONS),
    number('tray.flash', 2, { min: 0, max: 10 }),
    bool('tray.ring', true),
    fixed('shortcut'),
    number('tray.pollSecs', 2, { min: 1, max: 10 }),
    head('inbox'),
    number('tray.noteHours', 24, { min: 1, max: 168 }),
    bool('tray.foldDone', true),
    alias('approvals.trayButtons'),
    bool('tray.desktop', false),
    number('tray.messageSecs', 6, { min: 2, max: 30 }),
    number('tray.inboxWidth', 600, { min: 400, max: 1200, step: 50 }),
    number('tray.inboxHeight', 540, { min: 300, max: 2400, step: 60 }),
    head('sounds'),
    bool('tray.soundYou', false),
    bool('tray.soundBroke', false),
    choice('tray.sound', SOUNDS, 'message-new-instant'),
    file('tray.soundFile'),
    bool('tray.quiet', true),
    bool('tray.tabBell', true),
  ]),
  define('editor', 'app', [
    head('opening'),
    choice('editor.app', ['code'], 'code'),
    choice('editor.window', ['default', 'new', 'reuse'], 'default'),
    choice('editor.open', ['root', 'folder'], 'root'),
  ]),
  define('hub', 'app', [
    head('lanes'),
    choice('hub.doneUntil', ['reviewed', 'opened'], 'reviewed'),
    head('stopping'),
    bool('hub.askStopAgent', true),
    head('stopped'),
    bool('hub.restartStopped', false),
    head('everyAgent'),
    prompt('general'),
  ]),
  define('newAgent', 'agents', [
    head('task'),
    ...agent('newAgent.task', 'opus'),
    choice('newAgent.task.branch', ['worktree', 'current'], 'worktree'),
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
    choice('todo.handoff.merge', ['ask', 'never'], 'ask'),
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
    head('tracker'),
    choice('tickets.provider', ['jira'], 'jira'),
    envLine('JIRA_SITE'),
    envLine('JIRA_EMAIL'),
    envLine('JIRA_API_TOKEN'),
    envLine('JIRA_TOKEN_KIND'),
    head('board'),
    textRow('jira.team', { max: 100 }),
    textRow('jira.board', { item: DIGITS }),
    textRow('jira.teamId', { item: UUID }),
    textRow('jira.cloudId', { item: CLOUD_ID }),
    bool('tickets.showDone', false),
    head('agents'),
    file('tickets.folder', { dir: true }),
    bool('tickets.findRepo', true),
    choice('tickets.handoff.model', MODEL_IDS, 'opus'),
    choice('tickets.handoff.mode', MODE, 'auto'),
    choice('tickets.handoff.effort', EFFORT, 'medium'),
    bool('tickets.handoff.sandbox', false),
    prompt('ticket'),
    head('reviewer'),
    choice('tickets.review.model', MODEL_IDS, 'opus'),
    choice('tickets.review.mode', MODE, 'auto'),
    choice('tickets.review.effort', EFFORT, 'high'),
    bool('tickets.review.sandbox', false),
    prompt('review'),
    head('tester'),
    choice('tickets.test.model', MODEL_IDS, 'opus'),
    choice('tickets.test.mode', MODE, 'auto'),
    choice('tickets.test.effort', EFFORT, 'medium'),
    bool('tickets.test.sandbox', false),
    prompt('test'),
  ]),
  define('repoFinder', 'agents', [
    head('scout'),
    choice('locate.model', MODEL_IDS, 'haiku'),
    choice('locate.effort', EFFORT, 'low'),
    number('locate.timeoutSecs', 90, { min: 15, max: 300, step: 15 }),
    number('locate.depth', 3, { min: 1, max: 5 }),
  ]),
  define('monitors', 'monitors', [
    head('running'),
    number('hub.endedFor', 5, { min: 1, max: 60 }),
    number('hub.maxEvents', 20, { min: 5, max: 100, step: 5 }),
    bool('hub.askStopMonitor', true),
    flags('hub.attention', EVENTS, EVENTS),
    flags('hub.broke', BROKE, BROKE),
    head('key'),
  ]),
  define('prs', 'monitors', [
    head('prs'),
    bool('monitors.github', true),
    hosts('monitors.githubHosts', 'gh', ['github.com'], 'monitors.github'),
    number('monitors.githubPoll', 60, { min: 30, max: 3600, step: 15, when: 'monitors.github' }),
    bool('monitors.gitlab', false),
    hosts('monitors.gitlabHosts', 'glab', [], 'monitors.gitlab'),
    number('monitors.gitlabPoll', 120, { min: 30, max: 3600, step: 15, when: 'monitors.gitlab' }),
    flags('monitors.watch', WATCH, ['pipeline', 'comments', 'rebase']),
    choice('monitors.until', UNTIL, 'merged'),
    bool('monitors.autoStart', false),
    number('monitors.autoStartDays', 7, { min: 1, max: 30 }),
    head('agent'),
    choice('newAgent.pr.model', MODEL, 'sonnet'),
    choice('newAgent.pr.effort', EFFORT, 'medium'),
    choice('newAgent.pr.mode', MODE, 'auto'),
    choice('newAgent.pr.chrome', OFF_ON, 'off'),
    head('watcher'),
    number('prBabysit.interval', 60, { min: 15, max: 600, step: 15 }),
    number('prBabysit.stuckAfter', 30, { min: 5, max: 240, step: 5 }),
    number('prBabysit.errorAfter', 5, { min: 1, max: 20 }),
    bool('prBabysit.notifyStage', false),
    bool('prBabysit.autoFix', true),
    head('commentRules'),
    rules('prBabysit.commentRules', RULE_ACTIONS, { author: FORGE_USER }),
    head('actOnItsOwn'),
    alias('approvals.push'),
    choice('prBabysit.autoRebase', ['off', 'clean', 'always'], 'off'),
    alias('approvals.reply'),
    head('reviewAgents'),
    bool('monitors.reviewAgents', false),
  ]),
  define('pipelines', 'monitors', [
    head('pipelines'),
    bool('monitors.pipelines.fromPrs', true),
    list('monitors.pipelines.projects', [], { item: PROJECT, max: 20 }),
    list('monitors.pipelines.refs', ['default branch', 'v*'], { item: REF }),
    choice('monitors.pipelines.keepFinished', ['6h', '24h', '3d', '7d', 'always'], '24h'),
    head('agent'),
    choice('monitors.pipelines.model', MODEL, 'haiku'),
    choice('monitors.pipelines.effort', EFFORT, 'low'),
    head('yours'),
    bool('monitors.pipelines.autoWatch', true),
    bool('monitors.pipelines.autoRetry', true),
  ]),
  define('logs', 'monitors', [
    head('logs'),
    list('monitors.logs.envs', ['local', 'qa', 'stage', 'eu', 'ca', 'us'], { item: ENV, keep: ['local'] }),
    file('monitors.logs.kubeconfig'),
    list('monitors.logs.protected', [], { item: ENV_GLOB }),
    choice('monitors.logs.level', ['warn', 'error', 'info'], 'warn'),
    choice('monitors.logs.for', ['30m', '1h', '2h', '4h', '8h', '24h'], '2h'),
    head('agent'),
    choice('newAgent.logs.model', MODEL, 'haiku'),
    choice('newAgent.logs.effort', EFFORT, 'low'),
    choice('newAgent.logs.mode', MODE, 'auto'),
    choice('newAgent.logs.chrome', OFF_ON, 'off'),
    head('watcher'),
    number('logger.dedup', 120, { min: 0, max: 3600, step: 30 }),
    number('logger.floodLimit', 25, { min: 5, max: 200, step: 5 }),
    number('logger.traceLines', 15, { min: 0, max: 100, step: 5 }),
    number('logger.lineChars', 400, { min: 80, max: 2000, step: 40 }),
  ]),
  define('approvals', 'monitors', [
    head('autoApprove'),
    choice('approvals.retry', ASK_AGENT, 'ask'),
    choice('approvals.move', ASK_AGENT, 'ask'),
    choice('approvals.manual', ASK_AGENT, 'ask'),
    choice('approvals.push', ASK_AGENT, 'ask'),
    choice('approvals.open', ASK_AGENT, 'ask'),
    choice('approvals.reply', ['off', 'draft', 'agent', 'post'], 'draft'),
    fixed('approveADeployment'),
    head('whenYouApprove'),
    bool('approvals.trayButtons', true),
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
  if ('head' in d) return { head: w.heads?.[d.head] ?? d.head }
  if ('envKey' in d) return { env: d.envKey, label: w.env?.[d.envKey]?.label ?? d.envKey, sub: w.env?.[d.envKey]?.sub ?? '' }
  if ('fixedId' in d) {
    const f = w.fixed?.[d.fixedId] ?? {}
    return { fixed: f.value ?? '', label: f.label ?? d.fixedId, sub: f.sub ?? '' }
  }
  if ('alias' in d) {
    const label = w.aliases?.[d.alias]?.label ?? d.alias
    const r = BY_KEY.get(d.alias)
    if (!r) throw new Error(`No setting ${d.alias} for ${label}`)
    return { ...r, label, sub: w.aliases?.[d.alias]?.sub ?? '' }
  }
  return d
}

export const SECTIONS: Section[] = DEFINED.map(s => section(s.id, s.group, s.rows))
