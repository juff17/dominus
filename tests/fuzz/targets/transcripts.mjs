import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { notOneOf, quietLog, unclean } from '../clean.mjs'
import { bent, brokenJson, mutated, text } from '../junk.mjs'
import { PROJECT, pullUrl, REPO_NAME } from '../../fixtures/names.ts'

const AT = '2026-12-26T10:00:00.000Z'
const NOW = Date.parse(AT) + 60_000
const STATES = ['needs', 'working', 'done', 'idle']
const MONITOR_STATES = ['action', 'watching', 'stale', 'ended']
const KEEP_MOST = 60
const IDS = ['t1', '__proto__', 'constructor', 'toString', 'toolu_1']
const WORDS = ['<task-notification>', '<task-id>', '</task-id>', '<event>', '</event>', '<summary>', '</summary>', '[failed] x', '[Monitor expired', '&lt;', '\n', '[constructor] x', '/dominus:pr-babysit https://github.com/jd/gizmo/pull/77', '<command-name>', '</command-name>', '[Request interrupted by user]']

const user = content => ({ type: 'user', timestamp: AT, message: { role: 'user', content } })
const said = content => ({ type: 'assistant', timestamp: AT, message: { model: 'claude-opus-5-6', usage: { input_tokens: 5, cache_read_input_tokens: 9 }, stop_reason: 'tool_use', content } })

/** @param {import('../rng.mjs').Rng} r */
function claudeEntry(r) {
  const id = r.pick(IDS)
  const notice = `<task-notification><task-id>${r.pick(IDS)}</task-id><summary>${r.pick(['Monitor event: x', 'Monitor "x" stream ended', text(r, WORDS)])}</summary>${r.chance(0.7) ? `<event>${text(r, WORDS)}</event>` : ''}</task-notification>`
  return r.pick([
    () => user(text(r, WORDS)),
    () => user([{ type: 'text', text: text(r, WORDS) }]),
    () => user(notice),
    () => ({ type: 'queue-operation', operation: 'enqueue', timestamp: AT, content: notice }),
    () => said([{ type: 'text', text: text(r, WORDS) }]),
    () => said([{ type: 'tool_use', id, name: 'Monitor', input: { description: r.pick(['PR', '__proto__']), command: r.pick(['dominus-watch-pr https://github.com/jd/gizmo/pull/77 --session x', 'constructor', text(r)]) } }]),
    () => user([{ type: 'tool_result', tool_use_id: id, content: `Monitor started (task ${r.pick(IDS)}, persistent)` }]),
    () => said([{ type: 'tool_use', id, name: r.pick(['Bash', 'Read', 'Agent', 'AskUserQuestion', 'constructor', 'mcp__a__b']), input: { command: text(r), file_path: '/w/a.ts', questions: [{ question: 'Why?' }] } }]),
    () => said([{ type: 'tool_use', id, name: 'TaskStop', input: { task_id: r.pick(IDS) } }]),
    () => ({ type: r.pick(['custom-title', 'agent-name', 'ai-title']), customTitle: 'a', agentName: 'b', aiTitle: text(r) }),
    () => ({ type: 'system', subtype: r.pick(['compact_boundary', 'away_summary']), timestamp: AT, compactMetadata: { postTokens: 5 }, content: text(r) }),
    () => ({ type: 'assistant', timestamp: AT, isApiErrorMessage: true, apiError: 'connection_failed', message: { model: '<synthetic>', content: [] } }),
  ])()
}

const agyEntry = r => r.pick([{ type: 'USER_INPUT', step_index: 1, created_at: AT, content: `<USER_REQUEST>\n${text(r, WORDS)}\n</USER_REQUEST>` }, { type: 'PLANNER_RESPONSE', step_index: 2, created_at: AT, model: 'g', content: text(r), tool_calls: [{ name: r.pick(['run_command', 'constructor', 'call_mcp_tool', 'ask_question']), args: { CommandLine: 'ls', ServerName: 'a', ToolName: 'b' } }] }, { source: 'MODEL', type: 'x', step_index: 3, status: r.pick(['DONE', 'ERROR', 'CANCELED']), created_at: AT }])

