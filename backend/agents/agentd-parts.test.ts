import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claim, claimSoon, holds, release } from './lifetime.ts'
import { MARK_STALE_MS, goneMarks, moveOld, pruneStopRequests, review, reviews, stoppedTasks } from './marks.ts'
import { sessions } from './sessions.ts'
import { paneOf, parsePanes, tabMarkArgs, type MarkedAgent, type Pane } from './panes.ts'
import { findTranscript, readLines, transcriptReader } from './tail.ts'
import { aliveIn, coreOf, parentPid, procStart, scanProcs } from '../core/procfs.ts'
import { emptyTranscript } from './transcript.ts'
import { describeTool } from './classify.ts'
import { firstLine } from './text.ts'
import { type Look, STATE, WATCHING } from '../core/palette.ts'
import { cpuMs } from '../../tests/cpu.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'agentd-test-'))
const age = (path: string, ms: number) => {
  const t = (Date.now() - ms) / 1000
  utimesSync(path, t, t)
}

const stat = ({ comm = 'claude', ppid = 1, start = 4242 }: { comm?: string; ppid?: number; start?: number } = {}) =>
  `123 (${comm}) S ${ppid} ${Array.from({ length: 17 }, (_, i) => i).join(' ')} ${start} 0 0`

test('the start time and parent come from after the last paren, even when the name has spaces and parens', () => {
  const s = stat({ comm: 'node (my) tool', ppid: 77, start: 98765 })
  assert.equal(procStart(s), '98765')
  assert.equal(parentPid(s), 77)
})

test('only one copy claims the pid file while it lives', () => {
  const file = join(tmp(), 'agentd.pid')
  assert.equal(claim(file, 100, () => false), true)
  assert.equal(readFileSync(file, 'utf8'), '100')
  assert.equal(claim(file, 200, pid => pid === 100), false)
  assert.equal(readFileSync(file, 'utf8'), '100')
})

test("a dead copy's pid file is taken over", () => {
  const file = join(tmp(), 'agentd.pid')
  writeFileSync(file, '100')
  assert.equal(claim(file, 200, () => false), true)
  assert.equal(readFileSync(file, 'utf8'), '200')
})

test('an empty pid file is left alone while new, as a copy is between creating and writing it, and taken once old', () => {
  const file = join(tmp(), 'agentd.pid')
  writeFileSync(file, '')
  assert.equal(claim(file, 200, () => false), false)
  age(file, 5000)
  assert.equal(claim(file, 200, () => false), true)
  assert.equal(readFileSync(file, 'utf8'), '200')
})

test('two copies that both took a stale pid file: only the one it names keeps it', () => {
  const file = join(tmp(), 'agentd.pid')
  writeFileSync(file, '100')
  assert.equal(claim(file, 200, () => false), true)
  unlinkSync(file)
  assert.equal(claim(file, 300, pid => pid === 200), true)
  assert.equal(holds(file, 200, pid => pid === 300), false, 'A steps aside')
  assert.equal(holds(file, 300, pid => pid === 200), true)
  assert.equal(readFileSync(file, 'utf8'), '300')
})

test('a new copy waits for one that is letting go, and never runs beside one that stays', async () => {
  const file = join(tmp(), 'agentd.pid')
  const take = () => claim(file, 200, pid => pid === 100)
  writeFileSync(file, '100')
  assert.equal(await claimSoon(take, async () => true, 5000), false, 'the old one still answers')
  assert.equal(await claimSoon(take, async () => false, 0), false, 'the old one never lets go')
  assert.equal(readFileSync(file, 'utf8'), '100')
  let asked = 0
  const lettingGo = async () => {
    if (++asked === 2) release(file, 100)
    return false
  }
  assert.equal(await claimSoon(take, lettingGo, 5000), true)
  assert.equal(readFileSync(file, 'utf8'), '200')
})

test('a pid file removed from under the running copy is claimed again', () => {
  const file = join(tmp(), 'agentd.pid')
  assert.equal(holds(file, 200, () => false), true)
  assert.equal(readFileSync(file, 'utf8'), '200')
})

