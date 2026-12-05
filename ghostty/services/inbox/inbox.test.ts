// node --test ghostty/services/inbox/inbox.test.ts
//
// Safety: inbox.ts fixes its runtime folder and tmux socket names as it
// loads, so they're set to a temp folder and private names first, and a tmux
// stub leads PATH before go() runs tmux.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Agent, AgentState, Monitor, MonitorState } from '../../agents/classify.ts'
import type { Pane } from '../../agents/panes.ts'
import type { Runner } from '../../core/proc.ts'
import type { Proposal } from '../../agents/proposals.ts'
import type { LinkedMonitor } from './links.ts'

const TMP = mkdtempSync(join(tmpdir(), 'tray-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = TMP
// The tray's lists are in the state folder.
process.env.XDG_STATE_HOME = TMP
// No settings file, so every setting reads as its default.
const SETTINGS = join(TMP, 'settings.json')
process.env.AGENT_HUB_SETTINGS = SETTINGS
process.env.AGENT_HUB_TABS_SOCKET = 'tray-test-tabs'
process.env.GHOSTTY_LAYOUT_SOCKET = 'tray-test-layout'
mkdirSync(join(TMP, 'bin'))
// send-keys plays the hubs: it takes every window's open request
// (hubOpen(<win>)) and notes whose it was, unless the test says the hub is
// asleep. The glob also matches go()'s `.lock` folder, so the loop ends
// with `true`: a failed -f test there must not read as a send-keys failure.
// Two go()s at once run two of these, so each takes a request by moving it
// first, as a hub would, and only one of them reads it.
const OPENED = join(TMP, 'opened')
const ASLEEP = join(TMP, 'hub-asleep')
const REQUESTS = join(TMP, 'agent-hub', 'hub-open-')
writeFileSync(
  join(TMP, 'bin', 'tmux'),
  `#!/bin/sh\necho "$@" >> ${join(TMP, 'tmux.calls')}\ncase "$*" in *list-sessions*) echo "1 layout-9";; *send-keys*) [ -e ${ASLEEP} ] || for f in ${REQUESTS}*; do [ -f "$f" ] && mv "$f" ${join(TMP, 'taken')}.$$ 2>/dev/null && { printf '%s\\n' "$(cat ${join(TMP, 'taken')}.$$)" >> ${OPENED}; rm -f ${join(TMP, 'taken')}.$$; }; done; true;; *show*) echo "%4";; esac\n`,
  { mode: 0o755 },
)
process.env.PATH = `${join(TMP, 'bin')}:${process.env.PATH}`
const { TABS_SOCKET, hubOpen } = await import('../../core/paths.ts')
const { TRAY, notified, readNotes, seenIds, trayItems, updateSet } = await import('./items.ts')
const { monitorLink, proposalLink } = await import('./links.ts')
const { APPROVAL_MS, readApprovals, runApproval: runTrusted, runGroup, trustedScript } = await import('../../agents/proposals.ts')
// These scripts are the tests' own, in a temp folder: trusted here, as the
// plugin's are (trustedScript, tested on its own below).
const runApproval = (p: Parameters<typeof runTrusted>[0], args: string[], exec?: Parameters<typeof runTrusted>[2], timeout = APPROVAL_MS) => runTrusted(p, args, exec, timeout, script => script)
const { act, staleness, widgetSettings } = await import('./inbox.ts')
const { approvalRow } = await import('./approvals.ts')
const { go } = await import('../navigate.ts')

const NOTES = join(TMP, 'agent-hub', 'notes')
const HOUR = 3_600_000

function agent(id: string, state: AgentState, extra: object = {}): Agent {
  const fake: Partial<Agent> = {
    id,
    state,
    need: null,
    cmd: '',
    title: `agent ${id}`,
    repo: 'dotfiles',
    worktree: '',
    pane: { tab: 2 } as Pane,
    kind: 'tab',
    since: 1000,
    stateSince: 1000,
    monitor: false,
    monitors: [],
  }
  return { ...fake, ...extra } as Agent
}
function monitor(key: string, state: MonitorState, tag: string | null, extra: object = {}): Monitor {
  const fake: Partial<Monitor> = {
    key,
    state,
    description: 'PR !14 pipeline',
    kind: 'babysit',
    event: tag ? { tag, line: `[${tag}] job 4/9`, at: 2000 } : null,
    startedAt: 500,
    ended: null,
  }
  return { ...fake, ...extra } as Monitor
}

test('a proposal handed back is a Working row to go to, not one to approve, and counts as nothing new', () => {
  const p: Proposal = { id: '1-jira-x', kind: 'jira', status: 'handed', title: 'Comment on ENG-1', claude_session: 'a', pr: { repo: 'ENG-1' }, result: { message: 'Approved: the tester posts it to ENG-1', at: 3000 } }
  const t = trayItems([agent('a', 'working')], new Set(), new Set(), [], [p])
  const row = t.items.find(it => it.id === 'ah:a:1-jira-x')
  assert.deepEqual([row?.section, row?.glyph, row?.actions, row?.approval, row?.new], ['work', '↩', ['go', 'dismiss'], undefined, false])
  assert.match(row?.meta ?? '', /the tester posts it/)
  assert.equal(t.counts.you, 0)
  assert.equal(t.alert, false)
  // With no session to go to there's nothing to do with it here.
  const lone = trayItems([], new Set(), new Set(), [], [p]).items.find(it => it.id === 'ah::1-jira-x')
  assert.deepEqual(lone?.actions, [])
})

test('needs-you agents become ▲ rows, with allow and deny only for a permission prompt', () => {
  const t = trayItems([
    agent('a', 'needs', { need: 'permission', cmd: 'Allow Bash(npm run build)?' }),
    agent('b', 'needs', { need: 'question', cmd: 'Hub replaces btop, or own view?', since: 2000 }),
  ])
  assert.deepEqual(
    t.items.map(i => [i.section, i.glyph, i.title, i.actions]),
    [
      ['you', '▲', 'Allow Bash(npm run build)?', ['allow', 'deny', 'go']],
      ['you', '?', 'Hub replaces btop, or own view?', ['go']],
    ],
  )
  assert.equal(t.items[0].meta, 'dotfiles · tab 2')
  assert.equal(t.counts.you, 2)
})

test('each row says how long it has been so, and nothing when that isn’t known', () => {
  const t = trayItems(
    [agent('a', 'needs', { need: 'question', cmd: 'Which?', since: 1000 }), agent('b', 'needs', { need: 'question', cmd: 'Why?', since: 0 })],
    new Set(),
    new Set(),
    [],
    [],
    1000 + 2 * 60_000,
  )
  assert.deepEqual(Object.fromEntries(t.items.map(i => [i.title, i.age])), { 'Which?': '2m', 'Why?': '' })
})

test('a subagent\'s permission prompt names the subagent asking', () => {
  const t = trayItems([agent('a', 'needs', { need: 'permission', cmd: 'Allow Bash(ls)?', via: 'Test hub.ts key handling' })])
  assert.deepEqual(t.items[0].actions, ['allow', 'deny', 'go'])
  assert.equal(t.items[0].meta, 'dotfiles · tab 2 · agent: Test hub.ts key handling')
})

test('a monitor that saw a failure is ✗ broke; one asking for a manual step is ▲', () => {
  const fail = agent('a', 'needs', { need: 'monitor', cmd: '[failed] job 4/9', monitor: true, monitors: [monitor('a:t1', 'action', 'failed')] })
  const manual = agent('b', 'needs', { need: 'monitor', cmd: '[manual] deploy', monitor: true, monitors: [monitor('b:t1', 'action', 'manual')] })
  const t = trayItems([fail, manual])
  assert.deepEqual(
    t.items.map(i => [i.section, i.glyph]),
    [
      ['broke', '✗'],
      ['you', '▲'],
    ],
  )
  assert.equal(t.items[0].meta, 'dotfiles · PR !14 pipeline')
})

test('Settings decides which events count as broke', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tray-')), 'settings.json')
  writeFileSync(file, JSON.stringify({ 'hub.broke': ['stuck', 'conflict'] }))
  const before = process.env.AGENT_HUB_SETTINGS
  process.env.AGENT_HUB_SETTINGS = file
  try {
    const fail = agent('a', 'needs', { need: 'monitor', cmd: '[failed] job', monitor: true, monitors: [monitor('a:t1', 'action', 'failed')] })
    const gl = agent('b', 'needs', { need: 'monitor', cmd: '[conflicts] main', monitor: true, monitors: [monitor('b:t1', 'action', 'conflicts')] })
    assert.deepEqual(trayItems([fail, gl]).items.map(i => i.section), ['you', 'broke'])
  } finally {
    process.env.AGENT_HUB_SETTINGS = before
  }
})

test('working agents count but are never new; watching monitors and done agents are', () => {
  const t = trayItems([
    agent('w', 'working', { cmd: 'Thinking…' }),
    agent('m', 'idle', { monitor: true, monitors: [monitor('m:t1', 'watching', 'comment'), monitor('m:t2', 'stale', null), monitor('m:t3', 'ended', null)] }),
    agent('d', 'done', { cmd: 'Merged.' }),
    agent('i', 'idle'),
  ])
  assert.deepEqual(t.counts, { you: 0, broke: 0, work: 1, watch: 2, done: 1 })
  assert.deepEqual(
    t.items.map(i => [i.section, i.glyph, i.new]),
    [
      ['work', '✻', false],
      // Gone quiet sorts first, as in the hub's monitors strip.
      ['watch', '◌', true],
      ['watch', '◉', true],
      ['done', '✓', true],
    ],
  )
  assert.equal(t.unseen, true)
  assert.equal(t.alert, false)
})

test('seen items drop the ring; a new prompt on the same agent rings again', () => {
  const first = agent('a', 'needs', { need: 'permission', cmd: 'Allow Bash(ls)?', since: 1000 })
  const t1 = trayItems([first])
  assert.equal(t1.alert, true)
  const seen = new Set(t1.items.map(i => i.id))
  assert.equal(trayItems([first], seen).unseen, false)
  const next = { ...first, cmd: 'Allow Bash(rm -rf build)?', since: 5000 }
  const t2 = trayItems([next], seen)
  assert.equal(t2.unseen, true)
  assert.equal(t2.alert, true)
})

test('dismissed items leave the list until they change', () => {
  const done = agent('d', 'done', { cmd: 'Merged.', since: 7000 })
  const id = trayItems([done]).items[0].id
  assert.equal(trayItems([done], new Set(), new Set([id])).items.length, 0)
  assert.equal(trayItems([{ ...done, since: 9000 }], new Set(), new Set([id])).items.length, 1)
})

// One monitor's event, first while its session is busy (Watch), then once it
// sits idle on it (an alert).
const failing = monitor('s:t1', 'watching', 'failed')
const watching = agent('s', 'working', { monitor: true, monitors: [failing] })
const raised = agent('s', 'needs', { need: 'monitor', cmd: '[failed] job 4/9', monitor: true, monitors: [{ ...failing, state: 'action' }] })

test('a monitor whose event turns from Watch into an alert rings, though its Watch row was seen', () => {
  const seen = new Set(trayItems([watching]).items.map(i => i.id))
  const t = trayItems([raised], seen)
  assert.deepEqual(
    t.items.map(i => [i.section, i.new]),
    [['broke', true]],
  )
  assert.equal(t.alert, true)
  // Gone to and back in Watch: no news once the alert was seen.
  assert.equal(trayItems([watching], new Set(t.items.map(i => i.id))).unseen, false)
})

test('an alert seen once stays seen while its monitor is back in Watch, so raising it again is no news', () => {
  const alerted = seenIds(
    trayItems([raised]).items.map(i => i.id),
    new Set(),
  )
  // Its session went busy and the inbox was opened meanwhile.
  const meanwhile = seenIds(
    trayItems([watching]).items.map(i => i.id),
    new Set(alerted),
  )
  assert.equal(trayItems([raised], new Set(meanwhile)).alert, false)
  // Never seen as an alert, it still rings.
  assert.equal(trayItems([raised], new Set(seenIds(trayItems([watching]).items.map(i => i.id), new Set()))).alert, true)
})

test('dismissing an alert leaves its monitor in Watch once it is back there', () => {
  const alert = trayItems([raised]).items[0].id
  assert.deepEqual(
    trayItems([watching], new Set(), new Set([alert])).items.map(i => i.section),
    ['watch'],
  )
})

test('every raised monitor of a session is a row; a proposal covering one leaves the others', () => {
  const line = '[failed] flaky id=55 https://github.com/o/r/actions/runs/44/job/55'
  const two = agent('s1', 'needs', {
    need: 'monitor',
    cmd: line,
    monitor: true,
    monitors: [
      { ...monitor('s1:t1', 'action', 'failed'), event: { tag: 'failed', line, at: 2000 } },
      { ...monitor('s1:t2', 'action', 'crash'), description: 'app logs', event: { tag: 'crash', line: '[crash] boom', at: 3000 } },
    ],
  })
  assert.deepEqual(
    trayItems([two]).items.map(i => [i.section, i.title, i.meta, i.since]),
    [
      ['broke', line, 'dotfiles · PR !14 pipeline', 2000],
      ['broke', '[crash] boom', 'dotfiles · app logs', 3000],
    ],
  )
  const retry = proposal('retry', { job: { id: '55', name: 'flaky' } })
  assert.deepEqual(
    trayItems([two], new Set(), new Set(), [], [retry]).items.map(i => i.title),
    ['flaky failed, looks flaky', '[crash] boom'],
  )
})

test('a dismissed Work row is back for the agent’s next working spell', () => {
  const busy = agent('w', 'working', { cmd: 'Thinking…', stateSince: 1000 })
  const id = trayItems([busy]).items[0].id
  assert.equal(trayItems([busy], new Set(), new Set([id])).items.length, 0)
  assert.equal(trayItems([{ ...busy, stateSince: 8000 }], new Set(), new Set([id])).items.length, 1)
})

test('a permission row is about one prompt: the next one is a new row, though the time is the same', () => {
  const first = agent('a', 'needs', { need: 'permission', cmd: 'Allow Bash(ls)?', since: 1000 })
  const [a] = trayItems([first]).items
  const [b] = trayItems([{ ...first, cmd: 'Allow Bash(rm -rf build)?' }]).items
  const [c] = trayItems([{ ...first, via: 'a subagent' }]).items
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.id, c.id)
  assert.equal(trayItems([first]).items[0].id, a.id, 'the same prompt keeps its row')
  assert.match(a.id, /^p:a:\w+:1000$/)
})

