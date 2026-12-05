// Contract: approval.py's proposal files (made for real against a fake
// gh/glab) are the rows tray.ts makes, with the buttons Settings allows.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { test } from 'node:test'

import { needs } from '../fixtures/shell/lib.mjs'
import { GL_URL, URL, forgeBox, proposed, py, repo, trayProbe } from '../fixtures/shell/python.mjs'

const skipPython = needs('python3')
test('approval.py’s proposals of each kind are the tray rows tray.ts makes of them', { skip: skipPython }, () => {
  const box = forgeBox('contract-approvals')
  try {
    writeFileSync(
      box.env.FAKE_REPLIES,
      JSON.stringify({
        'repos/u/gad/pulls/comments/55': { user: { login: 'alice' }, path: 'src/auth.py', line: 42, body: 'Cache first?', html_url: `${URL}#discussion_r55` },
        'repos/u/gad/pulls/comments/56': { user: { login: 'bob' }, body: 'Why?', html_url: `${URL}#discussion_r56` },
        'repos/u/gad/actions/jobs/77': { name: 'build', run_id: 555 },
        'repos/u/gad/actions/jobs/78': { name: 'lint', run_id: 555 },
        'repos/u/gad/actions/jobs/78/rerun': 'fail',
        'repos/u/gad/actions/jobs/88': { name: 'deploy-prod', run_id: 556 },
        'repos/u/gad/actions/runs/556/pending_deployments': [{ environment: { id: 1, name: 'prod' }, current_user_can_approve: true }],
        'projects/g%2Fproj/jobs/99': { name: 'e2e', stage: 'test' },
      }),
    )
    const ids = {}
    ids.reply = proposed(py(box, 'approval.py', 'propose', 'reply', URL, '--session', 's1', '--comment', 'rc:55', '--body', 'Fixed in 3f9a1c2.'))
    ids.long = proposed(py(box, 'approval.py', 'propose', 'reply', URL, '--session', 's1', '--comment', 'rc:56', '--body', 'x'.repeat(201)))
    ids.retry = proposed(py(box, 'approval.py', 'propose', 'retry', URL, '--session', 's1', '--job', '77', '--name', 'build', '--reason', 'runner lost'))
    // A manual job on GitHub is a deployment approval.
    ids.deploy = proposed(py(box, 'approval.py', 'propose', 'manual', URL, '--session', 's1', '--job', '88', '--name', 'deploy-prod'))
    ids.manual = proposed(py(box, 'approval.py', 'propose', 'manual', GL_URL, '--session', 's2', '--job', '99', '--name', 'e2e', '--stage', 'test'))
    repo(box)
    ids.push = proposed(py(box, 'approval.py', 'propose', 'push', URL, '--session', 's1', '--check', 'lint=ok'))
    // Auto retry, whose rerun the forge refuses: a failed proposal.
    box.settings({ 'approvals.retry': 'auto' })
    const failed = py(box, 'approval.py', 'propose', 'retry', URL, '--session', 's1', '--job', '78', '--name', 'lint')
    assert.equal(failed.status, 1)
    ids.failed = proposed(failed)
    box.settings({})
    // A rejected one leaves the tray.
    assert.equal(py(box, 'approval.py', 'reject', ids.long).status, 0)

    const { approvals, items, counts, links } = trayProbe(box)
    assert.deepEqual(
      approvals.map(p => [p.id, p.kind, p.status]),
      [
        [ids.reply, 'reply', 'pending'],
        [ids.retry, 'retry', 'pending'],
        [ids.deploy, 'deploy', 'pending'],
        [ids.manual, 'manual', 'pending'],
        [ids.push, 'push', 'pending'],
        [ids.failed, 'retry', 'failed'],
      ],
    )
    const row = id => items.find(it => it.approval === id)
    assert.deepEqual(row(ids.reply), {
      section: 'you',
      glyph: '↩',
      id: `a:${ids.reply}`,
      agent: 'claude-1',
      title: 'Reply to @alice on src/auth.py:42',
      meta: 'gad #91 · babysit · reply',
      actions: ['post', 'edit', 'skip'],
      kind: 'reply',
      approval: ids.reply,
      link: { url: `${URL}#discussion_r55`, label: 'Comment' },
      preview: 'Fixed in 3f9a1c2.',
      new: true,
    })
    assert.deepEqual(row(ids.retry), {
      section: 'broke',
      glyph: '✗',
      id: `a:${ids.retry}`,
      agent: 'claude-1',
      title: 'build failed, looks flaky',
      meta: 'gad #91 · runner lost',
      actions: ['retry', 'go'],
      kind: 'retry',
      approval: ids.retry,
      link: { url: 'https://github.com/u/gad/actions/runs/555/job/77', label: 'Job' },
      preview: '',
      new: true,
    })
    assert.deepEqual(
      [row(ids.deploy).title, row(ids.deploy).meta, row(ids.deploy).actions, row(ids.deploy).link, row(ids.deploy).glyph, row(ids.deploy).section],
      ['Approve deploy-prod (prod)', 'gad #91 · deployment', ['approve', 'skip'], { url: 'https://github.com/u/gad/actions/runs/556', label: 'Run' }, '▶', 'you'],
    )
    assert.deepEqual(
      [row(ids.manual).title, row(ids.manual).meta, row(ids.manual).actions, row(ids.manual).link],
      ['Run e2e', 'proj !5 · test stage', ['run', 'skip'], { url: 'https://gitlab.com/g/proj/-/jobs/99', label: 'Job' }],
    )
    assert.deepEqual(
      [row(ids.push).title, row(ids.push).meta, row(ids.push).actions, row(ids.push).link, row(ids.push).glyph],
      ['Push 2 commits to feat', 'gad #91 · babysit/91 → origin/feat · +2 −1', ['push', 'review', 'go'], { url: URL, label: 'PR' }, '↑'],
    )
    const f = items.find(it => it.id === `af:${ids.failed}`)
    assert.deepEqual([f.section, f.glyph, f.title, f.meta, f.actions], ['broke', '✗', 'Retry lint failed', 'gad #91 · HTTP 422: Unprocessable', ['again', 'go', 'dismiss']])
    assert.deepEqual(counts, { you: 4, broke: 2, work: 0, watch: 0, done: 0 })
    assert.equal(links.length, 6)
  } finally {
    box.cleanup()
  }
})

test('with Approvals › Also show buttons off, a proposal row only opens the popup or the session', { skip: skipPython }, () => {
  const box = forgeBox('contract-approvals')
  try {
    writeFileSync(box.env.FAKE_REPLIES, JSON.stringify({ 'repos/u/gad/pulls/comments/55': { user: { login: 'alice' }, body: 'Hm', html_url: `${URL}#discussion_r55` } }))
    proposed(py(box, 'approval.py', 'propose', 'reply', URL, '--session', 's1', '--comment', 'rc:55', '--body', 'Done.'))
    box.settings({ 'approvals.trayButtons': false })
    assert.deepEqual(trayProbe(box).items[0].actions, ['review', 'go'])
  } finally {
    box.cleanup()
  }
})