test('release removes the pid file only when it is still ours', () => {
  const file = join(tmp(), 'agentd.pid')
  writeFileSync(file, '300')
  release(file, 200)
  assert.ok(existsSync(file))
  release(file, 300)
  assert.ok(!existsSync(file))
  release(file, 300)
})

test("sessions keeps live ones whose process is still the one that wrote the file", () => {
  const dir = tmp()
  writeFileSync(join(dir, 'a.json'), JSON.stringify({ sessionId: 'a', pid: 10, procStart: 4242 }))
  writeFileSync(join(dir, 'reused.json'), JSON.stringify({ sessionId: 'b', pid: 11, procStart: 1 }))
  writeFileSync(join(dir, 'old.json'), JSON.stringify({ sessionId: 'c', pid: 12 }))
  writeFileSync(join(dir, 'dead.json'), JSON.stringify({ sessionId: 'd', pid: 13 }))
  writeFileSync(join(dir, 'nopid.json'), JSON.stringify({ sessionId: 'e' }))
  writeFileSync(join(dir, 'broken.json'), '{not json')
  writeFileSync(join(dir, 'notes.txt'), JSON.stringify({ sessionId: 'f', pid: 10 }))
  const procStat = (pid: number) => {
    if (pid === 13) throw new Error('ENOENT')
    return stat({ start: 4242 })
  }
  assert.deepEqual(sessions(dir, procStat).map(s => s.sessionId).sort(), ['a', 'c'])
})

test('a session file caught half written keeps its last read a few seconds, then goes', () => {
  const dir = tmp()
  const live = () => stat({ start: 4242 })
  writeFileSync(join(dir, 'a.json'), JSON.stringify({ sessionId: 'a', pid: 10, procStart: 4242 }))
  assert.deepEqual(sessions(dir, live, 1000).map(s => s.sessionId), ['a'])
  writeFileSync(join(dir, 'a.json'), '{"sessionId": "a", "pi')
  assert.deepEqual(sessions(dir, live, 2000).map(s => s.sessionId), ['a'], 'half written: the last read stands')
  assert.deepEqual(sessions(dir, live, 5000).map(s => s.sessionId), [], 'still broken: it goes')
})

test('sessions is empty when the directory is missing', () => {
  assert.deepEqual(sessions(join(tmp(), 'nope')), [])
})

const line = (e: unknown) => `${JSON.stringify(e)}\n`
const userLine = (text: string, sec = 1) => line({ type: 'user', timestamp: new Date(sec * 1000).toISOString(), message: { role: 'user', content: text } })
const replyLine = (text: string, sec = 2) =>
  line({ type: 'assistant', timestamp: new Date(sec * 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } })

test("findTranscript tries the cwd's own folder, then any project folder", () => {
  const projects = tmp()
  mkdirSync(join(projects, '-home-me-repo'))
  writeFileSync(join(projects, '-home-me-repo', 's1.jsonl'), '')
  mkdirSync(join(projects, 'elsewhere'))
  writeFileSync(join(projects, 'elsewhere', 's2.jsonl'), '')
  assert.equal(findTranscript(projects, { cwd: '/home/me/repo', sessionId: 's1' }), join(projects, '-home-me-repo', 's1.jsonl'))
  assert.equal(findTranscript(projects, { cwd: '/home/me/repo', sessionId: 's2' }), join(projects, 'elsewhere', 's2.jsonl'))
  assert.equal(findTranscript(projects, { cwd: '/x', sessionId: 'none' }), null)
  assert.equal(findTranscript(join(projects, 'missing'), { cwd: '/x', sessionId: 'none' }), null)
})