test('a note from a session is a ▲ row that goes to that session', () => {
  const babysit = agent('s1', 'idle', { pane: { pane: '%7', tab: 4 }, repo: 'jstack' })
  const notes = [
    { file: '1', title: 'jstack !123', message: 'Fix ready · 1 file, push it', session: 's1', pane: '', at: 3000 },
    { file: '2', title: 'gad !9', message: 'Rebase finished', session: 'gone', pane: '', at: 4000 },
  ]
  const t = trayItems([babysit], new Set(), new Set(), notes)
  assert.deepEqual(
    t.items.map(i => [i.section, i.id, i.title, i.meta, i.actions]),
    [
      ['you', 'n:1', 'Fix ready · 1 file, push it', 'jstack !123 · jstack · tab 4', ['go', 'dismiss']],
      ['you', 'n:2', 'Rebase finished', 'gad !9', ['dismiss']],
    ],
  )
  assert.equal(t.alert, true)
})

test('the widget gets its chip, sounds, flash and inbox from Settings', () => {
  assert.deepEqual(widgetSettings(), {
    count: ['you', 'broke', 'work', 'watch', 'done'],
    ring: true,
    desktop: false,
    soundYou: false,
    soundBroke: false,
    sound: 'message-new-instant',
    soundFile: '',
    quiet: true,
    flashMs: 2000,
    foldDone: true,
    messageMs: 6000,
    pollMs: 2000,
    inboxWidth: 600,
    inboxHeight: 540,
  })
})