const SESSION = '7b6801c5-720d-4bdb-8781-750c2dc577da'
const STORED = {
  approvals: { id: 'x', kind: 'reply', status: 'pending', at: NOW, title: 'Reply', subject: 'AB-1', action: 'Reply', detail: 'd', body: 'hi', pr: { url: pullUrl(77), repo: REPO_NAME, ref: '#77', project: PROJECT, forge: 'github', key: 'k' }, thread: { url: 'u', body: 'b', where: 'a.ts:1', author: 'amy' }, commits: [{ sha: 'a', subject: 's' }], checks: [{ name: 'a', ok: true }], images: ['/a.png'], job: { id: '1', name: 'j', reason: 'why' }, running: { pid: 1 }, result: { ok: false, message: 'm', at: NOW } },
  notes: { title: 'T', message: 'M', detail: 'd', url: 'https://a.dev', at: Date.now() + 1e9, session: 's', pane: '%1' },
  sessions: { sessionId: 's1', pid: 42, cwd: '/w', kind: 'bg', status: 'busy', startedAt: NOW, statusUpdatedAt: NOW, name: 'n', nameSource: 'user', jobId: 'j', procStart: '100' },
  jobs: { id: 'x', coder: 'claude', program: 'claude', args: ['-p'], name: 'n', nameSource: 'user', prompt: 'p', cwd: '/w', startedAt: NOW, endedAt: NOW, exitCode: 0, sessionId: SESSION, worktreePath: '/w/x', worktreeBranch: 'x' },
  drafts: { id: 'dabcdef1', provider: 'jira', state: 'ready', board: { id: '1', name: 'b' }, ask: 'a', repo: REPO_NAME, skill: '', images: [], versions: [{ n: 1, by: 'agent', at: NOW, title: 't', body: 'b' }], head: 1, notes: [{ id: 'n1', at: NOW, text: 'x' }], fields: {}, createdAt: NOW, updatedAt: NOW, earlier: [] },
  flags: { at: NOW, files: { 'a.ts': 'sig' }, flags: [{ path: 'a.ts', start: 1, end: 2, kind: 'auth', why: 'x' }] },
  todos: { v: 1, items: [{ id: 'abc', title: 't', cat: 'bug', note: 'n\nm', by: 'you', created: NOW, done: null, root: '/w', repo: REPO_NAME, images: [{ n: 1, path: '/a.png' }], filing: { started: NOW, pid: 1 } }] },
  settings: { 'general.tray': true, 'monitors.pipelines.refs': ['main'], automations: [], 'hub.layout': {} },
  handoffs: { 'https://github.com/jd/gizmo/pull/77': [{ at: NOW, session: 's', isOpening: true, text: 'x' }] },
}