test('the reader picks up only what was appended, and a half-written line waits for its end', () => {
  const projects = tmp()
  mkdirSync(join(projects, '-r'))
  const file = join(projects, '-r', 's.jsonl')
  writeFileSync(file, userLine('first'))
  const s = { cwd: '/r', sessionId: 's' }
  const r = transcriptReader(projects)
  assert.equal(r.read(s).prompt!.text, 'first')
  const half = replyLine('the answer')
  appendFileSync(file, half.slice(0, 20))
  assert.equal(r.read(s).reply, null)
  appendFileSync(file, half.slice(20))
  assert.equal(r.read(s).reply!.text, 'the answer')
  assert.equal(r.read(s).prompt!.text, 'first')
})

test('with the clock set back an hour, a transcript that was not there yet is still looked for again', () => {
  const projects = tmp()
  let now = 10_000_000
  const r = transcriptReader(projects, undefined, () => now)
  const s = { cwd: '/r', sessionId: 's' }
  assert.equal(r.read(s).prompt, null)
  mkdirSync(join(projects, '-r'))
  writeFileSync(join(projects, '-r', 's.jsonl'), userLine('first'))
  now -= 3_600_000
  assert.equal(r.read(s).prompt?.text, 'first')
})

test('a multibyte character split across two reads still decodes', () => {
  const projects = tmp()
  mkdirSync(join(projects, '-r'))
  const file = join(projects, '-r', 's.jsonl')
  const text = 'héllo ✻ wörld — 日本語'
  writeFileSync(file, replyLine(text))
  const r = transcriptReader(projects, 7)
  assert.equal(r.read({ cwd: '/r', sessionId: 's' }).reply!.text, text)
})

test('every transcript is read through one buffer, as a new one for each read stays with the process', t => {
  const projects = tmp()
  mkdirSync(join(projects, '-r'))
  const CHUNK = 64
  const ids = ['a', 'b', 'c']
  for (const id of ids) writeFileSync(join(projects, '-r', `${id}.jsonl`), replyLine(`${id} one`).slice(0, -20))
  const alloc = t.mock.method(Buffer, 'alloc')
  const r = transcriptReader(projects, CHUNK)
  const read = (id: string) => r.read({ cwd: '/r', sessionId: id }).reply?.text
  assert.deepEqual(ids.map(read), [undefined, undefined, undefined])
  for (const id of ids) appendFileSync(join(projects, '-r', `${id}.jsonl`), replyLine(`${id} one`).slice(-20))
  assert.deepEqual(ids.map(read), ['a one', 'b one', 'c one'], 'a line cut in half is kept apart from the other files’')
  assert.equal(alloc.mock.calls.filter(c => c.arguments[0] === CHUNK).length, 1)
})

test('a transcript that shrank (rewritten) is read again from the start', () => {
  const projects = tmp()
  mkdirSync(join(projects, '-r'))
  const file = join(projects, '-r', 's.jsonl')
  writeFileSync(file, userLine('a long first prompt that takes room') + replyLine('old reply'))
  const s = { cwd: '/r', sessionId: 's' }
  const r = transcriptReader(projects)
  assert.equal(r.read(s).reply!.text, 'old reply')
  writeFileSync(file, userLine('new'))
  const t = r.read(s)
  assert.equal(t.prompt!.text, 'new')
  assert.equal(t.reply, null)
})

test('a transcript replaced by another file, as long or longer, is read again from the start', () => {
  const projects = tmp()
  mkdirSync(join(projects, '-r'))
  const file = join(projects, '-r', 's.jsonl')
  writeFileSync(file, userLine('first') + replyLine('old reply'))
  const s = { cwd: '/r', sessionId: 's' }
  const r = transcriptReader(projects)
  assert.equal(r.read(s).reply!.text, 'old reply')
  const next = `${file}.new`
  writeFileSync(next, userLine('a different and much longer prompt than before, so the file grew') + replyLine('new reply'))
  renameSync(next, file)
  const t = r.read(s)
  assert.equal(t.prompt!.text, 'a different and much longer prompt than before, so the file grew')
  assert.equal(t.reply!.text, 'new reply')
})

