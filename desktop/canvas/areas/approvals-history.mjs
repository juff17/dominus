import { ok, fail, PENDING, min, hour, go } from '../world.mjs'
import { PR229, PR231, ENDED, history, notes, note, pastOne, put, sync } from './approvals-data.mjs'

const past = go({ screen: 'approvals', tab: 'history' })
const at = key => go({ screen: 'approvals', tab: 'history', id: key })
const page = (approvals, total = approvals.length) => ok({ approvals, total })
const LIST = 'GET /v1/approval-history'
const withNotes = (list, waits = []) => w => { w.snapshot.notes = [...list]; put(w, waits); w.replies[LIST] = page(history()); w.replies['GET /v1/tickets'] = ok({ ...w.replies['GET /v1/tickets'].body, sessions: { 'a-checkout': { key: 'ENG-412', url: 'https://acme.atlassian.net/browse/ENG-412' } } }) }
const mine = { file: '1797710400000000000-4242', at: min(4), session: 'a-checkout', pane: '', agentId: 'a-checkout', title: 'ENG-412', message: 'The checkout tests pass. The PR is ready for a second review.', url: PR231.url }
const matches = q => history().filter(e => JSON.stringify(e).toLowerCase().includes(q.toLowerCase()))
const searching = ({ query }) => { const q = query.get('q'); const all = q ? matches(q) : history(); return page(all) }
const many = n => Array.from({ length: n }, (_, i) => {
  const [repo, what, forge] = [['api', 'Cache the price list', 'github'], ['web', 'Show the order date in lists', 'github'], ['docs', 'Fix the links in the start guide', 'github'], ['infra', 'Raise the memory of the worker', 'github']][i % 4]
  const ref = `#${200 - i}`
  return pastOne({ kind: 'push', settledAt: hour(5 + i * 7), by: i % 3 ? 'user' : 'auto', title: 'Push · 1 commit', message: `Pushed 1 commit to worktree-${repo}-${200 - i}, now at 3f9c2d1`, work: { repo, forge, mr: { ref, title: what, url: `https://github.com/acme/${repo}/pull/${200 - i}` }, branch: `worktree-${repo}-${200 - i}` } })
})
const paging = rest => ({ [LIST]: ({ query }) => (Number(query.get('limit')) > 100 ? rest : page(many(query.get('limit') === '1' ? 1 : 100), 148)) })
const toOlder = async t => { const b = t.page.locator('.more-btn'); await b.scrollIntoViewIfNeeded(); await t.page.getByRole('button', { name: /Loading older|load older/ }).waitFor(); await t.settle(200); await t.page.locator('aside.side').evaluate(e => e.scrollTo(0, e.scrollHeight)) }
const search = async (t, q) => { await t.page.getByLabel('Search history').fill(q); await t.settle(500) }
const bar = 'section[aria-label=Note] .ap-bar'
const link = (url, o = {}) => withNotes([note({ at: min(2), title: 'CI', message: 'The nightly run is red.', url, ...o })])
const SAID = { push: ['Push · 2 commits', 'push'], open: ['Open PR · Cache the price list', 'open'], retry: ['Retry job · unit', 'retry'], move: ['Move · 2 local commits onto 4f1c2aa', 'move'], worktree: ['Delete worktree · 1 uncommitted change', 'worktree'], jira: ['Jira comment', 'jira'], follow: ['Watch main · until it passes', 'follow'] }
const rejected = Object.values(SAID).map(([title, kind], i) => pastOne({ kind, title, outcome: 'rejected', settledAt: hour(i + 1), message: 'Rejected', work: { repo: 'api', forge: 'github', mr: PR229, branch: 'worktree-login-cookie-path' } }))
const agents = [['push', 'Push · 1 commit', 'done', 'Pushed 1 commit to worktree-login-cookie-path, now at 9e4d2b0'], ['retry', 'Retry job · build / lint', 'failed', 'gh: Unable to retry this workflow run because it was created over a month ago (HTTP 403)'], ['move', 'Move · 1 local commit onto 4f1c2aa', 'handed', 'Approved: the session moves its commits onto 4f1c2aa']]
const byOthers = agents.flatMap(([kind, title, outcome, message], i) => ['agent', 'auto'].map((by, k) => pastOne({ kind, title, outcome, by, message, settledAt: hour(1 + i * 2 + k), work: { repo: 'api', forge: 'github', mr: PR229, branch: 'worktree-login-cookie-path' } })))
const LONG = 'The export of a big account is slow because it reads every order into memory first, then sorts them, and only then starts to write the file, so nothing reaches the browser for half a minute and some browsers give up before the first byte arrives at all'
const HIST = ['screens/approval-history.tsx', 'screens/approval-history-model.ts']