test('a custom sound gives the widget its file, from ~ out; with no file, the default sound', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tray-sound-')), 'settings.json')
  const was = process.env.AGENT_HUB_SETTINGS
  process.env.AGENT_HUB_SETTINGS = file
  try {
    writeFileSync(file, JSON.stringify({ 'tray.sound': 'custom', 'tray.soundFile': '~/ding.oga' }))
    const w = widgetSettings()
    assert.equal(w.soundFile, join(homedir(), 'ding.oga'))
    assert.equal(w.sound, 'message-new-instant')
    writeFileSync(file, JSON.stringify({ 'tray.sound': 'custom' }))
    assert.deepEqual([widgetSettings().sound, widgetSettings().soundFile], ['message-new-instant', ''])
  } finally {
    process.env.AGENT_HUB_SETTINGS = was
  }
})

function proposal(kind: string, extra: object = {}): Proposal {
  const fake: Proposal = {
    id: `1-${kind}-ab`,
    kind,
    at: 5000,
    status: 'pending',
    claude_session: 's1',
    pane: '',
    pr: { repo: 'ci-playground', ref: '!128' },
    title: `${kind} title`,
    script: '/x/approval.py',
  }
  return { ...fake, ...extra }
}

test('proposals are rows with their own buttons, a reply showing its text', () => {
  const babysit = agent('s1', 'idle', { repo: 'ci-playground' })
  const ps = [
    proposal('reply', { title: 'Reply to @alice on auth.py:42', body: 'Good catch, see 3f9a1c2.' }),
    proposal('push', { title: 'Push 2 commits to feat', local: 'babysit/128', branch: 'feat', commits: [{ added: 6, removed: 2 }, { added: 12, removed: 4 }] }),
    proposal('manual', { title: 'Run deploy:staging', job: { name: 'deploy:staging', stage: 'deploy' } }),
    proposal('retry', { job: { name: 'test:integration', reason: 'runner lost connection' } }),
  ]
  const t = trayItems([babysit], new Set(), new Set(), [], ps)
  const rows = t.items.filter(i => i.approval)
  assert.deepEqual(
    rows.map(i => [i.section, i.glyph, i.title, i.meta, i.actions]),
    [
      ['you', '↩', 'Reply to @alice on auth.py:42', 'ci-playground !128 · babysit · reply', ['post', 'edit', 'skip']],
      ['you', '↑', 'Push 2 commits to feat', 'ci-playground !128 · babysit/128 → feat · +18 −6', ['push', 'review', 'go']],
      ['you', '▶', 'Run deploy:staging', 'ci-playground !128 · deploy stage', ['run', 'skip']],
      ['broke', '✗', 'test:integration failed, looks flaky', 'ci-playground !128 · runner lost connection', ['retry', 'go']],
    ],
  )
  assert.equal(rows[0].preview, 'Good catch, see 3f9a1c2.')
  assert.equal(rows[0].agent, 's1', 'Go finds the session that proposed it')
  assert.equal(t.counts.you, 3)
  assert.equal(t.counts.broke, 1)
})