test('a session with no transcript yet reads as empty, is looked for again after a few seconds, and found once the file appears', () => {
  const projects = tmp()
  const s = { cwd: '/r', sessionId: 's' }
  let clock = 0
  const r = transcriptReader(projects, undefined, () => clock)
  assert.deepEqual(r.read(s), emptyTranscript())
  assert.deepEqual(r.cached(), [])
  mkdirSync(join(projects, '-r'))
  writeFileSync(join(projects, '-r', 's.jsonl'), userLine('hi'))
  assert.deepEqual(r.read(s), emptyTranscript(), 'not looked for again at once')
  clock += 5000
  assert.equal(r.read(s).prompt!.text, 'hi')
})

test('a transcript moved to another project folder (a session entering a worktree) is followed there and read on from where it was', () => {
  const projects = tmp()
  mkdirSync(join(projects, '-r'))
  mkdirSync(join(projects, '-r-wt'))
  const file = join(projects, '-r', 's.jsonl')
  writeFileSync(file, userLine('first'))
  let s = { cwd: '/r', sessionId: 's' }
  let clock = 0
  const r = transcriptReader(projects, undefined, () => clock)
  assert.equal(r.read(s).prompt!.text, 'first')
  const moved = join(projects, '-r-wt', 's.jsonl')
  renameSync(file, moved)
  appendFileSync(moved, replyLine('after the move'))
  s = { cwd: '/r/wt', sessionId: 's' }
  const t = r.read(s)
  assert.equal(t.reply!.text, 'after the move')
  assert.equal(t.prompt!.text, 'first')
  unlinkSync(moved)
  assert.equal(r.read(s).reply!.text, 'after the move')
  writeFileSync(file, userLine('back'))
  assert.equal(r.read(s).prompt!.text, 'first', 'not looked for again at once')
  clock += 5000
  assert.equal(r.read(s).prompt!.text, 'back')
})

test("subagents reads the session's unfinished subagents, each with its description", () => {
  const projects = tmp()
  const dir = join(projects, '-r', 's', 'subagents')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(projects, '-r', 's.jsonl'), userLine('go'))
  const call = JSON.stringify({ type: 'assistant', timestamp: '2026-11-07T12:00:05Z', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } })
  writeFileSync(join(dir, 'agent-a.jsonl'), `${userLine('test it')}${call}\n`)
  writeFileSync(join(dir, 'agent-a.meta.json'), JSON.stringify({ description: 'Test it' }))
  writeFileSync(join(dir, 'agent-b.jsonl'), userLine('done already'))
  writeFileSync(join(dir, 'agent-b.meta.json'), JSON.stringify({ description: 'Finished', finished: true }))
  const s = { cwd: '/r', sessionId: 's' }
  const r = transcriptReader(projects)
  assert.deepEqual(r.subagents(s), [], 'nothing before the session is read')
  r.read(s)
  const subs = r.subagents(s)
  assert.deepEqual(subs.map(x => x.description), ['Test it'])
  assert.deepEqual(subs[0].t.tools.map(c => c.name), ['Bash'])
})

test('subagents keeps one that waits for its own background work, and finds one that went on after it finished', () => {
  const projects = tmp()
  const dir = join(projects, '-r', 's', 'subagents')
  mkdirSync(dir, { recursive: true })
  const main = join(projects, '-r', 's.jsonl')
  const notice = (summary: string) => userLine(`<task-notification>\n<task-id>x</task-id>\n<tool-use-id>a1</tool-use-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>`)
  const meta = (isFinished: boolean) => writeFileSync(join(dir, 'agent-a.meta.json'), JSON.stringify({ description: 'Set A', toolUseId: 'a1', ...(isFinished ? { finished: true } : {}) }))
  const s = { cwd: '/r', sessionId: 's' }
  const r = transcriptReader(projects)
  const seen = () => {
    r.read(s)
    return r.subagents(s).map(x => [x.description, x.pausedAt !== undefined])
  }
  writeFileSync(main, userLine('go'))
  writeFileSync(join(dir, 'agent-a.jsonl'), userLine('test it'))
  meta(true)
  assert.deepEqual(seen(), [], 'finished, as far as is known')
  appendFileSync(main, notice('Agent "Set A" is waiting on its own background work'))
  assert.deepEqual(seen(), [['Set A', true]])
  appendFileSync(main, notice('Agent "Set A" finished'))
  assert.deepEqual(seen(), [])
  meta(false)
  appendFileSync(join(dir, 'agent-a.jsonl'), userLine('one more thing'))
  assert.deepEqual(seen(), [['Set A', false]], 'a message started it again')
})

