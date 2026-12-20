import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ok, fail, PENDING, NOW, min, go, agent, ghPr } from '../world.mjs'
import { add, edit, family, member, snap, terminals, tickets, talk } from './sessions-data.mjs'
const real = JSON.parse(readFileSync(join(import.meta.dirname, 'sessions-changes-diffs.json'), 'utf8'))
const ID = 'a-webhooks'
const DELIVER = 'src/webhooks/deliver.ts', QUEUE = 'src/jobs/queue.ts', SQL = 'db/migrations/0042_job_run_at.sql', BACKOFF = 'src/webhooks/backoff.ts', LOCK = 'package-lock.json'
const at = (tab, agentId = ID) => go({ screen: 'session', agentId, tab })
const copy = v => JSON.parse(JSON.stringify(v))
const nameFor = base => (base === 'work' ? 'work' : !base || base === 'branch' ? 'branch' : 'commit')
const newLines = path => real.branch.diffs[path].full.diff.split('\n').slice(real.branch.diffs[path].full.diff.split('\n').findIndex(l => l.startsWith('@@')) + 1).filter(l => !l.startsWith('-') && !l.startsWith('\\')).map(l => l.slice(1))
const lines = (path, first, last = first) => { const all = newLines(path); const start = all.findIndex(l => l.includes(first)) + 1; const end = all.findIndex((l, i) => i >= start - 1 && l.includes(last)) + 1; if (!start || !end) throw new Error(`no line ${first}`); return { start, end } }
const flag = (id, kind, why, where, o = {}) => ({ id: `${id}:0`, start: null, end: null, kind, why, isStale: false, isReviewed: false, ...where, ...o })
const FLAGS = () => ({
  [SQL]: [flag('f1', 'data', 'Adds a column with a default to the job table. It rewrites nothing on Postgres 16, but it takes a short lock.', lines(SQL, 'ALTER TABLE job'))],
  [QUEUE]: [flag('f2', 'concurrency', 'Two workers could claim the same job if claimFirst does not lock the row. I did not change it.', lines(QUEUE, 'claimFirst'))],
  [DELIVER]: [
    flag('f3', 'contract', 'The timeout doubles to 10 seconds, so a slow endpoint holds a worker for longer.', lines(DELIVER, 'const TIMEOUT_MS')),
    flag('f4', 'rule', 'A 429 is tried again like a 5xx. Check that this is what you want.', lines(DELIVER, '!isRetryable', 'return')),
  ],
  'src/webhooks/notify.ts': [flag('f5', 'unsure', 'Nothing in this repo imports it. Another service might.', {})],
})
function review(w, o = {}) {
  const flags = FLAGS()
  w.changes = c => { c.review = { checkedAt: o.unchecked ? null : min(16) }; for (const f of c.files) f.review = { isChecked: o.unchecked ? false : !(o.changed ?? []).includes(f.path), flags: o.unchecked || o.clean ? [] : (flags[f.path] ?? []).map(x => ({ ...x, isReviewed: (o.reviewed ?? []).includes(x.id), isStale: (o.stale ?? []).includes(x.id) })) } }
  w.setting('approvals.flags', true)
}
const lockLine = i => [`    "node_modules/pkg-${i}": {`, `      "version": "${(i % 9) + 1}.${i % 14}.${i % 5}",`, `      "resolved": "https://registry.npmjs.org/pkg-${i}/-/pkg-${i}-${(i % 9) + 1}.${i % 14}.${i % 5}.tgz",`, '      "license": "MIT"', '    },']
function lockTail() {
  const body = []
  for (let i = 0; i < 24; i++) { const [a, b, c, d, e] = lockLine(3100 + i); body.push(` ${a}`, `-${b.replace(/"(\d+)\./, (_, n) => `"${n - 1}.`)}`, `+${b}`, `-${c.replace(/-(\d+)\./, (_, n) => `-${n - 1}.`)}`, `+${c}`, ` ${d}`, ` ${e}`) }
  return `diff --git a/${LOCK} b/${LOCK}\n--- a/${LOCK}\n+++ b/${LOCK}\n@@ -15480,120 +15502,120 @@\n${body.join('\n')}\n`
}
function lockSmall() {
  const [a, b, c, d, e] = lockLine(412)
  return `diff --git a/${LOCK} b/${LOCK}\n--- a/${LOCK}\n+++ b/${LOCK}\n@@ -2058,7 +2058,12 @@\n ${a}\n-${b.replace(/"(\d+)\./, '"7.')}\n+${b}\n ${c}\n ${d}\n ${e}\n+    "node_modules/pino": {\n+      "version": "9.12.0",\n+      "resolved": "https://registry.npmjs.org/pino/-/pino-9.12.0.tgz",\n+      "license": "MIT"\n+    },\n`
}
const withLock = (w, f, part, full) => { const was = w.changes; w.changes = c => { was?.(c); c.files = [...c.files, { path: LOCK, status: 'M', untracked: false, binary: false, viewed: false, ...f }].sort((a, b) => a.path.localeCompare(b.path)) }; w.extra = { [LOCK]: { part: { path: LOCK, ...part }, full: { path: LOCK, ...full } } } }
const bar = '.cd-bar', file = p => `[data-diff-file="${p}"]`
const pick = async (t, path) => { await t.page.locator(`[data-file="${path}"]`).click(); await t.settle(400) }
const plus = async (t, path, text) => { const row = t.page.locator(`${file(path)} [data-row]`).filter({ hasText: text }).last(); await row.scrollIntoViewIfNeeded(); const side = row.locator('.cd-side').last(); await (await side.count() ? side : row).hover(); return row.locator('.cd-plus') }
const note = async (t, text = 'Wait at least 60 seconds after a 429. Their rate limit resets each minute.') => { await pick(t, DELIVER); await (await plus(t, DELIVER, '!isRetryable(status)')).click(); await t.page.locator('#change-note').fill(text); await t.settle(100) }
const blur = t => t.page.evaluate(() => document.activeElement?.blur())
const themed = async t => { await t.page.evaluate(() => { const s = document.createElement('style'); s.id = 'theme-copy'; s.textContent = document.getElementById('code-colors').textContent; document.getElementById('app').append(s) }) }

const toast = t => t.page.getByTestId('toast').waitFor()
const says = (id, title, when, { act, ...o }) => ({ id: `Toast-${id}`, title, when, crop: '[data-testid=toast]', pad: 10, ...o, act: async t => { await act(t); await snap(t) } })
const noteSays = (id, title, when, why) => says(id, title, when, { world: w => { w.win.list = [{ id: 1, address: null }, { id: 2, address: { kind: 'agent', id: ID, tab: 'terminal' } }]; w.win.holders = [{ agentId: ID, win: 2, isShown: true }] }, act: async t => { await t.page.evaluate(x => { window.dominus.terminals.type = () => Promise.resolve(x) }, why); await note(t); await t.button('Send to Retry webhooks').click(); await toast(t) } })
const VIEWED = 'PUT /v1/agents/*/changes/viewed', REVIEWED = 'PUT /v1/agents/*/flags/reviewed', FLAG_GONE = 'The agent has flagged its diff again since, and this flag is gone.'
const onlyKinds = w => { review(w); const was = w.changes; w.changes = c => { was(c); for (const f of c.files) f.review.flags = f.path === DELIVER ? [flag('k1', 'auth', 'The signature now covers the body only, not the time it was sent.', lines(DELIVER, 'export function sign')), flag('k2', 'errors', 'A network error counts as status 0 and is tried again.', lines(DELIVER, '() => 0')), flag('k3', 'conflict', 'Another branch changes this call too. The later merge must keep both.', lines(DELIVER, 'await queue.add')), flag('k4', 'other', 'Read this loop once more. The endpoints run one after another.', lines(DELIVER, 'for (const endpoint'))] : [] } }
const oneFile = (path, f, diff) => w => { w.changes = c => { c.files = [{ path, untracked: false, add: 0, del: 0, binary: false, viewed: false, ...f }, ...c.files.slice(1)] }; const d = { path, diff, isCut: false }; w.extra = { [path]: { part: d, full: d } } }

export default {
  id: 'sessions-changes', name: 'Sessions: changes', prefix: 'Changes',
  hash: at('changes'),
  world: w => {
    terminals(w); tickets(w)
    talk[ID] = talk['a-login'].replaceAll('login-cookie-path', 'ENG-431-retry-webhooks')
    add(w, agent({ id: ID, title: 'Retry webhooks', repo: 'api', branch: 'ENG-431-retry-webhooks', role: 'worker', state: 'done', cmd: 'A webhook that times out is tried again.', prompt: '/dominus:ticket-work https://acme.atlassian.net/browse/ENG-431', stateSince: min(12), since: min(12), ctx: 96_000, toReview: 9, tickets: ['ENG-431'], prs: [ghPr('api', 233, 'Retry webhooks that time out')], last: { who: 'agent', text: 'A webhook that times out is tried again, up to 6 times.' } }))
    const pr = ghPr('api', 233, 'Retry webhooks that time out')
    w.snapshot.families.push(family(pr, { ticket: 'ENG-431', agents: [member(ID, 'Retry webhooks', 'worker', 'author')] }))
    w.replies['GET /v1/prs'].body.prs.push({ ...w.replies['GET /v1/prs'].body.prs[0], ...pr, head: 'ENG-431-retry-webhooks', pipeline: { state: 'passed', job: '', done: 12, total: 12 }, reviews: { approvedBy: [], required: 1, changes: false, waiting: true, threads: 0, reviewers: ['sam'] }, monitorKey: null })
    w.changes = null; w.extra = {}
    w.replies['GET /v1/agents/*/changes'] = ({ query, w }) => { const c = copy(real[nameFor(query.get('base'))].changes); c.review = null; for (const f of c.files) f.viewed = false; w.changes?.(c); return ok(c) }
    w.replies['GET /v1/agents/*/changes/diff'] = ({ query, w }) => { const d = w.extra[query.get('path')] ?? real[nameFor(query.get('base'))].diffs[query.get('path')]; return ok(query.get('full') ? d.full : d.part) }
    w.replies['PUT /v1/agents/*/changes/viewed'] = ok({ viewed: true })
    w.replies['PUT /v1/agents/*/flags/reviewed'] = ok({ reviewed: true })
  },
  sections: [
    {
      id: 'files', title: 'Read the files', about: 'The Changes tab of a session shows everything the agent changed in its folder. It reads the files again every 8 seconds.',
      code: ['screens/changes.tsx', 'changesviewer.tsx', 'diffview.tsx', 'diffrows.ts'],
      boards: [
        { id: 'Viewer', title: 'Every change on the branch', when: 'You open the Changes tab of an agent that worked on a branch.', act: t => pick(t, DELIVER) },
        { id: 'Inline', title: 'Inline layout', when: 'You pick Inline. The choice is kept for every session.', world: w => { w.storage.local['dominus.changes.layout'] = 'inline' }, act: t => pick(t, DELIVER) },
        { id: 'Tree-Hidden', title: 'File tree hidden', when: 'You hide the file tree to give the code more room.', world: w => { w.storage.local['dominus.changes.tree'] = 'hidden' } },
        { id: 'Tree-Folded', title: 'A folder folded in the tree', when: 'You click a folder in the file tree.', clip: '.cd-files', act: async t => { await t.page.locator('.cd-dir').last().click(); await t.page.locator('.cd-dir').nth(2).click(); await blur(t) } },
        { id: 'Added', title: 'Added file', when: 'The agent made a new file.', clip: file(BACKOFF), act: t => pick(t, BACKOFF) },
        { id: 'Deleted', title: 'Deleted file', when: 'The agent deleted a file, so there is nothing to open in the editor.', clip: file('src/webhooks/notify.ts'), act: t => pick(t, 'src/webhooks/notify.ts') },
        { id: 'Renamed', title: 'Renamed file with no other change', when: 'The agent only moved or renamed a file.', clip: file('src/webhooks/events.ts'), act: t => pick(t, 'src/webhooks/events.ts') },
        { id: 'Empty-File', title: 'File with no text changes', when: 'The agent made an empty file, or only changed who may run it.', clip: file('bin/retry'), world: oneFile('bin/retry', { status: 'M' }, 'diff --git a/bin/retry b/bin/retry\nold mode 100644\nnew mode 100755\n'), act: t => pick(t, 'bin/retry') },
        { id: 'Conflict-Marks', title: 'File with conflict marks', when: 'A merge or a rebase stopped on this file. Git lists it as modified, with both sides in it.', clip: file('bin/retry'), world: oneFile('bin/retry', { status: 'M', add: 5, del: 1 }, 'diff --git a/bin/retry b/bin/retry\nindex f622fd3..2f5bdcf 100644\n--- a/bin/retry\n+++ b/bin/retry\n@@ -1,2 +1,6 @@\n #!/bin/sh\n-node src/jobs/worker.ts\n+<<<<<<< HEAD\n+node src/jobs/worker.ts --once\n+=======\n+exec node src/jobs/worker.ts\n+>>>>>>> main\n'), act: t => pick(t, 'bin/retry') },
        { id: 'Type-Changed', title: 'File that became a link', when: 'The agent put a link in the place of a file, or the other way round.', clip: file('bin/retry'), world: oneFile('bin/retry', { status: 'T', add: 1, del: 2 }, 'diff --git a/bin/retry b/bin/retry\ndeleted file mode 100755\nindex 713e1de..0000000\n--- a/bin/retry\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-#!/bin/sh\n-node src/jobs/worker.ts\ndiff --git a/bin/retry b/bin/retry\nnew file mode 120000\nindex 0000000..8d029e8\n--- /dev/null\n+++ b/bin/retry\n@@ -0,0 +1 @@\n+../src/jobs/worker.ts\n'), act: t => pick(t, 'bin/retry') },
        { id: 'Binary', title: 'Image or other binary file', when: 'The file has no text to compare. An image shows the same line.', clip: file('docs/retry-flow.png'), act: t => pick(t, 'docs/retry-flow.png') },
        { id: 'Viewed', title: 'Some files viewed', when: 'You tick Viewed on a file. It folds, and the mark goes away if the agent changes the file again.', world: w => { w.changes = c => { for (const f of c.files) f.viewed = [SQL, 'docs/retry-flow.png', 'docs/webhooks.md', QUEUE].includes(f.path) } } },
        { id: 'Viewed-All', title: 'Every file viewed', when: 'You tick All viewed. Every file folds.', crop: '[data-testid=changes]', world: w => { w.changes = c => { for (const f of c.files) f.viewed = true } } },
        { id: 'Collapsed', title: 'Every file folded', when: 'You click Collapse all. It does not mark them viewed.', crop: '[data-testid=changes]', act: async t => { await t.button('Collapse all').click(); await blur(t) } },
        { id: 'Change-Picked', title: 'Next change', when: 'You press n or the down arrow to step to the next change. A green edge marks it.', act: async t => { await pick(t, DELIVER); for (let i = 0; i < 4; i++) { await t.button('Next change').click(); await t.settle(120) } await blur(t) } },
        { id: 'Lines-Open', title: 'Unchanged lines opened', when: 'You click the line that says how many unchanged lines are hidden.', act: async t => { await pick(t, DELIVER); await t.page.locator(`${file(DELIVER)} .cd-gap`).first().click(); await t.settle(400) } },
        { id: 'Cut', title: 'Diff cut at 1 MB', when: 'A generated file changed so much that its diff is over 1 MB. You are at the end of what is shown.', world: w => withLock(w, { add: 31_204, del: 28_811 }, { diff: lockTail(), isCut: true }, { diff: lockTail(), isCut: true }), act: async t => { await pick(t, LOCK); await t.page.locator(`${file(LOCK)} .cd-scroll > .empty`).evaluate(e => e.scrollIntoView({ block: 'end' })); await t.settle(300) } },
        { id: 'Too-Big', title: 'File too big to open its other lines', when: 'You ask for the unchanged lines of a file whose whole text is over 1 MB.', world: w => withLock(w, { add: 6, del: 1 }, { diff: lockSmall(), isCut: false }, { diff: lockSmall(), isCut: true }), act: async t => { await pick(t, LOCK); await t.page.locator(`${file(LOCK)} .cd-gap`).first().click(); await t.settle(400); await blur(t) } },
        says('Not-Viewed', 'One file not marked viewed', 'You tick a file that the agent just put back as it was.', { replies: { [VIEWED]: fail(422, `${SQL} isn't one of the files this agent changed.`) }, act: async t => { await t.page.locator(`${file(SQL)} input`).click(); await toast(t) } }),
        says('None-Viewed', 'All files not marked viewed', 'You tick All viewed and it can’t be saved.', { replies: { [VIEWED]: fail(500, 'ENOSPC: no space left on device') }, act: async t => { await t.page.getByLabel('All viewed').click(); await toast(t) } }),
        says('Not-Unticked', 'All files not unticked', 'You untick All viewed and it can’t be saved.', { world: w => { w.changes = c => { for (const f of c.files) f.viewed = true } }, replies: { [VIEWED]: fail(500, 'ENOSPC: no space left on device') }, act: async t => { await t.page.getByLabel('All viewed').click(); await toast(t) } }),
        says('No-Colors', 'Code shown without colors', 'The part of the app that colors code didn’t load. It says so once.', { hash: at('terminal'), act: async t => { await t.page.route('**/highlight.worker.js', r => r.abort()); await t.page.getByRole('tab', { name: /Changes/ }).click(); await toast(t) } }),
        says('Open-No-Editor', 'No editor', 'You click Open in editor, and the editor picked in Settings is not installed.', { world: w => { w.open.file = "VS Code isn't on PATH (code): install it, or pick another editor in Settings › Editor" }, act: async t => { await t.button('Open in editor').first().click(); await toast(t) } }),
        says('Open-No-Command', 'No command for the editor', 'Settings says to use another editor, but no command is set.', { world: w => { w.open.file = 'No command is set for the other editor: add it in Settings › Editor' }, act: async t => { await t.button('Open in editor').first().click(); await toast(t) } }),
        says('Open-No-File', 'File is gone', 'You click Open in editor after the file was deleted.', { world: w => { w.open.file = `/home/dev/projects/api/.claude/worktrees/ENG-431-retry-webhooks/${SQL} isn't there, so there is nothing to open.` }, act: async t => { await t.button('Open in editor').first().click(); await toast(t) } }),
      ],
    },
    {
      id: 'compare', title: 'Choose what to compare', about: 'The Compare menu switches between the whole branch, the uncommitted changes and one commit.',
      code: ['screens/changes.tsx'],
      boards: [
        { id: 'Compare', title: 'Compare menu open', when: 'You click Compare.', act: async t => { await t.page.locator('.cd-bar > button').first().click() } },
        { id: 'Compare-Space', title: 'Whitespace ignored', when: 'You tick Ignore whitespace. The menu stays open.', crop: '.cd-menu', pad: 10, act: async t => { await t.page.locator('.cd-bar > button').first().click(); await t.page.getByLabel('Ignore whitespace').click(); await t.settle(300); await blur(t) } },
        { id: 'Uncommitted', title: 'Uncommitted changes', when: 'You pick Uncommitted changes.', crop: '[data-testid=changes]', act: async t => { await t.page.locator('.cd-bar > button').first().click(); await t.page.getByRole('menuitemradio').first().click(); await t.settle(500) } },
        { id: 'Commit', title: 'One commit', when: 'You pick a commit from the menu. Review flags never show here.', act: async t => { await t.page.locator('.cd-bar > button').first().click(); await t.page.getByRole('menuitemradio').nth(2).click(); await t.settle(500) } },
      ],
    },
    {
      id: 'note', title: 'Send a note about a line', about: 'A note goes to the agent as if you typed it in its terminal, with the file and the line in front.',
      code: ['screens/changes.tsx', 'diffrows.ts', 'dictation/promptbox.tsx'],
      boards: [
        { id: 'Note', title: 'Note being written', when: 'You click the plus of a line and write.', act: async t => { await note(t) } },
        { id: 'Note-Plus', title: 'Plus on a line', when: 'You point at a line of the new side.', hover: true, crop: `${file(DELIVER)} .cd-scroll`, act: async t => { await pick(t, DELIVER); await plus(t, DELIVER, 'const TIMEOUT_MS') } },
        { id: 'Note-Blocked', title: 'Note held while the agent waits on you', when: 'The agent asks for a permission or an answer, so a note would land in its question. A stopped agent shows a line like it.', clip: '.cd-note', world: w => edit(w, ID, { state: 'needs', lane: 'needs', need: 'permission', cmd: 'Allow Bash(npm test -- webhooks)?' }), act: t => note(t) },
        { id: 'Note-Stopped', title: 'Note held while the agent is stopped', when: 'A stopped agent has no terminal to type in.', clip: '.cd-note', world: w => edit(w, ID, { state: 'idle', lane: 'idle', isStopped: true, where: 'stopped', cmd: 'stopped, with no process' }), act: t => note(t) },
        { id: 'Note-Sending', title: 'Note being sent', when: 'You send it, and the app waits for the terminal to go quiet.', clip: '.cd-note', act: async t => { await note(t); await t.button('Send to Retry webhooks').click(); await t.settle(200); await blur(t) } },
        { id: 'Note-Sent', title: 'Note sent', when: 'The agent got the note.', act: async t => { await note(t); await t.page.clock.setFixedTime(NOW + 1000); await t.button('Send to Retry webhooks').click(); await t.page.getByTestId('toast').waitFor(); await t.page.clock.setFixedTime(NOW) } },
        { id: 'Note-Failed', title: 'Note not sent', when: 'Its terminal has ended, so there is nowhere to type. The note stays.', world: w => { w.ptyExit = 1 }, act: async t => { await note(t); await t.button('Send to Retry webhooks').click(); await t.page.getByTestId('toast').waitFor(); await blur(t) } },
        says('Note-Ended', 'Its terminal ended', 'The terminal ended while the note waited to go out.', { act: async t => { await t.page.evaluate(() => { const was = window.dominus.pty.open; window.__ptys = []; window.dominus.pty.open = (...a) => { window.__ptys.push(a[0]); return was(...a) } }); await t.page.locator('[data-agent=a-docs]').click(); await t.page.locator(`[data-agent=${ID}]`).click(); await t.settle(300); await t.page.getByRole('tab', { name: /Changes/ }).click(); await t.settle(400); await note(t); await t.button('Send to Retry webhooks').click(); for (const id of await t.page.evaluate(() => window.__ptys)) await t.fire('ptyExit', id, 0); await toast(t) } }),
        noteSays('Note-No-Window', 'No window holds its terminal', 'The terminal was open in another window that let go of it.', 'it has no terminal open'),
        noteSays('Note-Window-Closed', 'The other window closed', 'The terminal was open in another window, and you closed it while the note was on its way.', 'its window closed'),
        noteSays('Note-No-Answer', 'The other window didn’t answer', 'The window that holds the terminal is busy for 15 seconds.', 'its window didn’t answer'),
        noteSays('Note-Not-Open', 'The terminal didn’t open', 'The other window holds the terminal, but it did not start within 5 seconds.', 'its terminal didn’t open'),
      ],
    },
    {
      id: 'flags', title: 'Review flags', about: 'With review flags on in Settings, the agent marks the lines it wants you to look at. The bar above the files says how far you are.',
      code: ['flagview.tsx', 'flags.ts'],
      boards: [
        { id: 'Flags', title: 'Flags to review', when: 'The agent checked its diff and flagged five places.', world: w => review(w), act: async t => { await t.button('Next flag').click(); await t.settle(300); await t.button('Next flag').click(); await t.settle(300); await t.button('Next flag').click(); await t.settle(400); await blur(t) } },
        { id: 'Flags-Some', title: 'Some flags reviewed', when: 'You marked two flags reviewed. One flag is about the whole file.', world: w => review(w, { reviewed: ['f3:0', 'f4:0'] }), act: async t => { await pick(t, 'src/webhooks/notify.ts') } },
        { id: 'Flag-Kinds', title: 'The other kinds of flags', when: 'The agent names each flag for what could go wrong: Auth, Errors, Conflict, or Review for anything else.', clip: file(DELIVER), size: [1440, 2100], world: onlyKinds, act: t => pick(t, DELIVER) },
        { id: 'Flags-All', title: 'Every flag reviewed', when: 'You marked the last flag reviewed.', world: w => review(w, { reviewed: ['f1:0', 'f2:0', 'f3:0', 'f4:0', 'f5:0'] }), act: async t => { await pick(t, SQL) } },
        { id: 'Flags-Old', title: 'Files changed since the check', when: 'The agent changed two files after it flagged them. A flag is out of date when its own lines changed.', world: w => review(w, { changed: [QUEUE, DELIVER], stale: ['f3:0'], reviewed: ['f2:0'] }), act: async t => { await pick(t, DELIVER) } },
        { id: 'Flags-Clean', title: 'Checked with no flags', when: 'The agent checked its diff and found nothing for you.', crop: bar, world: w => review(w, { clean: true }) },
        { id: 'Flags-Unchecked', title: 'Not checked yet', when: 'The agent has not flagged this diff.', crop: bar, world: w => review(w, { unchecked: true }) },
        says('Flag-Not-Marked', 'Flag not marked reviewed', 'The agent flagged its diff again after you opened it.', { world: w => review(w), replies: { [REVIEWED]: fail(409, FLAG_GONE) }, act: async t => { await t.button('Mark reviewed').first().click(); await toast(t) } }),
        says('Flag-Not-Cleared', 'Flag not marked unreviewed', 'You take the mark off a flag that is gone.', { world: w => review(w, { reviewed: ['f1:0'] }), replies: { [REVIEWED]: fail(409, FLAG_GONE) }, act: async t => { await t.button('✓ Reviewed').first().click(); await toast(t) } }),
      ],
    },
    {
      id: 'nothing', title: 'Nothing to show, or it failed', about: 'What the tab says when there is no diff to read.',
      code: ['screens/changes.tsx', 'changesviewer.tsx', 'api.ts'],
      boards: [
        { id: 'Empty', title: 'No changes', when: 'The agent has not changed a file yet.', hash: at('changes', 'a-infra'), world: w => { w.changes = c => Object.assign(c, { root: '/home/dev/projects/infra', branch: 'main', main: null, base: 'work', files: [], counts: { work: 0, branch: null }, commits: [] }) } },
        { id: 'No-Repo', title: 'Not a git repository', when: 'The agent runs in a folder that git does not know.', hash: at('changes', 'a-infra'), world: w => edit(w, 'a-infra', { cwd: '/home/dev/notes', repo: 'notes' }), replies: { 'GET /v1/agents/*/changes': { status: 422, type: 'application/problem+json', body: { type: 'not-a-repo', title: "/home/dev/notes isn't in a git repository" } } } },
        { id: 'No-Folder', title: 'Agent with no folder', when: 'Dominus does not know where the agent runs.', crop: '[aria-label=Session]', hash: at('changes', 'a-infra'), world: w => edit(w, 'a-infra', { cwd: '', repo: '' }), replies: { 'GET /v1/agents/*/changes': { status: 422, type: 'application/problem+json', body: { type: 'not-a-repo', title: 'Terraform drift has no folder to read changes from.' } } } },
        { id: 'Loading', title: 'Reading the changes', when: 'The first read has not come back.', replies: { 'GET /v1/agents/*/changes': PENDING } },
        { id: 'File-Loading', title: 'Reading one diff', when: 'The list is there and a file’s diff has not come back.', clip: file(DELIVER), replies: { 'GET /v1/agents/*/changes/diff': PENDING }, act: t => pick(t, DELIVER) },
        { id: 'Failed', title: "Changes couldn't be read", when: 'Git failed in the agent’s folder.', replies: { 'GET /v1/agents/*/changes': { status: 422, type: 'application/problem+json', body: { type: 'git-failed', title: 'fatal: index file corrupt' } } } },
        { id: 'Old-List', title: 'The list stopped updating', when: 'The changes were read once, then git failed. You still see the last ones.', act: async t => { await pick(t, DELIVER); t.reply('GET /v1/agents/*/changes', { status: 422, type: 'application/problem+json', body: { type: 'git-failed', title: 'fatal: index file corrupt' } }); edit(t.w, ID, { cmd: 'Read(src/webhooks/deliver.ts)' }); await t.snapshot(); await t.page.locator('.cd > .banner').waitFor(); await t.settle(300); await blur(t) } },
        { id: 'File-Failed', title: "One file couldn't be read", when: 'The list came back but the diff of one file did not.', world: w => { const was = w.replies['GET /v1/agents/*/changes/diff']; w.replies['GET /v1/agents/*/changes/diff'] = o => (o.query.get('path') === SQL ? fail(422, 'fatal: unable to read 1d90e7c') : was(o)) } },
      ],
    },
    {
      id: 'look', title: 'Code colors and small windows', about: 'Settings has ten code color themes next to the app’s own. On a small window the file tree gets narrower and the code goes inline.',
      code: ['codecolors.ts', 'codethemes.ts', 'app.css'],
      boards: [
        { id: 'Theme-GitHub', title: 'GitHub dark colors', when: 'Code colors is set to GitHub dark.', world: w => w.setting('general.codeColors', 'github-dark'), act: async t => { await pick(t, DELIVER); await themed(t) } },
        { id: 'Narrow', title: 'Smallest window', when: 'The window is at its smallest size. Side by side is off until there is room.', size: [960, 600], isShut: true, world: w => review(w), act: t => pick(t, DELIVER) },
        { id: 'Details', title: 'Details over the diff', when: 'You click Details. On this tab the panel floats over the code.', act: async t => { await pick(t, DELIVER); await t.button('Details').click(); await blur(t) } },
      ],
    },
  ],
}