test('a failed proposal is a ✗ row to try again, go to, or dismiss', () => {
  const failed = proposal('push', { status: 'failed', title: 'Push 2 commits to feat', result: { message: 'Someone pushed', at: 9 } })
  const r = trayItems([agent('s1', 'idle')], new Set(), new Set(), [], [failed])
  assert.deepEqual(
    r.items.map(i => [i.section, i.id, i.title, i.meta, i.actions]),
    [['broke', 'af:1-push-ab', 'Push 2 commits to feat failed', 'ci-playground !128 · Someone pushed', ['again', 'go', 'dismiss']]],
  )
})

test('a proposal whose session is gone has no Go, which could only fail', () => {
  const ps = [
    proposal('push', { id: 'failed', status: 'failed' }),
    proposal('retry', { id: 'retry', job: { name: 'flaky' } }),
    proposal('push', { id: 'pending', local: 'b', branch: 'f', commits: [] }),
  ]
  assert.deepEqual(
    trayItems([], new Set(), new Set(), [], ps).items.map(i => [i.approval, i.actions]),
    [
      ['failed', ['again', 'dismiss']],
      ['retry', ['retry']],
      ['pending', ['push', 'review']],
    ],
  )
})

test('a pane names a session only on the tab server: one from another tmux server is some other tab', () => {
  const tab = agent('tab', 'idle', { pane: { pane: '%3', tab: 1 } })
  const note = { file: '1', title: 't', message: 'm', session: 'gone', pane: '%3', at: 1 }
  const agentFor = (tmux?: string) => trayItems([tab], new Set(), new Set(), [{ ...note, ...(tmux ? { tmux } : {}) }]).items.find(i => i.id === 'n:1')?.agent
  assert.equal(agentFor(), 'tab', 'a writer that did not say which server')
  assert.equal(agentFor(`/tmp/tmux-1000/${TABS_SOCKET},4242,0`), 'tab')
  assert.equal(agentFor(`/tmp/tmux-1000/${TABS_SOCKET}-layout,4343,1`), '')
})

test('with tray buttons off, a proposal only opens in Monitors or goes to its session', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tray-buttons-'))
  const was = process.env.AGENT_HUB_SETTINGS
  process.env.AGENT_HUB_SETTINGS = join(dir, 'settings.json')
  writeFileSync(process.env.AGENT_HUB_SETTINGS, JSON.stringify({ 'approvals.trayButtons': false }))
  const t = trayItems([agent('s1', 'idle')], new Set(), new Set(), [], [proposal('reply', { body: 'x' })])
  process.env.AGENT_HUB_SETTINGS = was
  assert.deepEqual(t.items[0].actions, ['review', 'go'])
})

test('readApprovals lists pending and failed proposals, skipping settled and broken files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tray-approvals-'))
  writeFileSync(join(dir, '1.json'), JSON.stringify(proposal('reply', { id: '1' })))
  writeFileSync(join(dir, '2.json'), JSON.stringify(proposal('push', { id: '2', status: 'failed' })))
  writeFileSync(join(dir, '3.json'), JSON.stringify(proposal('retry', { id: '3', status: 'done' })))
  writeFileSync(join(dir, '4.json'), '{ broken')
  writeFileSync(join(dir, 'log.jsonl'), '')
  // A file not named for its id is skipped: a dismiss through it would
  // remove another proposal's file.
  writeFileSync(join(dir, '5.json'), JSON.stringify(proposal('reply', { id: '1' })))
  assert.deepEqual(
    readApprovals(dir).map(p => p.status),
    ['pending', 'failed'],
  )
  assert.deepEqual(readApprovals(join(dir, 'missing')), [])
})

test('a proposal with parts of the wrong shape is read without them, and its row builds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tray-shapes-'))
  const odd = { ...proposal('push', { id: 'o1' }), commits: null, removes: [null, { sha: 'a', subject: 'x' }], images: ['/a.png', 3], pr: { url: 'https://git^hub.com/o/r/pull/1', project: 'o/r', repo: 5 }, thread: 'not a record' }
  writeFileSync(join(dir, 'o1.json'), JSON.stringify(odd))
  const [p] = readApprovals(dir)
  assert.deepEqual([p.commits, p.removes?.length, p.images, p.pr?.repo, p.thread], [[], 1, ['/a.png'], undefined, undefined])
  assert.doesNotThrow(() => approvalRow(p, []))
  assert.doesNotThrow(() => proposalLink({ ...proposal('retry', {}), pr: { url: 'https://git^hub.com/o/r/pull/1', project: 'o/r' }, job: { id: '7' } } as never))
})

test('a push row names the remote it goes to', () => {
  const r = approvalRow(proposal('push', { local: 'fix', branch: 'fix', remote: 'fork' }), [])
  assert.match(String(r.meta ?? '') + JSON.stringify(r), /fix → fork\/fix/)
})

