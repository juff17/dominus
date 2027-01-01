import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import type { TestContext } from 'node:test'
import { PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import type { Database } from '../../core/database.ts'
import type { Logger } from '../../core/log.ts'
import { type Kind, kinds } from './kinds.ts'
import { type OpenWorld, type Opened, openData } from './open.ts'
import { type Places, places } from './places.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'data-logs-'))

const AT = Date.UTC(2026, 10, 20, 9, 30)
const pr = { key: `github.com/${PROJECT}#77`, url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: 'gizmo', ref: '#77' }
const watch = { pipeline: true, comments: true, rebase: false, ping: false }
const todo = (id: string, more: object = {}) => ({ id, title: `Todo ${id}`, cat: 'bug', note: 'line\nline “two”', by: 'you', created: AT, done: null, root: '/w/api', repo: 'api', ...more })
const settled = (id: string, more: object = {}) => ({ id, kind: 'push', outcome: 'done', by: 'user', proposedAt: AT, settledAt: AT + 1, title: `Push ${id}`, message: 'Pushed', url: pr.url, body: '', isEdited: false, thread: null, commits: [{ sha: 'a1', subject: 'Limit', added: 1, removed: 0, isDropped: false }], agentId: 's-1', work: { repo: 'gizmo', forge: 'github', mr: null, ticket: 'ENG-1', branch: 'jd/x', base: 'main', worktree: '', agent: 'fixer' }, ...more })
const line = { ref: 'L1234567', at: AT, place: 'local', pod: 'web', short: 'web', container: 'web', level: 'error', text: 'boom', kind: 'line', head: null }

const FILES: Record<string, unknown> = {
  'agent-hub/reviewed/s-1': '',
  'agent-hub/reviewed/s-2': '',
  'agent-hub/viewed/s-1.json': { 'src/a.ts': 'file:aa', __proto__x: 'gone' },
  'agent-hub/viewed/s-1.flags.json': { 'f1:0': 'reviewed' },
  'agent-hub/flags/s-1.json': { at: AT, files: { 'src/a.ts': 'file:aa' }, flags: [{ path: 'src/a.ts', start: 1, end: 2, kind: 'rule', why: 'Is 100 agreed?', text: 'x' }] },
  'agent-hub/hub.json': { version: 1, widgets: [{ id: 'a', type: 'approvals', wide: { x: 0, y: 0, w: 5, h: 8 }, narrow: { x: 0, y: 0, w: 5, h: 8 } }] },
  'agent-hub/monitors/attached.json': { [pr.url]: { watch, until: 'merged', model: 'opus', effort: '', brief: 'Mind the limits', at: AT } },
  'agent-hub/monitors/handoffs.json': { [pr.url]: [{ at: AT, session: 's-1', isOpening: true, text: 'Read the spec' }] },
  'agent-hub/monitors/autowatch.json': { v: 1, started: { 'github.com/jd/gizmo#601': AT } },
  'agent-hub/monitors/red-main.json': { v: 1, told: { 'gh:github.com/jd/gizmo:ci:push': { run: '7@1', note: 'n1', at: AT } } },
  'agent-hub/monitors/running.json': { login: 'one', sessions: { 's-1': { jobId: 'j1', cwd: '/w/api', title: 'babysit', monitors: ['PR #77'] } } },
  'agent-hub/monitors/closed-monitors.json': { v: 1, closed: { 's-9': AT } },
  'agent-hub/monitors/open-prs.json': { v: 1, hosts: [{ forge: 'gh', host: 'github.com', prs: [{ forge: 'gh', host: 'github.com', repo: PROJECT, number: 77, url: pr.url, head: 'jd/x' }] }] },
  'agent-hub/monitors/merge-cleanup.json': { matched: { 's-1': [pr.url] }, merged: {} },
  'agent-hub/monitors/close-picks.json': { v: 1, sessions: { 's-1': { isOn: true, at: AT }, '42': { isOn: false, at: AT } } },
  'agent-hub/monitors/review-agents.json': { [pr.url]: { at: AT, job: 'j2' } },
  'agent-hub/monitors/held-starts.json': { starts: [{ key: 'k', title: 'Fix it', folder: '/w/api' }] },
  'agent-hub/monitors/session-links.json': { v: 1, sessions: { 's-1': { at: AT, prs: [{ url: pr.url, title: 'Limit', part: 'author', state: 'open' }], tickets: ['ENG-1'], monitors: [] } } },
  'agent-hub/in-work.json': { sessions: { 's-1': { tries: 0, at: 0 } } },
  'agent-hub/former-sessions.json': { agents: { j1: { id: 's-3', former: ['s-1'] } } },
  'agent-hub/todos.json': { v: 1, items: [todo('abc'), todo('abd', { done: AT, type: null }), 'not a todo', { title: 'no id' }, todo('abc', { title: 'same id' }), 7] },
  'dominus/notes/1764851200123456789-1.json': { title: 'Pipeline passed', message: 'green', isKept: true, at: AT, session: 's-1', pane: '' },
  'dominus/notes/old.json': { title: 'From an old version', message: 'm', session: '', pane: '%1', at: String(AT) },
  'agent-hub/history.json': { v: 1, agents: { 's-2': { id: 's-2', jobId: 'j2', cwd: '/w/web', name: 'login', nameSource: 'peer', startedAt: AT, state: 'done' }, 's-1': { id: 's-1', jobId: 'j1', cwd: '/w/api', name: 'fixer', nameSource: 'peer', startedAt: AT, state: 'closed', branch: 'jd/x', isHidden: true } } },
  'agent-hub/tickets/links.json': { 'ENG-1': { work: { jobId: 'j1', name: 'ENG-1', at: AT } } },
  'agent-hub/log-center/watchers.json': { next: 2, items: [{ id: 'w1', name: 'web', state: 'watching', at: AT }] },
  'agent-hub/log-center/reports.json': { next: 3, items: [{ id: 'r1', watcherId: 'w1', title: 'Boom', lines: [line], at: AT }, { id: 'r2', watcherId: 'w1', title: 'Again', lines: [], at: AT }] },
  'agent-hub/log-center/chats.json': { next: 0, items: [{ id: 'local', turns: [{ role: 'user', text: 'why?' }] }] },
  'agent-hub/log-center/selections.json': { next: 1, items: [{ id: 's1', lines: [line] }] },
  'agent-hub/log-center/comments.json': { next: 1, items: [{ id: 'c1', ref: line.ref, text: 'mine', state: 'open' }] },
  'dominus/approvals/1001-push.json': { id: '1001-push', kind: 'push', status: 'pending', at: AT, title: 'Push', session: 's-1', claude_session: 's-1', pane: '%1', tmux: '', key: 'push', pr },
  'dominus/approvals/1002-reply.json': { id: '1002-reply', kind: 'reply', status: 'done', script: '/p/skills/pr-babysit/scripts/reply', title: 'Reply', pr, result: { ok: true, message: 'Sent' } },
  'dominus/approvals-settled/0901-reply.json': { id: '0901-reply', kind: 'reply', status: 'rejected', at: AT, title: 'Reply', pr },
  'dominus/approvals/log.jsonl': `${JSON.stringify({ at: AT, pr: pr.key, kind: 'push', ok: true })}\n${JSON.stringify({ at: AT, pr: pr.key, kind: 'reply', ok: false, isUnsure: true })}\n`,
  'agent-hub/approval-history.json': { v: 1, approvals: [settled('b'), settled('a', { thread: { author: 'sam', where: 'a.ts:1', body: 'nit' } }), settled('b', { outcome: 'failed' })] },
  'agent-hub/tickets/drafts/dabc123.json': { id: 'dabc123', provider: 'jira', state: 'ready', ask: 'Limit exports', versions: [{ n: 1, by: 'agent', at: AT, title: 'Limit', body: 'As a partner' }] },
}

export type Box = {
  root: string
  at: Places
  kinds: Kind[]
  path: (name: string) => string
  read: (name: string) => unknown
  write: (name: string, value: unknown) => void
  files: () => Record<string, string>
  env: Record<string, string>
  forbid: (path: string, mode: number) => void
}

const words = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))

