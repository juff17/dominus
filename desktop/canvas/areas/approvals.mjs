import { ok, fail, PENDING, min, go } from '../world.mjs'
import { SCHEDULED, HANDED, HANDED_GONE, RETRY_FILES, put, find, change, drop, failed, answer, approved, refused, running, tick, tickAll, toTop, flag, shots, openMr, otherWork, ghComment, oldLine, extraAgent, readable, glReply, pipeRetry } from './approvals-data.mjs'

const main = ['reply', 'push', 'comment', 'rebase', 'open', 'jira']
const BAR = 'section[aria-label=Proposal] .ap-bar'
const DBAR = '.ap-dbar'
const SIDE = 'aside[aria-label="Waiting for you"]'
const open = async (t, name) => { await t.page.locator(`[data-proposal="${find(t.w, name).id}"]`).click(); await t.page.getByTestId('proposal-title').waitFor(); await t.settle(250) }
const jira = async t => { await open(t, 'jira'); await t.page.locator('.thumb img').first().waitFor() }
const only = (...names) => w => put(w, names)
const DIFF = 'GET /v1/proposals/*/diff'
const SCREENS = ['screens/approvals.tsx']
const BODY = [...SCREENS, 'screens/approval-body.tsx']
const VIEWER = [...SCREENS, 'changesviewer.tsx', 'diffview.tsx']
const FLAGS = [...VIEWER, 'flagview.tsx', 'flags.ts']
const THEIRS = 'Someone pushed to ENG-412-retry-checkouts since 3f9c2d1 (now 8b07e44); nothing was pushed'
const TOAST = '[data-testid=toast]'
const said = (id, title, when, name, button, message, o = {}) => ({
  id, title, when, crop: TOAST, pad: 16, ...o,
  act: async t => {
    if (find(t.w, name)) await open(t, name)
    if (find(t.w, name)?.push && button !== 'Reject' && button !== 'Dismiss') await tickAll(t)
    const verb = button === 'Reject' || button === 'Keep' ? 'POST /v1/proposals/*/reject' : button === 'Dismiss' ? 'DELETE /v1/proposals/*' : 'POST /v1/proposals/*/approve'
    t.reply(verb, typeof message === 'string' ? answer(o.isOk ?? false, message) : message)
    await t.button(button, { exact: true }).click()
    await t.page.getByTestId('toast').waitFor()
  },
  ...(o.act ? { act: o.act } : {}),
})
const good = (id, title, when, name, button, message, o = {}) => said(id, title, when, name, button, message, { ...o, isOk: true })
const menu = async t => { await t.button('More actions').click() }
const rebaseMore = w => { const detail = '1 new commit, onto main (+3), conflicts resolved'; const p = find(w, 'rebase'); change(w, 'rebase', { title: `${p.headline.subject} · Rebase + address review: ${detail}`, headline: { ...p.headline, action: 'Rebase + address review', detail }, alwaysPlaces: ['Automations › GitHub › Rebase, with conflicts', 'Automations › GitHub › Fix review comments'] }) }
const alter = (w, f) => { const was = w.replies[DIFF]; w.replies[DIFF] = r => { const a = was(r); return r.query.get('path') === RETRY_FILES[1].path ? ok(f(a.body)) : a } }
const KIND_WHY = { auth: 'This runs before the login check.', data: 'A second charge cannot be taken back.', contract: 'The API now needs a new header.', concurrency: 'Two tabs can pay at the same time.', errors: 'A failed refund is only logged.', rule: 'The ticket does not say who may retry.', unsure: 'I could not find who calls this.', conflict: 'I kept both sides of this conflict.', other: 'The name may be confusing.' }
const BOT = '### Coverage fell by 0.4%\n\n<table><tr><th>File</th><th>Before</th><th>Now</th></tr><tr><td>src/checkout/retry.ts</td><td>100%</td><td>82%</td></tr><tr><td>src/checkout/client.ts</td><td>91%</td><td>91%</td></tr></table>\n\n<details><summary>Lines with no test</summary>\n\n- [x] `retry.ts:6`\n- [ ] `retry.ts:17`\n\n</details>\n\n```ts\nthrow new ServerError(r.status)\n```\n\n> Run `npm run coverage` to see this on your machine. [How it is counted](https://example.com/coverage)'
const toDiff = t => t.page.locator('section[aria-label=Diff]').evaluate(e => e.scrollIntoView({ block: 'start' }))