test('keep forgets the sessions that are gone', () => {
  const projects = tmp()
  mkdirSync(join(projects, '-r'))
  writeFileSync(join(projects, '-r', 'a.jsonl'), userLine('a'))
  writeFileSync(join(projects, '-r', 'b.jsonl'), userLine('b'))
  const r = transcriptReader(projects)
  r.read({ cwd: '/r', sessionId: 'a' })
  r.read({ cwd: '/r', sessionId: 'b' })
  r.keep(new Set(['b']))
  assert.deepEqual(r.cached(), ['b'])
})

test('readLines skips request snapshots, lines of other types and broken JSON', () => {
  const t = emptyTranscript()
  readLines(
    t,
    [
      JSON.stringify({ type: 'api-request', message: { content: [{ type: 'text', text: '"type":"assistant"' }] } }),
      JSON.stringify({ type: 'system', message: { content: 'x' } }),
      '{"type":"user", broken',
      userLine('kept').trim(),
      JSON.stringify({ type: 'custom-title', customTitle: 'Named' }),
      JSON.stringify({ type: 'agent-name', agentName: 'bob' }),
    ].join('\n'),
  )
  assert.equal(t.prompt!.text, 'kept')
  assert.equal(t.names.custom, 'Named')
  assert.equal(t.names.agent, 'bob')
})

type PaneColumns = { index?: number; active?: number; attached?: number; mark?: string; pid?: number }
const paneLine = (pane: string, session: string, window: string, { index = 1, active = 1, attached = 1, mark = ' ', pid = 500 }: PaneColumns = {}) =>
  [pane, session, window, index, active, attached, mark, pid].join('\t')

test('a pane belongs to its workspace session over another session it shows in', () => {
  const text = [paneLine('%1', 'term-x', '@5', { active: 0 }), paneLine('%1', 'ghostty-2', '@5', { index: 3, active: 0, pid: 900 }), paneLine('%2', 'term-y', '@6', { index: 4 })].join('\n')
  const map = parsePanes(text).panes
  assert.deepEqual(map.get('%1'), { pane: '%1', session: 'ghostty-2', win: 2, window: '@5', tab: 3, pid: 900, looked: false })
  assert.equal(map.get('%2')!.win, 0)
})

test('a pane is looked at when its tab is in front of an attached session, from any session it shows in', () => {
  const map = parsePanes(
    [
      paneLine('%1', 'ghostty-1', '@1', { active: 1, attached: 1 }),
      paneLine('%2', 'ghostty-1', '@2', { active: 0, attached: 1 }),
      paneLine('%3', 'ghostty-1', '@3', { active: 1, attached: 0 }),
      paneLine('%4', 'ghostty-1', '@4', { active: 0 }),
      paneLine('%4', 'term-x', '@4', { active: 1 }),
    ].join('\n'),
  ).panes
  assert.equal(map.get('%1')!.looked, true)
  assert.equal(map.get('%2')!.looked, false)
  assert.equal(map.get('%3')!.looked, false)
  assert.equal(map.get('%4')!.looked, true)
  assert.equal(map.get('%4')!.session, 'ghostty-1')
})