test('runApproval runs the proposal’s own approval.py under zsh and reads its JSON answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tray-run-'))
  const script = join(dir, 'approval.py')
  writeFileSync(script, '')
  const seen: string[][] = []
  const exec: Runner = async args => (seen.push(args), { ok: true, out: '{"ok": true, "message": "Posted the reply to @alice"}\n', err: '', exit: 0 })
  assert.deepEqual(await runApproval({ script }, ['approve', 'p1'], exec), { ok: true, message: 'Posted the reply to @alice' })
  assert.deepEqual(seen[0].slice(-4), ['python3', script, 'approve', 'p1'])
  let opts: Parameters<Runner>[1] | null = null
  await runApproval({ script }, ['reject', 'p'], async (argv, o) => (seen.push(argv), (opts = o), { ok: true, out: '{}', err: '', exit: 0 }))
  assert.deepEqual(opts, { timeout: APPROVAL_MS })
  const zsh = existsSync('/bin/zsh') || existsSync('/usr/bin/zsh')
  assert.deepEqual(seen[1], zsh ? ['zsh', '-c', 'exec "$@"', 'approval', 'python3', script, 'reject', 'p'] : ['python3', script, 'reject', 'p'])
  assert.deepEqual(await runApproval(null, []), { ok: false, message: 'The babysit script that proposed this is gone' })
  const failing: Runner = async () => ({ ok: false, out: '', err: 'Traceback\nSystemExit: boom', exit: 1 })
  assert.deepEqual(await runApproval({ script }, ['approve', 'p1'], failing), { ok: false, message: 'SystemExit: boom' })
  assert.equal((await runApproval({ script: '/bin/sh' }, ['approve', 'p1'], exec)).ok, false, 'only an approval.py')
  assert.equal((await runApproval({ script: join(dir, 'nope', 'approval.py') }, ['approve'], exec)).ok, false)
})

test('the tray only approves what it shows whole: a long reply or a push that drops commits opens in Monitors', () => {
  const rows = trayItems([], new Set(), new Set(), [], [
    proposal('reply', { id: 'long', body: 'x'.repeat(201) }),
    proposal('reply', { id: 'lines', body: 'one\ntwo' }),
    proposal('reply', { id: 'short', body: 'x'.repeat(200) }),
    proposal('push', { id: 'force', local: 'b', branch: 'f', commits: [], removes: [{ sha: 'a' }] }),
  ]).items
  assert.deepEqual(
    rows.map(r => [r.approval, r.actions]),
    [
      ['long', ['review', 'skip']],
      ['lines', ['review', 'skip']],
      ['short', ['post', 'edit', 'skip']],
      // No session to go to.
      ['force', ['review']],
    ],
  )
  assert.match(rows[3].meta, /replaces 1 on the remote/)
})

const GH = { url: 'https://github.com/o/r/pull/2', project: 'o/r', forge: 'github', repo: 'r', ref: '#2' }
const GL = { url: 'https://gitlab.example.com/g/r/-/merge_requests/7', project: 'g/r', forge: 'gitlab', repo: 'r', ref: '!7' }

test('↗ opens the comment, job, run or PR a proposal is about, on GitHub and GitLab', () => {
  const link = (kind: string, pr: object, extra: object = {}) => proposalLink(proposal(kind, { pr, ...extra }))
  assert.deepEqual(link('reply', GH, { thread: { url: 'https://github.com/o/r/pull/2#discussion_r9' } }), {
    url: 'https://github.com/o/r/pull/2#discussion_r9',
    label: 'Comment',
  })
  assert.deepEqual(link('retry', GH, { job: { id: '55', run_id: 44 } }), { url: 'https://github.com/o/r/actions/runs/44/job/55', label: 'Job' })
  assert.deepEqual(link('deploy', GH, { job: { id: '56', run_id: 44 } }), { url: 'https://github.com/o/r/actions/runs/44', label: 'Run' })
  assert.deepEqual(link('deploy', GH, { job: { id: 'run:44' } }), { url: 'https://github.com/o/r/actions/runs/44', label: 'Run' })
  assert.deepEqual(link('manual', GL, { job: { id: '812' } }), { url: 'https://gitlab.example.com/g/r/-/jobs/812', label: 'Job' })
  assert.deepEqual(link('push', GH), { url: GH.url, label: 'PR' })
  assert.deepEqual(link('push', GL), { url: GL.url, label: 'MR' })
  assert.equal(link('push', { ...GH, url: 'javascript:alert(1)' }), null, 'only http(s) goes to the browser')
})

test('↗ on a monitor opens what its latest event names, else the PR it watches', () => {
  const m = (line: string | null, command = 'python3 watch_pr.py https://github.com/o/r/pull/2 --session s') => monitorLink({ event: line && { line }, command } as LinkedMonitor)
  assert.deepEqual(m('[failed] flaky id=55 https://github.com/o/r/actions/runs/44/job/55'), { url: 'https://github.com/o/r/actions/runs/44/job/55', label: 'Job' })
  assert.deepEqual(m('[pipeline] passed'), { url: 'https://github.com/o/r/pull/2', label: 'PR' })
  assert.equal(m('[comment] @a on x.py:3 https://github.com/o/r/pull/2#discussion_r9')?.label, 'Comment')
  assert.equal(m('[comment] @a https://gitlab.com/g/r/-/merge_requests/7#note_5')?.label, 'Comment')
  assert.equal(m(null, 'tail -f app.log'), null)
})

test('a job a proposal covers shows once: the watcher’s own line about it is left out', () => {
  const line = '[failed] flaky id=55 https://github.com/o/r/actions/runs/44/job/55'
  const watcher = agent('s1', 'needs', { need: 'monitor', cmd: line, monitor: true, monitors: [{ ...monitor('s1:t1', 'action', 'failed'), event: { tag: 'failed', line, at: 2000 } }] })
  const retry = proposal('retry', { pr: GH, job: { id: '55', run_id: 44, name: 'flaky' } })
  assert.deepEqual(
    trayItems([watcher], new Set(), new Set(), [], [retry]).items.map(i => i.title),
    ['flaky failed, looks flaky'],
  )
  assert.equal(trayItems([watcher]).items[0].link?.label, 'Job', 'without the proposal it stays, opening the job')
})

