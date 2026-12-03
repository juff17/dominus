// Contract: watch_pr.py's event lines, as Monitor notifications, are what
// the hub's model and the tray read: their links, and the rows they make.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, sandbox } from '../harness.mjs'
import { HERE as FIXTURES, SCRIPTS, needs, nodeJson } from '../fixtures/shell/lib.mjs'
import { URL } from '../fixtures/shell/python.mjs'

const skipPython = needs('python3')
const SHA = 'abcdef0123456789'
const check = (id, name, status, extra = {}) => ({
  id,
  name,
  group: 'ci',
  job: name,
  status,
  url: `https://github.com/u/gad/actions/runs/555/job/${id}`,
  waited: 0,
  started: null,
  finished: null,
  allow_failure: false,
  ...extra,
})

function report(box, snap) {
  const file = box.write('snap.json', { sha: SHA, branch: 'feat', base: 'main', reviews: [], comments: [], ...snap })
  const r = spawnSync('python3', ['-I', join(FIXTURES, 'watch_pr_report.py'), SCRIPTS, file, 'me'], { env: box.env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.split('\n').filter(Boolean)
}

// The notification Claude Code writes into the transcript for a Monitor
// event, its text HTML-escaped as it is there.
const htmlEscape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const notification = (task, lines) =>
  `<task-notification>\n<task-id>${task}</task-id>\n<summary>Monitor event: "babysit #91"</summary>\n<event>${htmlEscape(lines.join('\n'))}</event>\n</task-notification>`

test('watch_pr.py’s event lines survive parseNotification, and monitorLink finds each one’s address', { skip: skipPython }, () => {
  const box = sandbox('contract-events')
  try {
    const lines = report(box, {
      checks: [check(77, 'build', 'failed'), check(78, 'deploy', 'manual'), check(79, 'test', 'pending', { waited: 45 })],
      comments: [{ id: 'rc:55', author: 'alice', where: 'src/a.py:3', body: 'Use "x" & <y>', url: `${URL}#discussion_r55`, resolved: false }],
    })
    assert.deepEqual(lines, [
      '[failed] build id=77 https://github.com/u/gad/actions/runs/555/job/77 | ci ✗',
      '[manual] deploy id=78 https://github.com/u/gad/actions/runs/555/job/78 | ci ✗',
      '[stuck] test has waited 45 min for a runner id=79 https://github.com/u/gad/actions/runs/555/job/79 | ci ✗',
      `[comment] @alice on src/a.py:3: "Use "x" & <y>" id=rc:55 ${URL}#discussion_r55`,
    ])
    const got = nodeJson(
      box,
      `const m = await import(${JSON.stringify(join(CONF, 'agents/transcript.ts'))})
const t = await import(${JSON.stringify(join(CONF, 'services/inbox/links.ts'))})
const n = m.parseNotification(${JSON.stringify(notification('bx7', lines))})
console.log(JSON.stringify({ n, links: n.lines.map(line => t.monitorLink({ event: { line } })), watched: t.monitorLink({ command: 'python3 watch_pr.py ${URL} --session s1' }) }))`,
    )
    assert.deepEqual(got.n, { id: 'bx7', ids: ['bx7'], summary: 'Monitor event: "babysit #91"', lines })
    assert.deepEqual(got.links, [
      { url: 'https://github.com/u/gad/actions/runs/555/job/77', label: 'Job' },
      { url: 'https://github.com/u/gad/actions/runs/555/job/78', label: 'Job' },
      { url: 'https://github.com/u/gad/actions/runs/555/job/79', label: 'Job' },
      { url: `${URL}#discussion_r55`, label: 'Comment' },
    ])
    assert.deepEqual(got.watched, { url: URL, label: 'PR' })
  } finally {
    box.cleanup()
  }
})

test('a [failed] event makes the babysit a ✗ row, which a retry proposal for the same id= replaces', { skip: skipPython }, () => {
  const box = sandbox('contract-events')
  try {
    const [line] = report(box, { checks: [check(77, 'build', 'failed'), check(78, 'test', 'running')] })
    assert.equal(line, '[failed] build id=77 https://github.com/u/gad/actions/runs/555/job/77 | ci ✗')
    const at = '2026-11-09T12:00:00.000Z'
    const entries = [
      { type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Monitor', input: { description: 'babysit #91', command: `python3 watch_pr.py ${URL} --session s1` } }] } },
      { type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Monitor started as task bx7' }] } },
      { type: 'user', timestamp: '2026-11-09T12:01:00.000Z', message: { content: notification('bx7', [line]) } },
    ]
    const retry = { id: '1-retry-aa', kind: 'retry', status: 'pending', at: 1, title: 'Retry build', pr: { url: URL, project: 'u/gad', forge: 'github', repo: 'gad', ref: '#91' }, job: { id: '77', name: 'build', run_id: 555, reason: '' }, claude_session: 'claude-1' }
    const got = nodeJson(
      box,
      `const m = await import(${JSON.stringify(join(CONF, 'agents/transcript.ts'))})
const tray = await import(${JSON.stringify(join(CONF, 'services/inbox/items.ts'))})
const c = await import(${JSON.stringify(join(CONF, 'agents/classify.ts'))})
const t = m.emptyTranscript()
for (const e of ${JSON.stringify(entries)}) m.addEntry(t, e)
const now = Date.parse('2026-11-09T12:02:00.000Z')
const a = c.classify({ session: { sessionId: 'claude-1', pid: 1, cwd: '/home/u/gad', status: 'idle', startedAt: 0, statusUpdatedAt: 0 }, t, alive: () => true, now })
const strip = out => out.items.map(({ since, age, agent, ...it }) => it)
console.log(JSON.stringify({
  agent: { state: a.state, need: a.need, cmd: a.cmd, monitor: a.monitors.map(x => ({ state: x.state, kind: x.kind, event: x.event })) },
  alone: strip(tray.trayItems([a], new Set(), new Set(), [], [], now)),
  proposed: strip(tray.trayItems([a], new Set(), new Set(), [], [${JSON.stringify(retry)}], now)),
}))`,
    )
    assert.deepEqual(got.agent, {
      state: 'needs',
      need: 'monitor',
      cmd: line,
      monitor: [{ state: 'action', kind: 'pr-babysit', event: { line, tag: 'failed', at: Date.parse('2026-11-09T12:01:00.000Z') } }],
    })
    assert.deepEqual(got.alone, [
      {
        section: 'broke',
        glyph: '✗',
        id: `m:claude-1:bx7:${Date.parse('2026-11-09T12:01:00.000Z')}`,
        title: line,
        meta: 'gad · babysit #91',
        actions: ['go'],
        link: { url: 'https://github.com/u/gad/actions/runs/555/job/77', label: 'Job' },
        new: true,
      },
    ])
    // The proposal stands in for the watcher's line about job 77.
    assert.deepEqual(
      got.proposed.map(it => it.id),
      ['a:1-retry-aa'],
    )
  } finally {
    box.cleanup()
  }
})

// The tray's rows for one babysit whose Monitor told `line`, with these
// approvals pending: the ids of the rows it shows.
function trayIds(box, line, approvals) {
  const at = '2026-11-09T12:00:00.000Z'
  const entries = [
    { type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Monitor', input: { description: 'babysit #91', command: `python3 watch_pr.py ${URL} --session s1` } }] } },
    { type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Monitor started as task bx7' }] } },
    { type: 'user', timestamp: '2026-11-09T12:01:00.000Z', message: { content: notification('bx7', [line]) } },
  ]
  return nodeJson(
    box,
    `const m = await import(${JSON.stringify(join(CONF, 'agents/transcript.ts'))})
const tray = await import(${JSON.stringify(join(CONF, 'services/inbox/items.ts'))})
const c = await import(${JSON.stringify(join(CONF, 'agents/classify.ts'))})
const t = m.emptyTranscript()
for (const e of ${JSON.stringify(entries)}) m.addEntry(t, e)
const now = Date.parse('2026-11-09T12:02:00.000Z')
const a = c.classify({ session: { sessionId: 'claude-1', pid: 1, cwd: '/home/u/gad', status: 'idle', startedAt: 0, statusUpdatedAt: 0 }, t, alive: () => true, now })
console.log(JSON.stringify(tray.trayItems([a], new Set(), new Set(), [], ${JSON.stringify(approvals)}, now).items.map(it => it.id)))`,
  )
}

test('the tray hides only lines whose id= is a proposal’s job id, as a string', { skip: skipPython }, () => {
  // GitHub's job ids are numbers in watch_pr.py's events and strings in
  // approval.py's files (argparse); the tray compares them as strings, and
  // whole, so job 7 never hides job 77.
  const box = sandbox('contract-events')
  try {
    const lines = report(box, { checks: [check(77, 'build', 'failed'), check(79, 'test', 'pending', { waited: 45 })] })
    assert.deepEqual(lines.map(l => l.split(' ')[0]), ['[failed]', '[stuck]'])
    const proposal = (pid, id) => ({ id: pid, kind: 'retry', status: 'pending', at: 1, title: 'Retry', pr: { url: URL, project: 'u/gad', forge: 'github', repo: 'gad', ref: '#91' }, job: { id, name: 'build', run_id: 555, reason: '' }, claude_session: 'claude-1' })
    const row = `m:claude-1:bx7:${Date.parse('2026-11-09T12:01:00.000Z')}`
    for (const [line, id] of [[lines[0], 77], [lines[1], 79]]) {
      assert.deepEqual(trayIds(box, line, [proposal('1-retry-aa', String(id))]), ['a:1-retry-aa'], `${line} under a string id`)
      assert.deepEqual(trayIds(box, line, [proposal('1-retry-aa', id)]), ['a:1-retry-aa'], `${line} under a number id`)
      assert.deepEqual(trayIds(box, line, [proposal('1-retry-aa', '7')]), ['a:1-retry-aa', row], `${line} under job 7`)
      assert.deepEqual(trayIds(box, line, [proposal('1-retry-aa', '')]), ['a:1-retry-aa', row], `${line} under no job`)
    }
  } finally {
    box.cleanup()
  }
})