export default {
  id: 'approvals', name: 'Approvals: waiting', prefix: 'Appr', hash: go({ screen: 'approvals' }),
  sections: [
    {
      id: 'list', title: 'What waits for you', about: 'Everything an agent wants to send under your name waits in this list. Pick one to read it and decide.', code: [...SCREENS, 'screens/approval-history.tsx', 'screens/approvals-scheduled.tsx', 'screens/moreactions.tsx'],
      boards: [
        { id: 'Waiting', title: 'A full list', when: 'Agents proposed six things, one job is scheduled and one was handed back.', size: [1440, 1000], world: w => put(w, main, [SCHEDULED(), HANDED()]) },
        { id: 'Ticket-First', title: 'Grouped by ticket name first', when: 'Name groups by puts the ticket before the PR in Settings.', crop: SIDE, world: w => { put(w, main); w.setting('approvals.groupBy', ['ticket', 'mr', 'branch']) } },
        { id: 'Rows', title: 'Rows that run, failed or have no repo', when: 'One approval runs, one failed, and one comes from a session that has ended.', crop: SIDE, world: w => { put(w, ['reply', 'push', 'rebase'], [otherWork.ended(), HANDED_GONE()]); change(w, 'reply', { isRunning: true }); change(w, 'push', failed(THEIRS)) } },
        { id: 'More-Menu', title: 'More actions open', when: 'You press the three dots on an approval.', crop: [960, 32, 480, 360], world: only(...main), act: async t => { await t.button('More actions').click() } },
        { id: 'Loading', title: 'The proposal is being read', when: 'The list is here and the first proposal has not answered yet.', world: only(...main), replies: { 'GET /v1/proposals/*': PENDING, 'GET /v1/approval-history': PENDING } },
        { id: 'Gone', title: 'The one you read was settled', when: 'Its agent withdrew the proposal while you had it open.', world: only(...main), act: async t => { drop(t.w, 'reply'); await t.snapshot() } },
        { id: 'Read-Failed', title: 'The proposal could not be read', when: 'Its file was removed and the list has not caught up.', world: only(...main), replies: { 'GET /v1/proposals/*': fail(404, 'That approval is gone') } },
        { id: 'Nothing', title: 'Nothing waits', when: 'No agent has proposed anything or left a note.', world: w => put(w, []) },
        { id: 'Narrow', title: 'A window of 1100 pixels', when: 'You make the window smaller, so the file tree shrinks.', size: [1100, 800], world: only('push', 'comment', 'rebase', 'open') },
        { id: 'Narrowest', title: 'The smallest window', when: 'The window is as narrow as it goes, so the list shrinks too.', size: [960, 600], world: only('push', 'comment', 'rebase', 'open') },
      ],
    },
    {
      id: 'push', title: 'Push commits', about: 'An agent has commits for a PR. You read every changed file before the push unlocks.', code: BODY, world: only('push', 'comment', 'rebase'),
      boards: [
        { id: 'Push', title: 'Push waiting', when: 'An agent fixed what a reviewer asked for and proposes the push.' },
        { id: 'Push-Reading', title: 'The diff is being read', when: 'The proposal is here and its diff is not yet.', replies: { [DIFF]: PENDING } },
        { id: 'Push-No-Diff', title: 'The diff could not be read', when: 'Git failed in the worktree, so the push stays locked.', replies: { [DIFF]: fail(422, "fatal: cannot change to '/home/dev/projects/api/.claude/worktrees/ENG-412-retry-checkouts': No such file or directory") } },
        { id: 'Push-No-Diff-Optional', title: 'No diff, and viewing is optional', when: 'Git failed, and View every file before a push is off in Settings.', clip: BAR, world: w => w.setting('approvals.requireViewed', false), replies: { [DIFF]: fail(422, 'git failed') } },
        { id: 'Push-Some-Viewed', title: 'One file viewed', when: 'You ticked the first file, which folds it.', act: async t => { await tick(t, 1) } },
        { id: 'Push-Unlocked', title: 'Every file viewed', when: 'You ticked All viewed, so Push unlocks.', act: tickAll },
        { id: 'Push-View-Optional', title: 'Viewing is optional', when: 'View every file before a push is off in Settings.', clip: BAR, world: w => w.setting('approvals.requireViewed', false) },
        { id: 'Push-Drop', title: 'One commit unticked', when: 'You do not want the second commit in this push.', clip: 'section[aria-label=Commits]', act: async t => { await t.page.locator('section[aria-label=Commits] input').nth(1).uncheck() } },
        { id: 'Push-Drop-All', title: 'Every commit unticked', when: 'Nothing is left to push, so Push is off.', crop: [520, 32, 920, 360], act: async t => { await tickAll(t); for (const n of [0, 1]) await t.page.locator('section[aria-label=Commits] input').nth(n).uncheck(); await toTop(t) } },
        { id: 'Push-Running', title: 'Push running', when: 'You approved the push and git is still sending it.', act: async t => { await tickAll(t); await running(t, 'push', 'Push') } },
        { id: 'Push-Done', title: 'Pushed', when: 'The push went through, and the next proposal opens.', act: async t => { await tickAll(t); await approved(t, 'push', `Pushed 2 commits to ENG-412-retry-checkouts, now at ${find(t.w, 'push').push.head.slice(0, 7)}`, 'Push') } },
        { id: 'Push-Handed', title: 'Handed back without a commit', when: 'You pushed with one commit unticked, so the agent rebuilds the branch and asks again.', act: async t => {
          await tickAll(t)
          await t.page.locator('section[aria-label=Commits] input').nth(1).uncheck()
          const message = 'Approved without 1 commit(s): the session drops them, checks and asks again'
          t.reply('POST /v1/proposals/*/approve', answer(true, message))
          await t.button('Push', { exact: true }).click()
          await t.page.getByTestId('toast').waitFor()
          change(t.w, 'push', { status: 'handed', result: { isOk: true, message, at: min(0) } })
          await t.snapshot()
        } },
        { id: 'Push-Failed', title: 'Push refused', when: 'Someone else pushed to the branch first.', act: async t => { await tickAll(t); await refused(t, 'push', THEIRS, 'Push') } },
        { id: 'Push-Again', title: 'Trying the push again', when: 'You pressed Try again on a push that failed.', world: w => change(w, 'push', failed(THEIRS)), act: async t => { await tickAll(t); await running(t, 'push', 'Try again') } },
        { id: 'Push-Cut-Off', title: 'Cut off part way', when: 'Dominus stopped while an earlier approval ran, so it asks you to check first.', clip: 'section[aria-label=Proposal] .stack > .banner', world: w => change(w, 'push', failed('An earlier approval of this was cut off part way; check the PR, then try again')) },
        said('Push-Moved', 'The branch moved: toast', 'The agent committed again after it proposed the push.', 'push', 'Push', 'ENG-412-retry-checkouts moved since the proposal (3f30761 → b81d0c4); propose it again'),
        said('Push-Other-Repo', 'The remote changed: toast', 'The remote of the worktree points at another repo now.', 'push', 'Push', 'origin points at another repo than when this was proposed; nothing was pushed'),
        said('Push-Other-Commits', 'Other commits would go: toast', 'The push would now take other commits off the branch than it said.', 'push', 'Push', 'The commits this push would take off the branch changed; propose it again'),
        said('Push-Slow', 'Out of time: toast', 'The checks before the push took too long, so it never started.', 'push', 'Push', 'Ran out of time before the push; nothing was sent'),
        { id: 'Push-Rejected', title: 'Rejected', when: 'You pressed Reject. It asks nothing, and the next proposal opens.', act: async t => { t.reply('POST /v1/proposals/*/reject', answer(true, 'Rejected')); await t.button('Reject').click(); await t.page.getByTestId('toast').waitFor(); drop(t.w, 'push'); await t.snapshot() } },
        { id: 'Push-Settled', title: 'Already settled elsewhere', when: 'You approved it in another window a moment ago.', replies: { 'POST /v1/proposals/*/reject': fail(409, 'Already settled: done.') }, act: async t => { await t.button('Reject').click(); await t.page.getByTestId('toast').waitFor() } },
        said('Push-Gone', 'It is gone: toast', 'Its agent withdrew the proposal as you pressed Push.', 'push', 'Push', fail(404, 'That approval is gone')),
        said('Push-Already-Running', 'Already running: toast', 'You pressed Push in two windows.', 'push', 'Push', 'Already running'),
        said('Push-Old-Version', 'From an older version: toast', 'An older Dominus saved the proposal in a form this one cannot run.', 'push', 'Push', 'Proposed by an older version; ask its agent to propose it again'),
        said('Push-Dismiss-Refused', 'It runs, so it stays: toast', 'You dismissed a failed push while another window tried it again.', 'push', 'Dismiss', fail(409, "It’s being approved right now"), { world: w => change(w, 'push', failed(THEIRS)) }),
        { id: 'Push-Busy', title: 'Its agent is changing it', when: 'You approved while the agent was updating the proposal.', replies: { 'POST /v1/proposals/*/approve': answer(false, 'Its agent is still updating this approval; try again') }, act: async t => { await tickAll(t); await t.button('Push', { exact: true }).click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Rebase', title: 'Rebase waiting', when: 'The branch fell behind main and the agent rebased it, which is a force push.', world: only('rebase', 'comment'), act: t => open(t, 'rebase') },
        { id: 'Rebase-Conflict', title: 'Rebase with conflicts and new work', when: 'The agent resolved conflicts and added a fix in the same push.', clip: 'section[aria-label=Proposal] > header', world: w => { put(w, ['rebase']); rebaseMore(w) } },
      ],
    },
    {
      id: 'diff', title: 'Read the files', about: 'The changed files of a push or a new PR, in the same viewer as the Changes tab.', code: VIEWER, world: only('push', 'comment'),
      boards: [
        { id: 'Files-Split', title: 'Side by side, with no file tree', when: 'You hid the file tree, so there is room to show both versions next to each other.', act: async t => { await t.button('Hide file tree').click(); await t.settle(250); await toDiff(t); await t.settle(250) } },
        { id: 'Files-Inline-Wide', title: 'Inline, when there is room for both', when: 'You hid the file tree and picked Inline.', act: async t => { await t.button('Hide file tree').click(); await t.settle(200); await t.page.getByRole('radio', { name: 'Inline' }).click(); await toDiff(t); await t.settle(250) } },
        { id: 'Files-Collapsed', title: 'Every file folded', when: 'You pressed Collapse all and folded one folder in the tree.', act: async t => { await t.button('Collapse all').click(); await t.page.locator('.cd-dir').first().click() } },
        { id: 'Files-Change', title: 'On the second change', when: 'You pressed the down arrow twice. A line on the left marks where you are.', act: async t => { for (let i = 0; i < 2; i++) { await t.button('Next change').click(); await t.settle(200) } } },
        { id: 'Files-Unfolded', title: 'Unchanged lines shown', when: 'You pressed the fold between two changes.', size: [1440, 1600], pad: 12, crop: '[data-diff-file="src/checkout/client.ts"]', act: async t => { await t.page.locator('.cd-gap').first().click(); await t.settle(300) } },
        { id: 'Files-Reading', title: 'One file is being read', when: 'The list of files is here and this file is not yet.', size: [1440, 1600], pad: 12, crop: '[data-diff-file="src/checkout/retry.ts"]', world: w => { const was = w.replies[DIFF]; w.replies[DIFF] = r => (r.query.get('path') === RETRY_FILES[1].path ? new Promise(() => {}) : was(r)) } },
        { id: 'Files-Kinds', title: 'Added, renamed, deleted and binary', when: 'A new PR holds every kind of change.', size: [1440, 1400], world: only('open'), act: async t => { await toDiff(t); await t.settle(300) } },
        { id: 'Files-Stopped', title: 'One file could not be read', when: 'Git answered too late for the second file.', world: w => { const was = w.replies[DIFF]; w.replies[DIFF] = r => (r.query.get('path') === RETRY_FILES[1].path ? fail(422, 'fatal: unable to read the file at 3f30761') : was(r)) }, act: t => t.page.locator('[data-diff-file="src/checkout/retry.ts"]').evaluate(e => e.scrollIntoView({ block: 'start' })) },
        { id: 'Files-No-Text', title: 'Nothing in the text changed', when: 'Only the mode of the file changed.', size: [1440, 1600], pad: 12, crop: '[data-diff-file="src/checkout/retry.ts"]', world: w => alter(w, f => ({ ...f, diff: '' })) },
        { id: 'Files-Cut', title: 'A diff cut at 1 MB', when: 'One file changed so much that only the first part shows.', size: [1440, 1600], pad: 12, crop: '[data-diff-file="src/checkout/retry.ts"]', world: w => alter(w, f => ({ ...f, isCut: true })) },
        { id: 'Files-Too-Big', title: 'A file is too big to unfold', when: 'You asked for the unchanged lines of a very long file.', world: w => { const was = w.replies[DIFF]; w.replies[DIFF] = r => { const a = was(r); return r.query.get('full') === 'true' ? ok({ ...a.body, isCut: true }) : a } }, act: async t => { await toDiff(t); await t.page.locator('.cd-gap').first().click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Files-Not-Kept', title: 'The viewed mark was not kept', when: 'The file changed in the worktree after the agent proposed it.', replies: { 'PUT /v1/proposals/*/viewed': fail(409, "src/checkout/client.ts has changed in the worktree since it was proposed, so the Viewed mark can’t be kept.") }, act: async t => { await tick(t, 1); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Files-All-Not-Kept', title: 'No mark was kept: toast', when: 'You ticked All viewed, and git could not read the worktree.', crop: TOAST, pad: 16, replies: { 'PUT /v1/proposals/*/viewed': fail(422, 'fatal: not a git repository') }, act: async t => { await tickAll(t); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Files-Not-Unticked', title: 'A mark was not taken off: toast', when: 'You unticked a file after its proposal was settled.', crop: TOAST, pad: 16, act: async t => { await tick(t, 1); t.reply('PUT /v1/proposals/*/viewed', fail(404, 'That approval is gone')); await t.page.locator('[data-diff-file] .check input').first().uncheck(); await t.page.getByTestId('toast').waitFor() } },
      ],
    },
    {
      id: 'flags', title: 'Review flags', about: 'With review flags on in Settings, the agent marks the lines that need your judgment before it proposes a push.', code: FLAGS, world: only('push', 'comment'),
      boards: [
        { id: 'Flags', title: 'Flags in a push', when: 'The agent flagged three places in its own diff.', world: w => flag(w), act: toDiff },
        { id: 'Flags-Step', title: 'At the second flag, one reviewed', when: 'You marked the first flag reviewed and stepped to the next.', world: w => flag(w, { reviewed: ['key'] }), act: async t => { await t.button('Next flag').click(); await t.settle(150); await t.button('Next flag').click(); await t.settle(250) } },
        { id: 'Flags-Reviewed', title: 'A flag marked reviewed', when: 'You pressed Mark reviewed on the flag.', clip: '.fl-note', world: w => flag(w), act: async t => { await toDiff(t); await t.button('Mark reviewed').first().click(); await t.settle(200) } },
        { id: 'Flags-Whole-File', title: 'A flag on a whole file', when: 'The agent was unsure about something no single line shows.', clip: '[data-diff-file="test/checkout/retry.test.ts"] .fl-note', world: w => flag(w), act: async t => { await t.page.locator('[data-diff-file="test/checkout/retry.test.ts"]').evaluate(e => e.scrollIntoView()); await t.page.locator('[data-diff-file="test/checkout/retry.test.ts"] .fl-note').waitFor() } },
        { id: 'Flags-Done', title: 'All flags reviewed', when: 'You marked every flag reviewed.', act: toDiff, world: w => flag(w, { reviewed: ['key', 'tries', 'whole'] }) },
        { id: 'Flags-Kinds', title: 'Every kind of flag', when: 'The agent used each of its nine kinds in one file.', pad: 12, crop: '[data-diff-file="src/checkout/client.ts"]', size: [1440, 1600], world: w => flag(w, { files: [['auth', 'data', 'contract', 'concurrency', 'errors', 'rule', 'unsure', 'conflict', 'other'].map((kind, i) => ({ id: `k${i}:0`, start: i + 11, end: i + 11, kind, why: KIND_WHY[kind], isStale: false, isReviewed: false }))] }) },
        { id: 'Flags-Changed', title: 'A file changed after the check', when: 'The agent changed a flagged line and did not check its diff again.', world: w => flag(w, { stale: true }), act: async t => { await t.page.locator('[data-diff-file="src/checkout/retry.ts"]').evaluate(e => e.scrollIntoView({ block: 'start' })) } },
        { id: 'Flags-None', title: 'Checked, with no flags', when: 'The agent checked its diff and found nothing for you.', clip: DBAR, world: w => flag(w, { files: [] }) },
        { id: 'Flags-Unchecked', title: 'Not checked yet', when: 'The agent proposed this push before review flags were on.', clip: DBAR, world: w => { flag(w, { files: [] }); const p = find(w, 'push'); p.review = { checkedAt: null }; for (const f of p.files) f.review.isChecked = false } },
        { id: 'Flags-Refused', title: 'A flag could not be marked', when: 'The agent flagged its diff again while you read it.', world: w => flag(w), replies: { 'PUT /v1/proposals/*/flags/reviewed': fail(409, 'The agent has flagged its diff again since, and this flag is gone.') }, act: async t => { await toDiff(t); await t.button('Mark reviewed').first().click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Flags-Not-Undone', title: 'A mark could not be undone: toast', when: 'You took back a reviewed mark after the agent flagged its diff again.', crop: TOAST, pad: 16, world: w => flag(w, { reviewed: ['key'] }), replies: { 'PUT /v1/proposals/*/flags/reviewed': fail(409, 'The agent has flagged its diff again since, and this flag is gone.') }, act: async t => { await toDiff(t); await t.button('✓ Reviewed').first().click(); await t.page.getByTestId('toast').waitFor() } },
      ],
    },
    {
      id: 'open', title: 'Open a PR', about: 'An agent finished its work. Approving pushes the branch and opens the PR with this title and text.', code: BODY, world: only('open', 'jira', 'general'), replies: shots, act: readable,
      boards: [
        { id: 'Open', title: 'New PR waiting', when: 'An agent proposes a PR for a branch that is not on GitHub yet.', act: t => open(t, 'open') },
        { id: 'Open-Edit', title: 'Editing the description', when: 'You switched to Markdown and changed the text.', clip: 'section[aria-label=Description]', act: async t => { await open(t, 'open'); await t.page.getByRole('radio', { name: 'Markdown' }).click(); const box = t.page.getByLabel('Body'); await box.fill((await box.inputValue()).replace('since they change next month', 'since they change in January')) } },
        { id: 'Open-Empty', title: 'The description left empty', when: 'You deleted the whole text and went back to Preview.', clip: 'section[aria-label=Description]', act: async t => { await open(t, 'open'); await t.page.getByRole('radio', { name: 'Markdown' }).click(); await t.page.getByLabel('Body').fill(''); await t.page.getByRole('radio', { name: 'Preview' }).click() } },
        { id: 'Open-Running', title: 'Pushing and opening', when: 'You approved the PR and git is still sending the branch.', clip: BAR, act: async t => { await open(t, 'open'); await tickAll(t); await running(t, 'open', 'Push and open') } },
        { id: 'Open-MR', title: 'New MR on GitLab', when: 'The repo is on GitLab, so it opens an MR.', world: w => { w.snapshot.agents.push(extraAgent.tax); put(w, ['general'], [openMr()]) } },
        { id: 'Open-Done', title: 'PR opened', when: 'The branch was pushed and the PR is open. The toast links to it.', act: async t => { await open(t, 'open'); await tickAll(t); await approved(t, 'open', 'Pushed 2 commits to worktree-webhook-docs and opened https://github.com/acme/docs/pull/58', 'Push and open') } },
        { id: 'Open-Failed', title: 'Pushed, but not opened', when: 'The branch went up, then GitHub refused to open the PR.', act: async t => { await open(t, 'open'); await tickAll(t); await refused(t, 'open', "Pushed worktree-webhook-docs, but the PR wasn’t opened (gh: Resource not accessible by personal access token (HTTP 403)). Try again opens it", 'Push and open') } },
        said('Open-Already', 'A PR is already open: toast', 'Someone opened a PR for the same branch first.', 'open', 'Push and open', 'https://github.com/acme/docs/pull/57 is already open for worktree-webhook-docs; nothing was pushed'),
        said('Open-Moved', 'The branch moved: toast', 'The agent committed again after it proposed the PR.', 'open', 'Push and open', 'worktree-webhook-docs moved since the proposal (41c7e0a → 9d02b6f); propose it again'),
        said('Open-Theirs', 'Someone pushed first: toast', 'Another person pushed to the branch since the proposal.', 'open', 'Push and open', 'Someone pushed to worktree-webhook-docs since the proposal (now 9d02b6f); nothing was pushed'),
      ],
    },
    {
      id: 'write', title: 'Reply and comment', about: 'Text an agent wants to post on a PR as you. You can change it before it goes out.', code: [...BODY, 'screens/draft-markdown.tsx'], world: only('reply', 'comment', 'general'),
      boards: [
        { id: 'Reply', title: 'Reply waiting', when: 'A reviewer asked a question and the agent drafted the answer.' },
        { id: 'Reply-Edited', title: 'The reply edited', when: 'You changed the text. It stays changed while you look at others.', act: async t => { await t.page.getByLabel('Body').fill('No, only a 5xx is tried again. A declined card fails at once, and the new test covers it. Thanks for asking!') } },
        { id: 'Reply-Bot', title: 'A long comment from a bot', when: 'The thread holds a table, code and a list, shown the way the forge shows them.', clip: '[data-testid=thread-body]', world: w => change(w, 'reply', { thread: { ...find(w, 'reply').thread, author: 'lint-bot', body: BOT } }) },
        { id: 'Reply-Running', title: 'Posting', when: 'You pressed Post and GitHub has not answered yet.', act: t => running(t, 'reply', 'Post') },
        { id: 'Reply-Done', title: 'Reply posted', when: 'GitHub took the reply, and the next proposal opens.', act: t => approved(t, 'reply', 'Posted the reply to @amy', 'Post') },
        { id: 'Reply-Failed', title: 'GitHub refused the login', when: 'The token of the gh command has expired.', act: t => refused(t, 'reply', "gh isn’t logged in to github.com, or its token lacks a permission this needs. Run `gh auth login --hostname github.com` in a terminal or press Log in in Settings › GitHub (the README’s Tokens section lists the permissions), then try again (gh: Bad credentials (HTTP 401))", 'Post') },
        said('Reply-No-Thread', 'The thread is gone: toast', 'Someone deleted the thread on GitLab before you answered.', 'glreply', 'Post', 'The thread for note 55120 is gone', { world: w => put(w, ['comment'], [glReply()]) }),
        said('Reply-Slow', 'Out of time: toast', 'GitHub was so slow that the reply was not sent.', 'reply', 'Post', 'Ran out of time before sending it; nothing was sent'),
        { id: 'Comment', title: 'Comment on a line, GitLab', when: 'A reviewer agent has a comment for one line of an MR.', act: t => open(t, 'comment') },
        { id: 'Comment-GitHub', title: 'Comment on a line, session ended', when: 'The agent that wrote it has closed, so its file cannot be opened in your editor.', world: w => put(w, ['comment'], [ghComment()]) },
        { id: 'Comment-Old-Line', title: 'Comment on a removed line', when: 'The line is in the old file, and the code around it could not be read.', clip: 'section[aria-label="Where it goes"]', world: w => put(w, ['comment'], [oldLine()]) },
        { id: 'Comment-Failed', title: 'GitLab refused the comment', when: 'The line is not part of the diff any more.', act: async t => { await open(t, 'comment'); await refused(t, 'comment', `glab: 400 Bad request - Note {:line_code=>["can't be blank", "must be a valid line code"]} (HTTP 400)`, 'Post') } },
        good('Comment-Done', 'Comment posted: toast', 'GitLab took the comment.', 'comment', 'Post', 'Posted the comment on src/invoice/total.ts:42'),
        said('Comment-No-Version', 'No version of the diff: toast', 'The proposal does not say which diff the line belongs to.', 'comment', 'Post', "The proposal names no version of the MR’s diff; propose the comment again"),
        { id: 'Comment-No-Editor', title: 'The editor did not open: toast', when: 'You pressed Open file in editor and no editor is installed.', crop: TOAST, pad: 16, world: w => { w.open.file = "VS Code isn’t on PATH (code): install it, or pick another editor in Settings › Editor" }, act: async t => { await open(t, 'comment'); await t.button('Open file in editor').click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'General', title: 'Comment on the whole MR', when: 'The agent sums up its review in one comment.', act: t => open(t, 'general') },
        good('General-Done', 'Comment on the MR posted: toast', 'GitLab took the comment.', 'general', 'Post', 'Posted the comment on platform/billing!128'),
      ],
    },
    {
      id: 'jira', title: 'Comment on a ticket', about: 'An agent tested its work and wants to post the result on the Jira ticket, with screenshots.', code: [...BODY, 'screens/shots.tsx'], world: only('jira', 'open'), replies: shots, act: readable,
      boards: [
        { id: 'Jira', title: 'Jira comment waiting', when: 'The comment comes with two screenshots.' , act: jira },
        { id: 'Jira-Edited', title: 'The comment edited', when: 'You changed the text before it goes to Jira.', act: async t => { await jira(t); await t.page.getByLabel('Body').fill('Tested on the branch. A checkout survives a payment server that is down for a few seconds.\n\n![The order is paid](checkout-paid.png)') } },
        { id: 'Jira-Shots-Reading', title: 'Screenshots being read', when: 'The pictures have not arrived yet.', clip: 'section[aria-label=Screenshots]', replies: { 'GET /v1/proposals/*/images/0': PENDING, 'GET /v1/proposals/*/images/1': PENDING }, act: t => open(t, 'jira') },
        { id: 'Jira-Shot', title: 'A screenshot open', when: 'You pressed the first screenshot.', act: async t => { await jira(t); await t.button('Open screenshot 1').click(); await t.page.getByTestId('shot-image').waitFor() } },
        { id: 'Jira-Shot-Reading', title: 'An open screenshot being read', when: 'You pressed a screenshot before it arrived.', clip: '[role=dialog]', replies: { 'GET /v1/proposals/*/images/0': PENDING, 'GET /v1/proposals/*/images/1': PENDING }, act: async t => { await open(t, 'jira'); await t.button('Open screenshot 1').click() } },
        { id: 'Jira-Shot-Gone', title: 'A screenshot is gone', when: 'The second picture was removed from disk.', replies: { 'GET /v1/proposals/*/images/1': fail(404, 'That screenshot is gone.') }, act: async t => { await jira(t); await t.button('Open screenshot 2').click(); await t.settle(200) } },
        { id: 'Jira-Thumb-Gone', title: 'A gone screenshot in the row', when: 'The second picture was removed from disk.', clip: 'section[aria-label=Screenshots]', replies: { 'GET /v1/proposals/*/images/1': fail(404, 'That screenshot is gone.') }, act: jira },
        good('Jira-Done', 'Posted to Jira: toast', 'Jira took the screenshots and the comment.', 'jira', 'Post', 'Posted to ENG-412'),
        { id: 'Jira-Failed', title: 'Jira refused the token', when: 'The token in Settings may read tickets but not write to them.', act: async t => { await jira(t); await refused(t, 'jira', "Jira refused the hub’s token (HTTP 403 on /rest/api/2/issue/ENG-412/attachments): it needs write:comment:jira and write:attachment:jira, as README.md’s Jira part says", 'Post') } },
        said('Jira-No-Login', 'No Jira login: toast', 'The Jira login was removed from Settings.', 'jira', 'Post', "No Jira login: JIRA_API_TOKEN not set in /home/dev/.config/dominus/.env"),
        said('Jira-No-Answer', 'Jira did not answer: toast', 'The network dropped while it posted.', 'jira', 'Post', "Jira didn’t answer on /rest/api/2/issue/ENG-412/comment: no answer in 30 s"),
        said('Jira-Shot-Missing', 'A screenshot is missing: toast', 'A picture was removed before you approved.', 'jira', 'Post', 'No such screenshot: /home/dev/.local/state/dominus/images/proposals/1797/1/checkout-error.png'),
      ],
    },
    {
      id: 'retry', title: 'Retry a job', about: 'A job failed for a reason that is not the code. The agent asks to run it again.', code: [...SCREENS, 'screens/approvals-scheduled.tsx'], world: only('retry', 'push', 'comment'),
      boards: [
        { id: 'Retry', title: 'Retry waiting', when: 'A runner lost its connection, so the agent asks to run the job again.' },
        { id: 'Retry-Pipeline', title: 'Retry in a pipeline with no PR', when: 'The agent watches a pipeline on main, so the menu links to the pipeline.', world: w => put(w, ['push'], [pipeRetry()]), act: menu },
        good('Retry-Done', 'Retried: toast', 'The run had ended, so GitHub ran the job again at once.', 'retry', 'Retry', 'Retried build / lint'),
        { id: 'Retry-Scheduled', title: 'Scheduled for later', when: 'GitHub retries a job only after its whole run ends, so Dominus waits for that.', act: async t => {
          const message = 'Runs when run 20418833 ends: GitHub retries a job only once its whole run has ended'
          t.reply('POST /v1/proposals/*/approve', answer(true, message))
          await t.button('Retry', { exact: true }).click()
          await t.page.getByTestId('toast').waitFor()
          change(t.w, 'retry', { status: 'scheduled', result: { isOk: true, message, at: min(0) } })
          await t.snapshot()
        } },
        { id: 'Retry-Canceled', title: 'A scheduled retry canceled', when: 'You pressed Cancel on the scheduled job.', world: w => put(w, ['push', 'comment'], [SCHEDULED()]), act: async t => { t.reply('POST /v1/proposals/*/reject', answer(true, 'Canceled before it ran')); await t.page.getByTestId('scheduled').getByRole('button', { name: 'Reject' }).click(); await t.page.getByTestId('toast').waitFor(); drop(t.w, 'sched'); await t.snapshot() } },
        said('Retry-Too-Late', 'Too late to cancel: toast', 'The job ran just before you pressed Cancel.', 'sched', 'Cancel', 'x', { world: w => put(w, ['push', 'comment'], [SCHEDULED()]), replies: { 'POST /v1/proposals/*/reject': fail(409, 'Already settled: done.') }, act: async t => { await t.page.getByTestId('scheduled').getByRole('button', { name: 'Reject' }).click(); await t.page.getByTestId('toast').waitFor() } }),
        { id: 'Retry-Outdated', title: 'The job is from an old commit', when: 'The PR got a new commit, so the retry is dropped for good.', act: async t => {
          t.reply('POST /v1/proposals/*/approve', answer(false, 'build / lint is from 77aa01c, but the PR is at 9e4d2b0 now; nothing was run'))
          await t.button('Retry', { exact: true }).click()
          await t.page.getByTestId('toast').waitFor()
          drop(t.w, 'retry')
          await t.snapshot()
        } },
        said('Retry-Refused', 'GitHub will not run it again: toast', 'The run is too old to be retried.', 'retry', 'Retry', 'gh: Unable to retry this workflow run because it was created over a month ago (HTTP 403)'),
      ],
    },
    {
      id: 'always', title: 'Approve always', about: 'In the three dots menu, this approves the proposal and turns its automation to automatic. Comments on code, comments on a whole PR and notices do not have it.', code: SCREENS, world: only('retry', 'push', 'comment'),
      boards: [
        { id: 'Always-Ask', title: 'It asks first', when: 'You picked Approve always on a retry.', act: async t => { await t.button('More actions').click(); await t.page.getByRole('menuitem', { name: /Approve always/ }).click(); await t.page.getByRole('alertdialog').waitFor() } },
        { id: 'Always-Ask-Two', title: 'It sets two automations', when: 'The push is a rebase and a review fix in one, so two rules change.', clip: '[role=alertdialog]', world: w => { put(w, ['rebase']); rebaseMore(w) }, act: async t => { await tickAll(t); await menu(t); await t.page.getByRole('menuitem', { name: /Approve always/ }).click() } },
        { id: 'Always-Locked', title: 'Off until you view the files', when: 'The push has files you have not viewed.', crop: [960, 32, 480, 360], world: only('push'), act: menu },
        { id: 'Always-Open', title: 'The menu on a new PR', when: 'The branch has no PR yet, so there is no link to one.', crop: [960, 32, 480, 360], world: only('open'), act: async t => { await tickAll(t); await menu(t) } },
        { id: 'Always-Jira', title: 'The menu on a Jira comment', when: 'The comment goes to a ticket, so the ticket is the link.', crop: [960, 32, 480, 360], world: only('jira'), replies: shots, act: async t => { await readable(t); await menu(t) } },
        { id: 'Always-Not-Offered', title: 'A comment has no Approve always', when: 'A comment on code always waits for you.', crop: [960, 32, 480, 360], world: only('comment'), act: menu },
        { id: 'Always-Not-Saved', title: 'Retried, but the rule was not saved', when: 'The job ran again, and Settings could not be written.', act: async t => {
          t.reply('POST /v1/proposals/*/approve', answer(true, "Retried build / lint · Couldn’t save the rule: EACCES: permission denied, open '/home/dev/.config/dominus/settings.json'"))
          await t.button('More actions').click()
          await t.page.getByRole('menuitem', { name: /Approve always/ }).click()
          await t.button('Approve always').click()
          await t.page.getByTestId('toast').waitFor()
          drop(t.w, 'retry')
          await t.snapshot()
        } },
      ],
    },
    {
      id: 'other', title: 'Move, watch, delete and notices', about: 'Smaller things an agent or Dominus itself asks for while it looks after your PRs and sessions.', code: SCREENS,
      boards: [
        { id: 'Move', title: 'Move commits waiting', when: 'Someone pushed to the PR while the agent had commits of its own.', world: only('move', 'comment') },
        { id: 'Move-Handed', title: 'Move handed to the session', when: 'You approved it, and the session moves the commits itself.', world: only('move', 'comment'), act: async t => {
          const message = `Approved: the session moves its commits onto ${find(t.w, 'move').onto.slice(0, 7)}`
          t.reply('POST /v1/proposals/*/approve', answer(true, message))
          await t.button('Move', { exact: true }).click()
          await t.page.getByTestId('toast').waitFor()
          change(t.w, 'move', { status: 'handed', result: { isOk: true, message, at: min(0) } })
          await t.snapshot()
        } },
        { id: 'Follow', title: 'Watch main after a merge', when: 'The PR merged, and its monitor can stay to watch the pipeline on main.', world: only('follow', 'comment') },
        good('Follow-Done', 'The monitor stays: toast', 'You pressed Watch.', 'follow', 'Watch', 'Its monitor watches main now', { world: only('follow', 'comment') }),
        { id: 'Worktree', title: 'Delete a worktree with unsaved work', when: 'A session closed and left changes behind. Here the buttons say Keep and Delete.', world: only('worktree', 'comment') },
        good('Worktree-Done', 'Worktree deleted: toast', 'You pressed Delete.', 'worktree', 'Delete', 'Deleted /home/dev/projects/web/.claude/worktrees/dark-mode and its branch worktree-dark-mode', { world: only('worktree', 'comment') }),
        good('Worktree-Kept', 'Worktree kept: toast', 'You pressed Keep, which is a reject.', 'worktree', 'Keep', 'Rejected', { world: only('worktree', 'comment') }),
        { id: 'Worktree-Failed', title: 'The worktree was left alone', when: 'Another branch was checked out in that folder since.', world: only('worktree', 'comment'), act: t => refused(t, 'worktree', '/home/dev/projects/web/.claude/worktrees/dark-mode is now on worktree-dark-mode-2, so it was left alone', 'Delete') },
        said('Worktree-Gone', 'Nothing to delete: toast', 'You removed the worktree yourself before you pressed Delete.', 'worktree', 'Delete', "/home/dev/projects/web/.claude/worktrees/dark-mode is no longer a worktree, so there’s nothing to delete", { world: only('worktree', 'comment') }),
        { id: 'Notice', title: 'A setting needs changing', when: 'A job fails for a reason no commit can fix, so the agent tells you.', world: only('notice', 'comment') },
        { id: 'Notice-No-Link', title: 'A job link did not open: toast', when: 'You pressed the Job button and no browser answered.', crop: TOAST, pad: 16, world: w => { put(w, ['notice']); w.open.url = 'No application is registered as handling this file' }, act: async t => { await t.button('Job', { exact: true }).click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Notice-Released', title: 'The fix belongs in merged code', when: 'The cause is in code that is already on main.', clip: '[data-testid=notice]', world: w => { put(w, ['notice', 'comment']); change(w, 'notice', { title: 'integration / orders needs a fix in code already merged', job: { name: 'integration / orders', stage: 'integration', url: 'https://github.com/acme/api/actions/runs/20418840' }, notice: { category: 'released', cause: "TypeError: Cannot read properties of undefined (reading 'zone') at src/orders/ship.ts:57", fix: 'src/orders/ship.ts reads the zone before it checks that the order has an address. It came in with #224. Return early when there is no address.' } }) } },
      ],
    },
  ],
}