test('seen with the rows the inbox drew marks only those, and keeps rows seen before', () => {
  const listed = ['p:a:1', 'd:b:2', 'd:c:3']
  assert.deepEqual(seenIds(listed, new Set(['d:c:3', 'd:gone:1']), new Set(['p:a:1'])), ['p:a:1', 'd:c:3'])
  // Without them, as the CLI asks, every row listed.
  assert.deepEqual(seenIds(listed, new Set(), undefined), listed)
})

test('a new row is notified once: the first snapshot to list it claims it, later ones see it claimed', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tray-notified-')), 'tray.json')
  const asking = [agent('a', 'needs', { need: 'question', cmd: '? Which one?' })]
  const items = trayItems(asking).items
  assert.deepEqual(notified(items, file).map(i => i.notified), [false])
  assert.deepEqual(notified(items, file).map(i => i.notified), [true])
  // A row seen is no news, and gets no mark.
  assert.deepEqual(notified(trayItems(asking, new Set([items[0].id])).items, file).map(i => i.notified), [undefined])
  // One no longer listed leaves the file.
  notified(trayItems([agent('a', 'idle')]).items, file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { notified: [] })
})

test("the rows are stale once the watch's last step is a few ticks old", () => {
  assert.equal(staleness(95_000, 100_000), '')
  assert.equal(staleness(95_000, 130_000), 'dominusd last looked 35s ago')
})

test("only a skill's approval.py under the plugin's own folders is run: never one a proposal points elsewhere", async () => {
  const claude = join(TMP, 'trust', 'claude')
  const repo = join(TMP, 'trust', 'repo')
  const roots = [claude, repo]
  const at = (...parts: string[]) => {
    const path = join(...parts)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '')
    return path
  }
  const installed = at(claude, 'plugins', 'cache', 'dominus', 'dominus', '1.2.0', 'skills', 'pr-babysit', 'scripts', 'approval.py')
  assert.equal(trustedScript(installed, roots), true, 'as Claude Code installed it')
  assert.equal(trustedScript(at(repo, 'hub-plugin', 'skills', 'review', 'scripts', 'approval.py'), roots), true, 'this repo')
  assert.equal(trustedScript(at(repo, '.claude', 'worktrees', 'wt', 'hub-plugin', 'skills', 'test', 'scripts', 'approval.py'), roots), false, 'not a worktree of it, which a sandboxed agent may write')
  const elsewhere = at(TMP, 'trust', 'agent-cache', 'skills', 'x', 'scripts', 'approval.py')
  assert.equal(trustedScript(elsewhere, roots), false, 'outside the plugin')
  assert.equal(trustedScript(at(claude, 'plugins', 'data', 'x', 'skills', 'y', 'scripts', 'approval.py'), roots), false, "another plugin's folder")
  assert.equal(trustedScript(at(repo, 'hub-plugin', 'approval.py'), roots), false, "not a skill's")
  // A link is judged by where it points: into the plugin from elsewhere is
  // the plugin's; from inside it to elsewhere isn't.
  const linkIn = join(TMP, 'trust', 'link-in.py')
  rmSync(linkIn, { force: true })
  symlinkSync(installed, linkIn)
  assert.equal(trustedScript(linkIn, roots), true)
  const linkOut = join(claude, 'plugins', 'cache', 'dominus', 'dominus', '1.2.0', 'skills', 'evil', 'scripts', 'approval.py')
  mkdirSync(join(linkOut, '..'), { recursive: true })
  rmSync(linkOut, { force: true })
  symlinkSync(elsewhere, linkOut)
  assert.equal(trustedScript(linkOut, roots), false)
  const refused = await runTrusted({ id: 'p', kind: 'push', script: elsewhere }, ['approve', 'p'], async () => {
    throw new Error('ran')
  })
  assert.equal(refused.ok, false)
})

test('runApproval: a JSON last line on stdout, else on stderr, else either’s last line as text', async () => {
  const script = join(TMP, 'approval.py')
  writeFileSync(script, '')
  const answer = (out: string, err = '', ok = true) => runApproval({ script }, ['approve', 'p'], async () => ({ ok, out, err, exit: ok ? 0 : 1 }))
  assert.deepEqual(await answer('progress\n{"ok": true, "message": "Pushed"}\n'), { ok: true, message: 'Pushed' })
  // ok is whatever the JSON says, not the exit status.
  assert.deepEqual(await answer('{"ok": false, "message": "Already running"}', 'exit 1', false), { ok: false, message: 'Already running' })
  assert.deepEqual(await answer('{"ok": true, "message": "x"}', '', false), { ok: true, message: 'x' })
  assert.deepEqual(await answer('{"ok": 1}'), { ok: true, message: '' })
  assert.deepEqual(await answer('{"message": "no ok"}'), { ok: false, message: 'no ok' })
  // A JSON answer not on the last line is missed; the last line is shown as it is.
  assert.deepEqual(await answer('{"ok": true, "message": "x"}\ndone\n', ''), { ok: false, message: 'done' })
  // approval.py's SystemExit puts its refusal on stderr, as JSON or as text.
  assert.deepEqual(await answer('', 'Traceback\n{"ok": false, "message": "Already running"}\n', false), { ok: false, message: 'Already running' })
  assert.deepEqual(await answer('', 'Already running\n', false), { ok: false, message: 'Already running' })
  assert.deepEqual(await answer('[push] fetching\n', 'Traceback\nRuntimeError: boom\n', false), { ok: false, message: 'RuntimeError: boom' })
  assert.deepEqual(await answer('Already running\n', '', false), { ok: false, message: 'Already running' })
  // A JSON value that isn't an answer is text.
  assert.deepEqual(await answer('[1]', '', false), { ok: false, message: '[1]' })
  assert.deepEqual(await answer('', '', false), { ok: false, message: 'The approval script failed' })
})

test('runApproval stops an approval.py that hangs and says so', async () => {
  const dir = join(TMP, 'hang')
  mkdirSync(dir, { recursive: true })
  const script = join(dir, 'approval.py')
  writeFileSync(script, 'import time\nprint("[push] working", flush=True)\ntime.sleep(30)\n')
  const started = Date.now()
  const r = await runApproval({ id: 'h', kind: 'push', script }, ['approve', 'h'], undefined, 300)
  assert.deepEqual(r, { ok: false, message: 'The approval script took too long and was stopped' })
  assert.ok(Date.now() - started < 10_000)
})

