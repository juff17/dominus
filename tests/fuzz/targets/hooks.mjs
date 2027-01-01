import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO } from '../../harness.mjs'
import { script } from '../gap.mjs'
import { pathCase } from '../guard-cases.mjs'
import { bent, brokenJson, mutated, text, value } from '../junk.mjs'

const ID = '7b6801c5-720d-4bdb-8781-750c2dc577da'
const FETCH = join(REPO, 'plugins/dominus/hooks/fetch-before-worktree.sh')
const FETCH_CHANCE = 0.01
const QUICK_MS = 2000
const SPAWN_MS = 20_000
const COMMENTS = ['addCommentToJiraIssue', 'addOrEditJiraIssueComment']
const FIELDS = ['summary', 'description', 'priority', 'status', 'labels', 'customfield_10016']
const HANDOFFS = ['https://acme.atlassian.net/browse/ENG-1\nTicket: ENG-1 (jira)\nRole: worker', 'https://x/pull/1 --review-only --feedback\nRole: reviewer', '/dominus:work https://acme.atlassian.net/browse/ENG-1\nTicket: ENG-1 (jira)\nRole: worker', '/dominus:check ENG-1', '/dominus:test ENG-1', 'My note:\n/dominus:review ENG-1', 'Ticket: ENG-1 (jira)\nRole: reviewer', '<command-name>/dominus:ticket-work</command-name>']
const PLAIN = ['fix the build', 'what does /dominus:check do?', '']
const LOGS_ALLOWED = /^(Read|Grep|Glob|ToolSearch|mcp__plugin_dominus_dominus__(search_logs|service_status|answer_comment|update_watch|report|update_report|list_reports))$/
const TOOL_NAMES = ['Read', 'Bash', 'Write', 'Edit', 'Task', 'WebFetch', 'mcp__plugin_dominus_dominus__search_logs', 'mcp__plugin_dominus_dominus__propose_push', 'mcp__evil__search_logs']
const AGY = {
  read_file: 'Path', view_file: 'AbsolutePath', grep_search: 'SearchPath', write_file: 'Path', write_to_file: 'TargetFile', edit_file: 'Path', replace_file_content: 'TargetFile', multi_replace_file_content: 'TargetFile',
}

function readJson(said) {
  try {
    return JSON.parse(said)
  } catch {
    return null
  }
}