export function box(t: TestContext, { isEmpty = false } = {}): Box {
  const root = mkdtempSync(join(tmpdir(), 'old-state-'))
  const forbidden: string[] = []
  t.after(() => {
    for (const path of forbidden) chmodSync(path, 0o700)
    rmSync(root, { recursive: true, force: true })
  })
  const env = { XDG_STATE_HOME: root, AGENT_HUB_SETTINGS: join(root, 'agent-hub', 'settings.json'), TODO_FILE: '' }
  const was = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]))
  Object.assign(process.env, env)
  const all = kinds()
  const at = places()
  for (const [k, v] of Object.entries(was)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const path = (name: string): string => join(root, name)
  const write = (name: string, value: unknown): void => {
    mkdirSync(dirname(path(name)), { recursive: true })
    writeFileSync(path(name), words(value))
  }
  if (!isEmpty)
    for (const [name, value] of Object.entries(FILES)) {
      write(name, value)
      utimesSync(path(name), AT / 1000, AT / 1000)
    }
  return {
    root,
    at,
    kinds: all,
    path,
    write,
    read: name => JSON.parse(readFileSync(path(name), 'utf8')),
    files: () => filesUnder(root, name => !/^dominus\/(?:dominus\.db|data-)/.test(name)),
    forbid: (path, mode) => {
      forbidden.push(path)
      chmodSync(path, mode)
    },
    env: { ...(process.env as Record<string, string>), ...env },
  }
}

export function filesUnder(root: string, isWanted: (name: string) => boolean = () => true): Record<string, string> {
  const names = readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name))
  return Object.fromEntries(names.filter(p => isWanted(relative(root, p))).sort().map(p => [relative(root, p), `${statSync(p).mtimeMs} ${readFileSync(p, 'utf8')}`]))
}

export const NAMES = Object.keys(FILES)
export function quiet(): { log: Logger; said: [string, string, object][] } {
  const said: [string, string, object][] = []
  const at = (level: string) => (message: string, fields: Record<string, unknown> = {}) => void said.push([level, message, fields])
  const log = { component: 'data', enabled: () => true, debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: () => log, span: (_name: string, _fields: unknown, fn: () => unknown) => fn() } as Logger
  return { log, said }
}

export async function opened(t: TestContext, b: Box, more: Partial<OpenWorld> = {}): Promise<Extract<Opened, { in: 'database' }>> {
  const o = await openData({ at: b.at, kinds: b.kinds, log: quiet().log, ...more })
  assert.equal(o.in, 'database', 'why' in o ? o.why : '')
  if (o.in !== 'database') throw new Error('unreachable')
  t.after(() => closeQuietly(o.db))
  return o
}

export function closeQuietly(db: Database): void {
  try {
    db.close()
  } catch (err) {
    if (!(err instanceof Error && /not open/.test(err.message))) throw err
  }
}