test("parsePanes collects the marks tmux has now and ignores blank lines and failed calls", () => {
  const map = parsePanes([paneLine('%1', 'ghostty-1', '@1', { mark: '✻ #89b4fa' }), paneLine('%2', 'ghostty-1', '@2'), ''].join('\n'))
  assert.deepEqual([...map.marks], [['@1', '✻ #89b4fa']])
  assert.equal(map.panes.size, 2)
  const none = parsePanes(null)
  assert.equal(none.panes.size, 0)
  assert.equal(none.marks.size, 0)
  assert.equal(none.server, '')
})

test('parsePanes reads the tab server start time from the last column, for telling its pane ids from an old server’s', () => {
  const line = `${paneLine('%1', 'ghostty-1', '@1')}\t1733300000`
  assert.equal(parsePanes(line).server, '1733300000')
  assert.equal(parsePanes(paneLine('%1', 'ghostty-1', '@1')).server, '', 'an older format says nothing')
})

const mark = (look: Look) => `${look.glyph} ${look.color}`

test('tabMarkArgs sets the glyph of each agent on its window, the most urgent when several share it, a command per window', () => {
  const agents: MarkedAgent[] = [
    { state: 'done', pane: { window: '@1' } },
    { state: 'needs', pane: { window: '@1' } },
    { state: 'working', pane: { window: '@1' } },
    { state: 'idle', pane: { window: '@2' } },
    { state: 'needs' },
  ]
  const [needs, idle] = [STATE.needs, STATE.idle]
  assert.deepEqual(tabMarkArgs(agents), [
    ['set', '-w', '-t', '@1', '@agent', needs.glyph, ';', 'set', '-w', '-t', '@1', '@agent_fg', needs.color],
    ['set', '-w', '-t', '@2', '@agent', idle.glyph, ';', 'set', '-w', '-t', '@2', '@agent_fg', idle.color],
  ])
})

test('an agent with a monitor shows the watching glyph, unless it needs you', () => {
  const [watching, needs] = tabMarkArgs([
    { state: 'working', monitor: true, pane: { window: '@1' } },
    { state: 'needs', monitor: true, pane: { window: '@2' } },
  ])
  assert.equal(watching[5], WATCHING.glyph)
  assert.equal(needs[5], STATE.needs.glyph)
})

test('tabMarkArgs leaves marks that are already right, clears where the agent left, and is empty when nothing changed', () => {
  const agents: MarkedAgent[] = [{ state: 'working', pane: { window: '@1' } }]
  assert.deepEqual(tabMarkArgs(agents, new Map([['@1', mark(STATE.working)]])), [])
  assert.deepEqual(tabMarkArgs(agents, new Map([['@1', mark(STATE.working)], ['@9', mark(STATE.done)]])), [
    ['set', '-wu', '-t', '@9', '@agent', ';', 'set', '-wu', '-t', '@9', '@agent_fg'],
  ])
  assert.equal(tabMarkArgs(agents, new Map([['@1', mark(STATE.done)]]))[0][5], STATE.working.glyph)
  assert.deepEqual(tabMarkArgs([], new Map()), [])
})

test("paneOf matches a session's tmux to this server's pane only when Claude runs under the pane's process", () => {
  const panes = new Map([['%3', { pane: '%3', session: 'ghostty-1', window: '@7', pid: 50 }]]) as Map<string, Pane>
  const parents: Record<number, number> = { 300: 200, 200: 50, 999: 1 }
  const parent = (pid: number) => parents[pid]
  const s = (tmux: string, pid = 300) => ({ tmux, pid })
  assert.equal(paneOf(s('ghostty-1:@7.%3'), panes, parent), panes.get('%3'))
  assert.equal(paneOf(s('term-9:@7.%3'), panes, parent), panes.get('%3'))
  assert.equal(paneOf(s('term-a1b2-c3_d:@7.%3'), panes, parent), panes.get('%3'))
  assert.equal(paneOf(s('other:@7.%3'), panes, parent), panes.get('%3'))
  assert.equal(paneOf(s('ghostty-1:@8.%3'), panes, parent), panes.get('%3'))
  assert.equal(paneOf(s('%3'), panes, parent), panes.get('%3'))
  assert.equal(paneOf(s('ghostty-1:@7.%3', 999), panes, parent), null)
  assert.equal(paneOf({ pid: 300 }, panes, parent), null)
  assert.equal(paneOf(s('ghostty-1:@7'), panes, parent), null)
  assert.equal(paneOf(s('ghostty-1:@7.%4'), panes, parent), null)
})