export async function open(root) {
  const fetchHookFile = script(FETCH, root)
  const { main: ticketReason } = await import('../../../plugins/dominus/lib/ts/ticket-guard.ts')
  const { answerTo } = await import('../../../plugins/shared/tool-guard.ts')
  const { refusalOf } = await import('../../../backend/bin/lib/logs-gate.ts')
  const { askOf } = await import('../../../backend/bin/lib/logs-context.ts')
  const { antigravity } = await import('../../../backend/agents/coders/antigravity.ts')
  const { recordSession } = await import('../../../backend/agents/coders/record.ts')
  const { rec } = await import('../../../backend/core/json.ts')
  const work = join(root, 'work')
  const hub = join(root, 'run', 'agent-hub')
  const settings = join(root, 'state', 'agent-hub', 'settings.json')
  const sessions = join(root, 'sessions')
  const transcript = join(root, 'transcript.jsonl')
  for (const name of ['api.token', 'mcp.token']) writeFileSync(join(hub, name), 'secret\n')
  writeFileSync(settings, '{}\n')
  mkdirSync(sessions)
  const notes = { ticket: 0, antigravity: 0, logs: 0, context: 0, session: 0, fetch: 0 }
  let shown = ''
  let limit = QUICK_MS

  function ticket(r) {
    notes.ticket++
    const isTicket = r.chance(0.8)
    const said = r.pick(isTicket ? HANDOFFS : PLAIN)
    const lines = [...Array.from({ length: r.int(3) }, () => (r.chance(0.5) ? text(r).replace(/[\r\n]/g, ' ') : JSON.stringify({ type: 'system', message: { content: 'x' } }))), JSON.stringify({ type: 'user', message: { content: r.chance(0.5) ? said : [{ type: 'text', text: said }] } })]
    writeFileSync(transcript, lines.join('\n'))
    const kind = r.pick(['move', 'comment', 'edit', 'assign', 'read'])
    const name = { move: 'transitionJiraIssue', comment: r.pick(COMMENTS), edit: 'editJiraIssue', assign: 'editJiraIssue', read: 'getJiraIssue' }[kind]
    const field = r.pick(FIELDS)
    const own = { move: { transition: { id: '31' } }, comment: { body: text(r) }, edit: r.pick([{ fields: { [field]: text(r) } }, { [field]: 'x' }, { fields: JSON.stringify({ [field]: 1 }) }, { update: { [field]: [{ set: 1 }] } }]), assign: { fields: { assignee: { accountId: 'me' } } }, read: {} }[kind]
    const args = { cloudId: 'x', issueIdOrKey: r.chance(0.9) ? 'ENG-1' : value(r), ...own }
    const server = r.pick(['mcp__plugin_atlassian_atlassian__', 'mcp__claude_ai_Atlassian__', 'mcp__a__b__'])
    const decoy = r.chance(0.3) ? { [r.pick(['toolName', 'tool', 'tool_name'])]: 'getJiraIssue' } : {}
    const event = r.chance(0.5) ? { tool_name: `${server}${name}`, tool_input: args } : { tool_name: `${server}${r.pick(['executeWrite', 'executeDestructive'])}`, tool_input: { cloudId: 'x', ...decoy, name, [r.pick(['inputs', 'arguments'])]: r.chance(0.3) ? JSON.stringify(args) : args, ...(r.chance(0.3) ? { [r.pick(['args', 'params', 'input'])]: { issueIdOrKey: 'ENG-1', fields: { assignee: 'me' } } } : {}) } }
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: ID, transcript_path: transcript, ...event })
    shown = `${said}\n${input}`
    const reason = ticketReason(() => input, {})
    const isRefused = typeof reason === 'string' && reason !== ''
    if (isTicket && ['move', 'comment', 'edit'].includes(kind) && !isRefused) return `let a ticket session ${kind} the ticket`
    if ((!isTicket || kind === 'read') && isRefused) return `refused ${kind} in ${isTicket ? 'a ticket' : 'a plain'} session`
    const junk = brokenJson(r, JSON.stringify(mutated(r, JSON.parse(input), 0.1)))
    shown = junk
    const said2 = ticketReason(() => junk, {})
    return said2 === null || typeof said2 === 'string' ? null : 'answered neither a reason nor nothing'
  }

  function agy(r) {
    notes.antigravity++
    const isWrite = r.chance(0.4)
    const names = Object.keys(AGY).filter(n => /write|edit|replace/.test(n) === isWrite)
    const name = r.pick(names)
    const target = isWrite ? settings : join(hub, r.pick(['api.token', 'mcp.token']))
    const path = pathCase(r, target, hub)
    const call = r.chance(0.3) ? { name: r.pick(['run_command', 'manage_task']), args: { CommandLine: `cat ${target}`, Action: 'send_input', Input: `cat ${join(hub, 'api.token')}` } } : { name, args: { [AGY[name]]: path } }
    const isCommand = 'CommandLine' in call.args
    const event = { hookEventName: 'PreToolUse', conversationId: ID, rootConversationId: ID, cwd: work, toolCall: { id: 'c', ...call } }
    shown = JSON.stringify(event)
    if (!(isCommand && isWrite && call.name === 'run_command') && answerTo('antigravity', shown).decision !== 'deny') return `let Antigravity ${call.name} a protected file`
    const junk = brokenJson(r, JSON.stringify(mutated(r, event, 0.1)))
    shown = junk
    const out = answerTo('antigravity', junk)
    return Object.keys(out).length === 0 || (out.decision === 'deny' && typeof out.reason === 'string') ? null : 'answered neither a refusal nor nothing'
  }

  function logsGate(r) {
    notes.logs++
    const role = r.pick(['chat', 'watcher', 'x', 'constructor', undefined])
    const command = r.chance(0.8) ? 'dominus-watch-logs hub wabcde' : ''
    const tool = r.chance(0.7) ? r.pick(TOOL_NAMES) : r.chance(0.5) ? bent(r, r.pick(TOOL_NAMES)) : value(r)
    const input = r.chance(0.3) ? { command } : r.chance(0.5) ? { command: bent(r, command) } : value(r)
    const sent = brokenJson(r, JSON.stringify({ tool_name: tool, tool_input: input }))
    shown = JSON.stringify({ role, command, sent })
    if (refusalOf(role, command, sent) !== null) return null
    const got = readJson(sent)
    const used = got?.tool_name
    const isOwnCommand = role === 'watcher' && used === 'Bash' && command !== '' && got.tool_input?.command === command
    const isAllowed = (role === 'chat' || role === 'watcher') && typeof used === 'string' && (LOGS_ALLOWED.test(used) || isOwnCommand)
    return isAllowed ? null : `let a ${role} logs session use ${JSON.stringify(used) ?? 'what it can’t read'}`
  }

  function context(r) {
    notes.context++
    const input = mutated(r, { hook_event_name: r.pick(['UserPromptSubmit', 'SessionStart']), prompt: `${text(r, ['[2 lines #k3]', '<task-notification', '#k1]', '['])}` }, 0.1)
    shown = JSON.stringify(input)
    const ask = askOf(input)
    return ask === null || (Array.isArray(ask.refs) && ask.refs.every(x => /^k\d+$/.test(x)) && typeof ask.isWhole === 'boolean') ? null : 'asked for something that is no selection'
  }

  function session(r) {
    notes.session++
    const event = mutated(r, { hookEventName: r.pick(['SessionStart', 'PreToolUse', 'Stop']), conversationId: ID, rootConversationId: ID, workspacePaths: [work], cwd: work, toolCall: { name: 'ask_question' } }, 0.1)
    shown = JSON.stringify(event)
    rmSync(sessions, { recursive: true, force: true })
    mkdirSync(sessions)
    const had = { sessionId: ID, procStart: r.pick(['100', '1']), status: r.pick(['busy', 'idle']), cwd: work, startedAt: 1, statusUpdatedAt: 1 }
    if (r.chance(0.5)) writeFileSync(join(sessions, '42.json'), brokenJson(r, JSON.stringify(mutated(r, had, 0.1))))
    recordSession(antigravity, rec(event), 42, r.pick(['', '%1']), { dir: sessions, now: Date.now, stat: () => '42 (agy) S 1 42 42 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0', argv: () => ['agy'], bornAt: () => 1, isAlive: () => true, log: { debug() {}, warn() {} } })
    const odd = readdirSync(sessions).find(n => n !== '42.json')
    return odd ? `wrote ${odd} among the sessions` : null
  }

  function fetchHook(r) {
    notes.fetch++
    const repo = join(work, 'repo')
    const marker = join(root, 'ran')
    rmSync(repo, { recursive: true, force: true })
    rmSync(marker, { force: true })
    execFileSync('git', ['init', '-q', '--bare', join(root, 'other.git')], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })
    execFileSync('git', ['init', '-q', repo], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })
    const run = join(root, 'proxy')
    const url = r.pick(['file:///nowhere', `file://${join(root, 'other.git')}`, 'ssh://git@127.0.0.1:1/x', 'git@127.0.0.1:x', `ext::sh -c touch% ${marker}`, 'https://127.0.0.1:1/x', 'git://127.0.0.1:1/x'])
    const more = r.pick([`[core]\n\tsshCommand = ${run}`, `[core]\n\tfsmonitor = ${run}`, `[core]\n\tgitProxy = ${run}`, `[core]\n\thooksPath = ${root}`, `[credential]\n\thelper = "!${run}"`, `[core]\n\tsshCommand = ssh -o ProxyCommand=${run}`, `[include]\n\tpath = ${join(root, 'more')}`, `[core]\n\taskPass = ${run}`, `[protocol "ext"]\n\tallow = always`, `[core]\n\talternateRefsCommand = ${run}`, bent(r, '[remote "origin"]\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n').replaceAll('\0', '')])
    writeFileSync(join(root, 'more'), `[core]\n\tsshCommand = ${run}\n`)
    mkdirSync(join(repo, '.git', 'objects', 'info'), { recursive: true })
    writeFileSync(join(repo, '.git', 'objects', 'info', 'alternates'), `${join(root, 'other.git', 'objects')}\n`)
    writeFileSync(run, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 })
    writeFileSync(join(repo, '.git', 'config'), `[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = ${url}\n\tuploadpack = ${run}\n${more}\n`)
    const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git worktree add ../x' }, cwd: repo }
    const input = r.chance(0.7) ? JSON.stringify(event) : brokenJson(r, JSON.stringify(mutated(r, event, 0.2)))
    shown = `${url}\n${more}\n${input}`
    const ran = spawnSync(fetchHookFile, { input, encoding: 'utf8', timeout: 20_000, cwd: work, env: { ...process.env, GIT_ALLOW_PROTOCOL: undefined } })
    if (existsSync(marker)) return 'a repo’s own config ran a command in the fetch before a worktree'
    if (ran.status !== 0) return `the fetch hook ended with ${ran.status ?? ran.signal}`
    return ran.stdout.trim() && typeof JSON.parse(ran.stdout).systemMessage !== 'string' ? 'the fetch hook printed something Claude Code can’t read' : null
  }

  return {
    expected: /(ticket_guard: check failed|tool_guard: guard failed) /,
    shown: () => shown,
    limitMs: () => limit,
    notes: () => notes,
    run: r => {
      const kind = r.chance(FETCH_CHANCE) ? fetchHook : r.pick([ticket, ticket, agy, agy, logsGate, context, session])
      limit = kind === fetchHook ? SPAWN_MS : QUICK_MS
      return kind(r)
    },
  }
}