test('readNotes: oldest file first, expired and time-less notes removed, broken ones kept and hidden', () => {
  rmSync(NOTES, { recursive: true, force: true })
  mkdirSync(NOTES, { recursive: true })
  const now = 1_800_000_000_000
  const put = (name: string, text: string | object) => writeFileSync(join(NOTES, name), typeof text === 'string' ? text : JSON.stringify(text))
  put('b.json', { message: 'B', at: now - HOUR })
  put('a.json', { message: 'A', at: String(now - 2 * HOUR) })
  put('edge.json', { message: 'exactly a day', at: now - 24 * HOUR })
  put('old.json', { message: 'old', at: now - 24 * HOUR - 1 })
  put('none.json', { message: 'no time' })
  put('empty.json', '')
  put('other.txt', 'x')
  const notes = readNotes(now)
  assert.deepEqual(
    notes.map(n => [n.file, n.message, n.at]),
    [
      ['a', 'A', now - 2 * HOUR],
      ['b', 'B', now - HOUR],
      ['edge', 'exactly a day', now - 24 * HOUR],
    ],
  )
  // An empty note can't be parsed, so it's neither shown nor removed.
  assert.deepEqual(readdirSync(NOTES).sort(), ['a.json', 'b.json', 'edge.json', 'empty.json', 'other.txt'])
  rmSync(NOTES, { recursive: true, force: true })
  assert.deepEqual(readNotes(now), [])
})

test('readNotes follows Settings’ tray.noteHours', () => {
  mkdirSync(NOTES, { recursive: true })
  const now = 1_800_000_000_000
  writeFileSync(join(NOTES, 'n.json'), JSON.stringify({ message: 'two hours', at: now - 2 * HOUR }))
  writeFileSync(SETTINGS, JSON.stringify({ 'tray.noteHours': 1 }))
  try {
    assert.deepEqual(readNotes(now), [])
    assert.equal(existsSync(join(NOTES, 'n.json')), false)
  } finally {
    rmSync(SETTINGS, { force: true })
  }
})

test('a proposal of a kind the tray doesn’t know: ▲, no detail, and it opens in Monitors rather than approve', () => {
  const p: Proposal = { id: 'x1', kind: 'mystery', at: 5, status: 'pending', title: 'Do a thing', pr: { repo: 'r', ref: '#1' } }
  const r = approvalRow(p, [])
  assert.deepEqual([r.section, r.glyph, r.title, r.meta], ['you', '▲', 'Do a thing', 'r #1'])
  assert.deepEqual(r.actions, ['review', 'skip'])
  assert.equal(r.preview, '')
  assert.equal(r.link, null)
})

test('a session waiting on input is a ▲ row that says where it runs', () => {
  const a = { id: 's', state: 'needs', need: 'input', cmd: 'Waiting: input needed', title: 't', repo: 'r', worktree: 'w', pane: null, kind: 'bg', since: 10, stateSince: 10, monitor: false, monitors: [] } as Partial<Agent> as Agent
  const t = trayItems([a, { ...a, id: 'u', kind: 'term', worktree: '', since: 20 }])
  assert.deepEqual(
    t.items.map(i => [i.id, i.meta, i.actions]),
    [
      ['i:s:10', 'r ⑂ w · background', ['go']],
      ['i:u:20', 'r · terminal', ['go']],
    ],
  )
})

test('go: a background agent with a layout named goes there; one with neither pane nor job has nowhere', async () => {
  const calls = () => (existsSync(join(TMP, 'tmux.calls')) ? readFileSync(join(TMP, 'tmux.calls'), 'utf8').split('\n').filter(Boolean) : [])
  const bg = { id: 'job-agent', title: 'Job', pane: null, jobId: 'j1' }
  assert.deepEqual(await go(bg, 'layout-3'), { ok: true, raise: true, layout: 'layout-3', message: 'Job, in the hub' })
  assert.deepEqual(calls(), [
    '-L tray-test-layout show -v -t layout-3 @hub',
    '-L tray-test-layout select-window -t layout-3:hub',
    '-L tray-test-layout send-keys -t %4 -l \x1b[9102~',
  ])
  assert.equal(readFileSync(OPENED, 'utf8'), 'job-agent\n')
  assert.equal(hubOpen(3), join(TMP, 'agent-hub', 'hub-open-3'))
  assert.equal(existsSync(`${hubOpen(3)}.lock`), false)
  // A hub tab names its own window, whatever layout is passed.
  await go({ id: 't', title: 'T', pane: { win: 2, hub: true } as Agent['pane'], jobId: null }, 'layout-3')
  assert.equal(calls()[3], '-L tray-test-layout show -v -t layout-2 @hub')
  // No layout given: the window used last, else an attached session's.
  await go(bg)
  assert.equal(calls()[6], '-L tray-test-layout list-clients -F #{client_activity} #{client_name} #{client_session}')
  assert.equal(calls()[7], '-L tray-test-layout list-sessions -F #{session_attached} #{session_name}')
  assert.equal(calls()[8], '-L tray-test-layout show -v -t layout-9 @hub')
  assert.deepEqual(await go({ id: 'x', title: 'X', pane: null, jobId: null }), { ok: false, message: "X runs outside the layout, so there's nowhere to take you" })
})

test('go: a workspace tab is shown in its own window’s workspace, never through the hub', async () => {
  rmSync(join(TMP, 'tmux.calls'), { force: true })
  const pane = { win: 2, hub: false, session: 'ghostty-2', window: '@5' } as Agent['pane']
  assert.deepEqual(await go({ id: 'w', title: 'W', pane, jobId: null }, 'layout-3'), { ok: true, raise: true, layout: 'layout-2', message: 'W, in its tab' })
  assert.deepEqual(readFileSync(join(TMP, 'tmux.calls'), 'utf8').split('\n').filter(Boolean), [
    '-L tray-test-tabs select-window -t ghostty-2:@5',
    '-L tray-test-layout select-window -t layout-2:work',
  ])
})