test('paneOf gives up when a parent is unreadable or the chain is too deep', () => {
  const panes = new Map([['%3', { session: 'ghostty-1', window: '@7', pid: 50 }]]) as Map<string, Pane>
  const s = { tmux: 'ghostty-1:@7.%3', pid: 300 }
  assert.equal(
    paneOf(s, panes, () => {
      throw new Error('gone')
    }),
    null,
  )
  assert.equal(paneOf({ ...s, pid: 70 }, panes, pid => (pid > 51 ? pid - 1 : 50)), null)
  assert.equal(paneOf({ ...s, pid: 60 }, panes, pid => (pid > 51 ? pid - 1 : 50)), panes.get('%3'))
})

test("coreOf drops the redirect or pipe a monitor's tool added", () => {
  assert.equal(coreOf('python3 watch_pr.py 12 2>&1'), 'python3 watch_pr.py 12')
  assert.equal(coreOf('tail -f log | grep --line-buffered ERR'), 'tail -f log')
  assert.equal(coreOf('  plain  '), 'plain')
  assert.equal(coreOf(undefined), '')
})

test("aliveIn finds a monitor's command in the process list, and can't tell without a scan or a command", () => {
  const procs = ['/usr/bin/python3 watch_pr.py 12', 'bash']
  assert.equal(aliveIn(procs, 'python3 watch_pr.py 12 2>&1'), true)
  assert.equal(aliveIn(procs, 'python3 watch_pr.py 13'), false)
  assert.equal(aliveIn(null, 'python3 watch_pr.py 12'), null)
  assert.equal(aliveIn(procs, '| grep x'), null)
})

test('scanProcs reads every numeric entry, with arguments joined by spaces', () => {
  const dir = tmp()
  for (const [pid, cmd] of [['1', 'init\0'], ['42', 'python3\0watch.py\0--pr\x0012\0']]) {
    mkdirSync(join(dir, pid))
    writeFileSync(join(dir, pid, 'cmdline'), cmd)
  }
  mkdirSync(join(dir, 'self'))
  writeFileSync(join(dir, 'self', 'cmdline'), 'skip')
  mkdirSync(join(dir, '7'))
  assert.deepEqual(scanProcs(dir)!.sort(), ['init', 'python3 watch.py --pr 12'])
  assert.equal(scanProcs(join(dir, 'missing')), null)
})

test('review touches a file per session and reviews reads back when, for the sessions asked about', () => {
  const dir = tmp()
  review(dir, 's1')
  review(dir, 'gone')
  const map = reviews(dir, new Set(['s1', 'never']))
  assert.deepEqual([...map.keys()], ['s1'])
  assert.ok(Math.abs(map.get('s1')! - Date.now()) < 5000)
  assert.equal(reviews(join(dir, 'missing'), ['s1']).size, 0)
  review(join(dir, 'missing'), 's2')
})

test('a stop request goes after an hour', () => {
  const now = Date.now()
  const requests = tmp()
  for (const name of ['a.t1', 'b.t1']) writeFileSync(join(requests, name), 'cmd')
  age(join(requests, 'a.t1'), 2 * 3600000)
  assert.equal(pruneStopRequests(requests, now), 1)
  assert.deepEqual(readdirSync(requests), ['b.t1'])
  assert.equal(pruneStopRequests(join(requests, 'missing'), now), 0)
})