export async function open(root) {
  const { emptyTranscript } = await import('../../../backend/agents/transcript.ts')
  const { readLines } = await import('../../../backend/agents/tail.ts')
  const { classify } = await import('../../../backend/agents/classify.ts')
  const { readProposals, readProposalFile } = await import('../../../backend/agents/proposals.ts')
  const { apiAgent } = await import('../../../backend/services/snapshot.ts')
const { summary } = await import('../../../backend/services/approvals/summary.ts')
  const { prFamilies } = await import('../../../backend/services/monitors/families.ts')
  const { readNotes } = await import('../../../backend/services/workspace/notes.ts')
  const { sessions } = await import('../../../backend/agents/sessions.ts')
  const { listHostJobs } = await import('../../../backend/agents/coders/jobs.ts')
  const { draftOf } = await import('../../../backend/services/tickets/drafts.ts')
  const { checkOf } = await import('../../../backend/services/approvals/diffs/flags.ts')
  const todo = await import('../../../backend/services/workspace/todos/store.ts')
  const { show } = await import('../../../backend/bin/lib/todo-cli.ts')
  const { load } = await import('../../../backend/settings/settings.ts')
  const { readHandoffs } = await import('../../../backend/services/monitors/handoff.ts')
  const { paneState, sourceOf } = await import('../../../backend/services/workspace/diagrams/diagrams.ts')
  const files = join(root, 'files')
  let dir = join(files, 'first')
  const notes = { claude: 0, antigravity: 0, ...Object.fromEntries(Object.keys(STORED).map(k => [k, 0])), diagrams: 0 }
  let shown = ''

  function transcript(r) {
    const isAgy = r.chance(0.25)
    notes[isAgy ? 'antigravity' : 'claude']++
    const lines = Array.from({ length: 1 + r.int(10) }, () => brokenJson(r, JSON.stringify(mutated(r, isAgy ? agyEntry(r) : claudeEntry(r), 0.02))))
    shown = lines.join('\n')
    const t = emptyTranscript()
    readLines(t, shown, 'x.jsonl', isAgy ? 'antigravity' : undefined)
    const status = r.pick(['busy', 'idle', 'waiting', undefined])
    const agent = classify({ session: { sessionId: 's1', pid: 42, cwd: '/w/.claude/worktrees/x', status, startedAt: NOW - 100_000 }, t, now: NOW })
    const bad = notOneOf(agent.state, STATES, 'an agent’s state') || agent.monitors.map(m => notOneOf(m.state, MONITOR_STATES, 'a monitor’s state') || (m.history.some(h => h.events.length > KEEP_MOST) ? 'more events kept than Settings allows' : '')).find(Boolean)
    if (bad) return bad
    prFamilies([agent], { prsOf: () => [], keptOf: () => [], ticketsOf: () => [], openersOf: () => [], prOf: () => null })
    return unclean(apiAgent(agent))
  }

  const READ = {
    approvals: () => {
      const list = readProposals(dir)
      readProposalFile('x', dir)
      return list.map(p => summary(p, []))
    },
    notes: () => readNotes(NOW, dir),
    sessions: () => sessions(dir, () => '42 (claude) S 1 42 42 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0', NOW),
    jobs: () => listHostJobs(dir, quietLog),
    drafts: value => draftOf(value),
    flags: () => checkOf(dir, 'x'),
    todos: () => {
      try {
        const items = todo.load(join(dir, 'x.json'))
        items.forEach(i => void show(i, NOW))
        return items
      } catch (err) {
        if (err instanceof Error && !['TypeError', 'RangeError', 'ReferenceError'].includes(err.name)) return []
        throw err
      }
    },
    settings: () => load(join(dir, 'x.json')),
    handoffs: () => readHandoffs(pullUrl(77), join(dir, 'x.json'), quietLog),
  }

  function readBack(kind, value, file) {
    rmSync(files, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'x.json'), file)
    return READ[kind](value)
  }

  for (const [kind, value] of Object.entries(STORED)) {
    const got = readBack(kind, value, JSON.stringify(value))
    if (got === null || (Array.isArray(got) && !got.length)) throw new Error(`the ${kind} this fuzzer starts from read as nothing, so it tests nothing`)
  }

  function stored(r) {
    const kind = r.pick(Object.keys(READ))
    notes[kind]++
    const value = mutated(r, STORED[kind], 0.06)
    const file = brokenJson(r, JSON.stringify(value))
    shown = `${kind}: ${file}`
    const got = readBack(kind, value, file)
    return kind === 'approvals' ? unclean(got) : ''
  }

  function diagrams(r) {
    notes.diagrams++
    const value = mutated(r, { current: 0, diagrams: [{ png: '/a.png', title: 't', at: NOW, width: 1, height: 2, kind: 'svg', source: bent(r, '<svg></svg>') }] }, 0.08)
    shown = JSON.stringify(value)
    const state = paneState(value)
    state?.diagrams.map(sourceOf)
    return ''
  }

  return { shown: () => shown, notes: () => notes, run: async (r, at) => {
    dir = join(files, String(at))
    return (r.chance(0.05) ? diagrams : r.pick([transcript, stored]))(r) || null
  } }
}