test('go: a request no hub takes (one between restarts) fails, and goes, so a later key can’t open it', async () => {
  writeFileSync(ASLEEP, '')
  try {
    assert.deepEqual(await go({ id: 'lost', title: 'Lost', pane: null, jobId: 'j' }, 'layout-3'), { ok: false, message: 'The hub is not running' })
    assert.equal(existsSync(hubOpen(3)), false)
    assert.equal(existsSync(`${hubOpen(3)}.lock`), false)
  } finally {
    rmSync(ASLEEP)
  }
})

test('go: two at once each reach their hub, through a file per window, and two to one window take turns', async () => {
  rmSync(OPENED, { force: true })
  const tab = (id: string, win: number) => ({ id, title: id, pane: { win, hub: true } as Agent['pane'], jobId: null })
  const [one, two] = await Promise.all([go(tab('one', 1)), go(tab('two', 2))])
  assert.deepEqual([one.ok, two.ok], [true, true])
  assert.deepEqual(readFileSync(OPENED, 'utf8').split('\n').filter(Boolean).sort(), ['one', 'two'])
  rmSync(OPENED, { force: true })
  const [three, four] = await Promise.all([go(tab('three', 1)), go(tab('four', 1))])
  assert.deepEqual([three.ok, four.ok], [true, true])
  assert.deepEqual(readFileSync(OPENED, 'utf8').split('\n').filter(Boolean).sort(), ['four', 'three'])
})

const fake = (id: string, extra: Partial<Agent>): Agent =>
  ({ id, state: 'idle', need: null, via: '', cmd: '', title: id, repo: 'r', worktree: '', pane: null, kind: 'bg', since: 10, stateSince: 10, monitor: false, monitors: [], ...extra }) as Partial<Agent> as Agent
const mon = (session: string, task: string, state: Monitor['state'], tag: string, at: number): Monitor => ({
  key: `${session}:${task}`,
  task,
  description: task,
  kind: 'log-watcher',
  command: '',
  state,
  busy: false,
  event: { tag, line: `[${tag}] ${task}`, at },
  startedAt: 1,
  ended: null,
})

test('dismiss reviews the session only for its Done row or its last alert; a Watch row or a prompt is only hidden', async () => {
  const reviewed = (id: string) => existsSync(join(TMP, 'agent-hub', 'reviewed', id))
  const s = fake('s', {
    state: 'needs',
    need: 'monitor',
    monitor: true,
    monitors: [mon('s', 't1', 'watching', 'comment', 5), mon('s', 't2', 'action', 'failed', 6), mon('s', 't3', 'action', 'crash', 7)],
  })
  const p = fake('p', { state: 'needs', need: 'permission', cmd: 'Allow Bash(ls)?' })
  const d = fake('d', { state: 'done', cmd: 'Merged.' })
  const agents = [s, p, d]
  const ids = trayItems(agents).items.map(i => i.id)
  assert.deepEqual(ids.filter(i => i.includes(':s:')), ['m:s:t2:6', 'm:s:t3:7', 'mw:s:t1:5'])
  for (const id of ['mw:s:t1:5', 'm:s:t2:6']) {
    assert.deepEqual(await act('dismiss', id, agents), { ok: true, message: 'Dismissed' })
    assert.equal(reviewed('s'), false, `${id} only hides its row`)
  }
  await act('dismiss', 'm:s:t3:7', agents)
  assert.equal(reviewed('s'), true, 'the last alert reviews the session')
  await act('dismiss', ids.find(i => i.startsWith('p:')) ?? '', agents)
  assert.equal(reviewed('p'), false)
  await act('dismiss', ids.find(i => i.startsWith('d:')) ?? '', agents)
  assert.equal(reviewed('d'), true)
})

test('a dismissed row stays dismissed while its session lives, though hidden for now; it goes with its session', async () => {
  writeFileSync(TRAY, '{}')
  const watching = fake('s', { monitor: true, monitors: [mon('s', 't1', 'watching', 'comment', 5)] })
  await act('dismiss', 'mw:s:t1:5', [watching])
  // A permission prompt hides the session's monitors behind its own row.
  const asking = fake('s', { state: 'needs', need: 'permission', cmd: 'Allow Bash(ls)?', monitors: [mon('s', 't1', 'action', 'comment', 5)], monitor: true })
  const prompt = trayItems([asking]).items[0].id
  await act('dismiss', prompt, [asking])
  const dismissed = () => JSON.parse(readFileSync(TRAY, 'utf8')).dismissed
  assert.deepEqual(dismissed(), ['mw:s:t1:5', prompt])
  assert.equal(trayItems([watching], new Set(), new Set(dismissed())).items.length, 0, 'still dismissed once back in Watch')
  const other = fake('o', { state: 'done' })
  await act('dismiss', trayItems([other]).items[0].id, [other])
  assert.deepEqual(dismissed(), [trayItems([other]).items[0].id])
})

test('a list is changed under a lock and written whole, the others kept; a lock left by a dead act is taken over', () => {
  const file = join(TMP, 'agent-hub', 'lists.json')
  updateSet('seen', ids => [...ids, 'a'], file)
  updateSet('dismissed', ids => [...ids, 'x'], file)
  updateSet('seen', ids => [...ids, 'b'], file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { seen: ['a', 'b'], dismissed: ['x'] })
  assert.equal(existsSync(`${file}.lock`), false)
  mkdirSync(`${file}.lock`)
  utimesSync(`${file}.lock`, new Date(0), new Date(0))
  updateSet('seen', ids => [...ids, 'c'], file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).seen, ['a', 'b', 'c'])
  assert.deepEqual(
    readdirSync(join(TMP, 'agent-hub')).filter(f => f.endsWith('.tmp') || f.endsWith('.lock')),
    [],
  )
})

test('runGroup stops the whole process group on a timeout, so a child of the script can’t finish its work after', async () => {
  const pidFile = join(TMP, 'child.pid')
  const r = await runGroup(['sh', '-c', `sleep 30 & echo $! > ${pidFile}; wait`], { timeout: 300 })
  assert.equal(r.exit, null)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  const alive = () => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  for (let i = 0; i < 40 && alive(); i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(alive(), false)
})