test('a mark goes a day after this process saw its session gone, or at once if the mark is weeks old and its session not live', () => {
  const dir = tmp()
  const now = Date.now()
  for (const name of ['live', 'gone', 'stale', 'staleLive']) writeFileSync(join(dir, name), '')
  for (const name of ['stale', 'staleLive']) age(join(dir, name), MARK_STALE_MS + 60_000)
  const prune = goneMarks(86400000)
  const live = new Set(['live', 'staleLive'])
  assert.equal(prune(dir, n => n, live, now), 1, 'a restarted dominusd needn’t run a day to prune it')
  assert.deepEqual(readdirSync(dir).sort(), ['gone', 'live', 'staleLive'])
  assert.equal(prune(dir, n => n, live, now + 86400000), 1)
  assert.deepEqual(readdirSync(dir).sort(), ['live', 'staleLive'])
})

test('moveOld moves a folder of marks with their times, keeping what is already there, then a lone file', () => {
  const from = tmp()
  const to = join(tmp(), 'state', 'reviewed')
  for (const id of ['s1', 's2']) review(from, id)
  age(join(from, 's1'), 3600000)
  mkdirSync(to, { recursive: true })
  writeFileSync(join(to, 's2'), '')
  const before = Date.now() - 3600000
  assert.equal(moveOld(from, to), 1)
  assert.equal(existsSync(from), false)
  assert.deepEqual(readdirSync(to).sort(), ['s1', 's2'])
  assert.ok(Math.abs(reviews(to, ['s1']).get('s1')! - before) < 5000, 'the mark keeps its time')
  const lists = join(tmp(), 'lists.json')
  writeFileSync(lists, '{"seen":["a"]}')
  const dest = join(tmp(), 'state', 'lists.json')
  assert.equal(moveOld(lists, dest), 1)
  assert.equal(readFileSync(dest, 'utf8'), '{"seen":["a"]}')
  assert.equal(moveOld(lists, dest), 0, 'nothing left to move')
})

test('stoppedTasks groups <session>.<task> files by session and ignores others', () => {
  const dir = tmp()
  for (const name of ['s1.t1', 's1.t2', 's2.t9', 'stray']) writeFileSync(join(dir, name), '')
  const map = stoppedTasks(dir)
  assert.deepEqual([...map.get('s1')!].sort(), ['t1', 't2'])
  assert.deepEqual([...map.get('s2')!], ['t9'])
  assert.equal(map.has('stray'), false)
  assert.equal(stoppedTasks(join(dir, 'missing')).size, 0)
})

test('a task or tool named like something every object has changes nothing but its own transcript', () => {
  const at = '2026-12-26T10:00:00.000Z'
  const lines = ['__proto__', 'constructor', 'toString'].flatMap(id => [
    { type: 'user', timestamp: at, message: { content: `<task-notification><task-id>${id}</task-id><summary>ended</summary></task-notification>` } },
    { type: 'user', timestamp: at, message: { content: `<task-notification><task-id>${id}</task-id><summary>Monitor event: x</summary><event>a</event></task-notification>` } },
    { type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: 'x', name: 'TaskStop', input: { task_id: id } }] } },
    { type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'Monitor started (task t1, persistent)' }] } },
  ])
  const t = emptyTranscript()
  readLines(t, lines.map(l => JSON.stringify(l)).join('\n'))
  assert.equal(Object.hasOwn(Object.prototype, 'ended'), false)
  assert.equal(Object.hasOwn(Object, 'ended'), false)
  assert.deepEqual(Object.keys(t.monitors), [])
})

test('a recap of blank space is read at once, and a tool’s input of the wrong type shows as nothing', () => {
  const t = emptyTranscript()
  const recap = JSON.stringify({ type: 'system', subtype: 'away_summary', timestamp: '2026-12-26T10:00:00.000Z', content: `a${' '.repeat(60_000)}b (turn off recaps in /config)` })
  assert.ok(cpuMs(() => readLines(t, recap)) < 1000)
  assert.ok(t.recap?.text.endsWith('b'))
  assert.equal(describeTool({ name: 'Bash', input: { command: { toString: 1 } } }), 'Bash')
  assert.equal(firstLine({ toString: 1 }), '')
})