export default {
  id: 'approvals-history', name: 'Approvals: notes and history', prefix: 'ApprHist', hash: go({ screen: 'approvals' }),
  world: w => { put(w, ['push', 'comment']); w.replies[LIST] = searching; w.replies['GET /v1/history'] = ({ query }) => ok({ agents: (query.get('ids') ?? '').includes(ENDED.id) ? [ENDED] : [], total: 1, helpers: 0 }) },
  sections: [
    {
      id: 'notes', title: 'Notes from your agents', about: 'A note is something an agent or Dominus wants you to know. It needs no answer, and it goes away after a while.', code: ['screens/notedetail.tsx', 'screens/approvals.tsx', 'screens/worklinks.ts', 'screens/moreactions.tsx'], world: withNotes(notes()),
      boards: [
        { id: 'Note', title: 'A note with a detail and a link', when: 'No proposal waits, so the first note is open.' },
        { id: 'Note-Ended', title: 'A note from a session that ended', when: 'Dominus kept a worktree after a merge, and the session it belonged to is gone. Notes sit below the proposals that wait.', world: withNotes(notes(), ['push', 'comment']), act: async t => { await t.page.locator('[data-note]').nth(2).click(); await t.settle(150) } },
        { id: 'Note-Menu', title: 'Where a note can take you', when: 'You press the three dots on a note about a PR from a ticket.', crop: [960, 32, 480, 320], world: withNotes([mine, ...notes()]), act: async t => { await t.button('More actions').click() } },
        { id: 'Note-Link-PR', title: 'A link to a PR', when: 'The session ended, so the PR is the only place to go.', clip: bar, world: link(PR231.url) },
        { id: 'Note-Link-Job', title: 'A link to a job', when: 'The link is to one job of a run.', clip: bar, world: link('https://gitlab.acme.dev/platform/billing/-/jobs/771204') },
        { id: 'Note-Link-Pipeline', title: 'A link to a pipeline', when: 'The link is to a whole run.', clip: bar, world: link('https://github.com/acme/web/actions/runs/20418871') },
        { id: 'Note-Link-Other', title: 'A link to another page', when: 'The link is to something Dominus does not know.', clip: bar, world: link('https://status.example.com/incidents/42') },
        { id: 'Note-Session-Only', title: 'No link, session still running', when: 'The only place to go is the session that wrote the note.', clip: bar, world: withNotes([note({ at: min(2), agentId: 'a-parser', title: 'Tokenizer', message: 'Halfway there.' })]) },
        { id: 'Note-Long', title: 'A long note', when: 'The heading is cut after two lines, and the message shows all of it.', world: withNotes([note({ at: min(2), agentId: 'a-export', title: 'Slow export', message: `${LONG}. Streaming the rows would fix it.` })]) },
        { id: 'Note-Dismissing', title: 'Dismissing a note', when: 'You pressed Dismiss and Dominus has not answered yet.', clip: bar, replies: { 'DELETE /v1/notes/*': PENDING }, act: async t => { await t.button('Dismiss').click() } },
        { id: 'Note-Dismissed', title: 'The next note opens', when: 'You dismissed the first note. It goes without a message.', act: async t => { t.reply('DELETE /v1/notes/*', { status: 204, type: '', body: null }); await t.button('Dismiss').click(); t.w.snapshot.notes.splice(0, 1); sync(t.w); await t.snapshot() } },
        { id: 'Note-Narrowest', title: 'The smallest window', when: 'The window is as narrow as it goes.', size: [960, 600] },
        { id: 'Note-Refused', title: 'The note was already removed', when: 'Its agent dismissed the note just before you did.', replies: { 'DELETE /v1/notes/*': fail(404, 'That note is gone.') }, act: async t => { await t.button('Dismiss').click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Note-Gone', title: 'The note you read is gone', when: 'The note expired while you had it open.', act: async t => { await t.page.locator('[data-note]').nth(1).click(); t.w.snapshot.notes.splice(1, 1); sync(t.w); await t.snapshot() } },
      ],
    },
    {
      id: 'history', title: 'Approval history', about: 'Everything that was approved, rejected or failed in the last 90 days, grouped by the work it was for.', code: HIST, hash: past,
      boards: [
        { id: 'History', title: 'One PR from start to now', when: 'You open History. The newest work is first, with its latest step open.' },
        { id: 'History-Opened', title: 'What was posted, and your edits', when: 'You opened the older steps of the same PR.', size: [1440, 1300], act: async t => { const shut = t.page.locator('button.past-event[aria-expanded=false]'); while (await shut.count()) await shut.first().click() } },
        { id: 'History-Bad', title: 'A push that failed and one handed back', when: 'One push was refused, and one was approved with a commit left out.', hash: at(`api/mr:${PR229.ref}`), act: async t => { await t.page.locator('button.past-event[aria-expanded=false]').click() } },
        { id: 'History-Rejected', title: 'A proposal you rejected', when: 'You said no to a comment, so nothing was posted.', hash: at('billing/mr:!128') },
        { id: 'History-Nothing-Done', title: 'What a reject left undone', when: 'You rejected one of each kind. Each step says what did not happen.', hash: at('api/mr:#229'), replies: { [LIST]: page(rejected) } },
        { id: 'History-Not-By-You', title: 'Approved by an agent or a setting', when: 'Automations let these run without you.', hash: at('api/mr:#229'), replies: { [LIST]: page(byOthers) } },
        { id: 'History-Long', title: 'A long title and a long text', when: 'The title is cut to fit, and the text shows all of it.', replies: { [LIST]: page([pastOne({ kind: 'general', title: `Comment · ${LONG}`, settledAt: hour(1), message: 'Posted the comment on acme/web#84', body: Array(6).fill(`${LONG}.`).join('\n\n'), work: { repo: 'web', forge: 'github', mr: { ref: '#84', title: LONG, url: 'https://github.com/acme/web/pull/84' }, branch: 'worktree-keep-filters' } })]) } },
        { id: 'History-Menu', title: 'Links from the history', when: 'The session has ended, and you can still open its past.', crop: [960, 32, 480, 260], hash: at('web/mr:#84'), act: async t => { await t.button('More actions').click() } },
        { id: 'History-Menu-Live', title: 'Links while the session runs', when: 'The session still runs, and the work has a PR and a ticket.', crop: [960, 32, 480, 260], act: async t => { await t.button('More actions').click() } },
        { id: 'History-No-Repo', title: 'Work with no repo or PR', when: 'The comment was on a ticket and its agent is gone.', hash: at('/ticket:ENG-377') },
        { id: 'History-No-Links', title: 'Nowhere to go from here', when: 'The worktree had no PR or ticket, and its session is gone.', hash: at('web/branch:worktree-old-export') },
        { id: 'Search', title: 'Search results', when: 'You searched for cookie.', act: t => search(t, 'cookie') },
        { id: 'Search-None', title: 'Nothing matches the search', when: 'You searched for something that was never approved.', act: t => search(t, 'kubernetes') },
        { id: 'Older-Loading', title: 'Older work is loading', when: 'You scrolled to the end of the list.', replies: paging(PENDING), act: toOlder },
        { id: 'Older-Failed', title: 'Older work could not be read', when: 'Dominus stopped answering while you scrolled.', replies: paging({ status: 0, type: '', body: null }), act: toOlder },
        { id: 'History-Many', title: 'More than 200 approvals', when: 'The count stops at 200.', clip: 'aside.side [role=radiogroup]', replies: { [LIST]: ({ query }) => page(many(query.get('limit') === '1' ? 1 : 100), 412) } },
        { id: 'History-Empty', title: 'Nothing settled yet', when: 'You have not approved or rejected anything in 90 days.', world: w => put(w, []), replies: { [LIST]: page([]) } },
        { id: 'History-Loading', title: 'The history is being read', when: 'You open History and it has not answered yet.', replies: { [LIST]: PENDING } },
        { id: 'History-Failed', title: 'The history could not be read', when: 'Dominus does not answer.', replies: { [LIST]: { status: 0, type: '', body: null } } },
        { id: 'History-Narrowest', title: 'The smallest window', when: 'The window is as narrow as it goes, so each step takes two lines.', size: [960, 600] },
      ],
    },
  ],
}
