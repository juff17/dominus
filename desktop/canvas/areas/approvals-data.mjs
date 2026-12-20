import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ok, fail, min, hour, day, HOME, agent, counts, ghPr, glPr } from '../world.mjs'
export { RETRY_FILES } from './approvals-files.mjs'
import { hex, sum, changed, fileDiff, RETRY_FILES, REBASE_FILES, DOC_FILES } from './approvals-files.mjs'

const SRC = { api: 'github', web: 'github', docs: 'github', infra: 'github', billing: 'gitlab' }
const EDIT = new Set(['reply', 'comment', 'general', 'jira', 'open'])
const gh = (repo, n) => ({ key: `github.com/acme/${repo}#${n}`, url: `https://github.com/acme/${repo}/pull/${n}`, host: 'github.com', project: `acme/${repo}`, number: n, forge: 'github', repo, ref: `#${n}` })
const gl = (repo, n) => ({ key: `gitlab.acme.dev/platform/${repo}#${n}`, url: `https://gitlab.acme.dev/platform/${repo}/-/merge_requests/${n}`, host: 'gitlab.acme.dev', project: `platform/${repo}`, number: n, forge: 'gitlab', repo, ref: `!${n}` })
const noPr = (repo, branch) => ({ key: `${SRC[repo]}/${repo}@${branch}`, url: '', host: SRC[repo] === 'gitlab' ? 'gitlab.acme.dev' : 'github.com', project: `${SRC[repo] === 'gitlab' ? 'platform' : 'acme'}/${repo}`, number: '', forge: SRC[repo], repo, ref: branch })
const work = o => ({ repo: '', forge: '', mr: null, ticket: '', branch: '', base: '', worktree: '', agent: '', ...o })
const mrOf = p => ({ ref: p.ref, title: p.title, url: p.url })
export const PR231 = mrOf(ghPr('api', 231, 'Retry failed checkouts with backoff'))
export const PR229 = mrOf(ghPr('api', 229, 'Set the session cookie path'))
export const MR128 = mrOf(glPr('billing', 128, 'Round invoices once, at the end'))
const W231 = work({ repo: 'api', forge: 'github', mr: PR231, ticket: 'ENG-412', branch: 'ENG-412-retry-checkouts', agent: 'monitor #231' })
const W229 = work({ repo: 'api', forge: 'github', mr: PR229, branch: 'worktree-login-cookie-path', worktree: 'login-cookie-path', agent: 'Login cookie path' })
const W128 = work({ repo: 'billing', forge: 'gitlab', mr: MR128, ticket: 'ENG-398', branch: 'ENG-398-invoice-rounding', agent: 'Review ENG-398' })

function make(o) {
  const h = o.headline ? { ref: o.pr?.ref ?? '', ...o.headline } : null
  return {
    id: `${o.at}-${o.kind}-${hex(o.name + o.kind, 6)}`, status: 'pending', preview: '', agentId: null, isRunning: false, canAlways: false, result: null,
    pr: null, body: null, briefing: null, thread: null, comment: null, context: null, alwaysPlaces: [], push: null, open: null, job: null, notice: null, onto: null, images: [],
    ...o,
    headline: h,
    title: h ? `${h.subject} · ${h.action}${h.detail ? `: ${h.detail}` : ''}` : o.title,
    isEditable: EDIT.has(o.kind),
    isOnApprovals: true,
  }
}

const sha = s => hex(s)
const commit = (subject, added, removed) => ({ sha: sha(subject), subject, added, removed, files: 1, note: '' })
const twoCommits = (a, b, files, first) => [commit(a, first[0], first[1]), commit(b, sum(files, 'add') - first[0], sum(files, 'del') - first[1])]
const place = (app, what) => `Automations › ${app} › ${what}`
const pushOf = (branch, worktree, commits, files) => ({ files, push: { local: branch, branch, remote: 'origin', command: '', worktree, lease: sha(`lease ${branch}`), head: sha(`head ${branch}`), commits, removes: [], checks: [] } })

export const KINDS = {
  reply: () => make({
    name: 'reply', kind: 'reply', at: min(2), agentId: 'a-mon-231', pr: gh('api', 231), work: W231, canAlways: true, alwaysPlaces: [place('GitHub', 'Reply to comments')],
    headline: { subject: 'ENG-412', action: 'Reply', detail: '@amy on src/checkout/retry.ts:17' },
    briefing: 'Amy asks whether a declined card is tried again. It isn’t, and there is a test for it. Say so, or tell me to change it.',
    thread: { id: 'rc:88120', author: 'amy', where: 'src/checkout/retry.ts:17', body: 'Does this also retry when the bank **declines** the card? A second try on `402` would look like fraud to some banks.', url: 'https://github.com/acme/api/pull/231#discussion_r88120' },
    body: 'No. Only a 5xx from the payment server is tried again, three times at most. A declined card fails at once, and the new test covers it.',
  }),
  push: () => make({
    name: 'push', kind: 'push', at: min(4), agentId: 'a-mon-231', pr: gh('api', 231), work: { ...W231, worktree: `${HOME}/api/.claude/worktrees/ENG-412-retry-checkouts` }, canAlways: true, alwaysPlaces: [place('GitHub', 'Fix review comments')],
    headline: { subject: 'ENG-412', action: 'Address review', detail: '2 commits' },
    ...pushOf('ENG-412-retry-checkouts', `${HOME}/api/.claude/worktrees/ENG-412-retry-checkouts`, twoCommits('Stop after three tries, and only retry a 5xx', 'Send one idempotency key for every try', RETRY_FILES, [24, 4]), RETRY_FILES),
  }),
  comment: () => make({
    name: 'comment', kind: 'comment', at: min(9), agentId: 'a-review', pr: gl('billing', 128), work: W128,
    headline: { subject: 'ENG-398', action: 'Comment', detail: 'src/invoice/total.ts:42' },
    body: 'This rounds each line before it adds them up, so an invoice with many lines can be a cent or two off. Could we add the lines first and round once?',
    context: 'The PDF at src/pdf/render.ts:88-94 already adds the raw lines, so the two can show different totals. `roundMoney` is only right for the last step. The rule is written down at https://acme.atlassian.net/browse/ENG-398.',
    comment: {
      path: 'src/invoice/total.ts', line: 42, side: 'RIGHT', sha: sha('128 head'), url: 'https://gitlab.acme.dev/platform/billing/-/merge_requests/128/diffs#5f2c_40_42',
      around: [
        { old: 38, new: 38, kind: '', text: 'export function totalOf(lines: Line[]): Money {' },
        { old: 39, new: 39, kind: '', text: '  let sum = 0' },
        { old: 40, new: null, kind: 'del', text: '  for (const l of lines) sum += l.price * l.count' },
        { old: null, new: 40, kind: 'add', text: '  for (const l of lines) {' },
        { old: null, new: 41, kind: 'add', text: '    const tax = l.price * l.count * l.taxRate' },
        { old: null, new: 42, kind: 'add', text: '    sum += roundMoney(l.price * l.count + tax)', at: true },
        { old: null, new: 43, kind: 'add', text: '  }' },
        { old: 41, new: 44, kind: '', text: '  return { amount: roundMoney(sum), currency: lines[0].currency }' },
        { old: 42, new: 45, kind: '', text: '}' },
      ],
    },
  }),
  rebase: () => make({
    name: 'rebase', kind: 'push', at: min(16), agentId: 'a-login', pr: gh('api', 229), work: { ...W229, worktree: `${HOME}/api/.claude/worktrees/login-cookie-path` }, canAlways: true, alwaysPlaces: [place('GitHub', 'Rebase, no conflicts')],
    headline: { subject: 'worktree-login-cookie-path', action: 'Rebase', detail: 'onto main (+3), 1 commit' },
    ...pushOf('worktree-login-cookie-path', `${HOME}/api/.claude/worktrees/login-cookie-path`, [commit('Set the session cookie path to /', 1, 1)], REBASE_FILES),
  }),
  open: () => make({
    name: 'open', kind: 'open', at: min(21), agentId: 'a-docs', pr: noPr('docs', 'worktree-webhook-docs'), work: work({ repo: 'docs', forge: 'github', branch: 'worktree-webhook-docs', base: 'main', worktree: `${HOME}/docs/.claude/worktrees/webhook-docs`, agent: 'API docs for webhooks' }), canAlways: true, alwaysPlaces: [place('GitHub', 'Open a finished PR')],
    headline: { subject: 'worktree-webhook-docs', action: 'Open PR', detail: 'Add a guide to webhooks' },
    open: { title: 'Add a guide to webhooks', base: 'main', from: sha('docs base') },
    body: `## What changed

- A new guide lists every webhook event, with one example each
- The old page about hooks moved to the archive
- The sidebar links to the new guide

## How to check it

1. Run \`npm run docs\` and open \`/guides/webhooks\`
2. Send yourself an \`order.paid\` event from the sandbox

**Not in this PR:** the retry rules, since they change next month.
`,
    ...pushOf('worktree-webhook-docs', `${HOME}/docs/.claude/worktrees/webhook-docs`, twoCommits('Write the webhook guide', 'Move the old hooks page to the archive', DOC_FILES, [14, 0]), DOC_FILES),
  }),
  jira: () => make({
    name: 'jira', kind: 'jira', at: min(27), agentId: 'a-checkout', pr: { key: 'jira:ENG-412', url: 'https://acme.atlassian.net/browse/ENG-412', number: 'ENG-412', forge: 'jira', repo: 'ENG-412', ref: '' }, work: { ...W231, forge: 'github', worktree: 'ENG-412-retry-checkouts', agent: 'Retry failed checkouts' }, canAlways: true, alwaysPlaces: [place('Jira', 'Post ticket comments')],
    headline: { subject: 'ENG-412', action: 'Jira comment', detail: '2 screenshots' },
    body: `Tested on the branch. A checkout now survives a payment server that is down for a few seconds.

- Server down for 1 second: paid on the second try
- Server down for good: the error shows after three tries
- Declined card: fails at once, as before

![The order is paid](checkout-paid.png)
![The error after three tries](checkout-error.png)`,
    images: ['/home/dev/.local/state/dominus/images/proposals/1797/0/checkout-paid.png', '/home/dev/.local/state/dominus/images/proposals/1797/1/checkout-error.png'],
  }),
  general: () => make({
    name: 'general', kind: 'general', at: min(7), agentId: 'a-review', pr: gl('billing', 128), work: W128, title: 'Comment on the MR',
    body: 'Two things before this merges: the total is rounded once per line, and the PDF has no test for a discount. The rest reads well.',
    context: 'A summary to go with the two comments on the code. `npm test -- invoice` passes.',
  }),
  retry: () => make({
    name: 'retry', kind: 'retry', at: min(3), agentId: 'a-mon-231', pr: gh('api', 229), work: { ...W229, worktree: '', agent: 'monitor #231' }, canAlways: true, alwaysPlaces: [place('GitHub', 'Retry flaky jobs on PRs')],
    headline: { subject: 'worktree-login-cookie-path', action: 'Retry job', detail: 'build / lint' },
    job: { id: '61200418', name: 'build / lint', stage: 'build', reason: 'the runner lost its connection while it installed packages', sha: sha('229 head'), run_id: 20418833 },
  }),
  move: () => make({
    name: 'move', kind: 'move', at: min(3), agentId: 'a-mon-231', pr: gh('api', 231), work: W231, canAlways: true, alwaysPlaces: [place('GitHub', 'Move my commits on top')], onto: sha('amy pushed'),
    headline: { subject: 'ENG-412', action: 'Move', detail: `2 local commits onto ${hex('amy pushed', 7)}` },
  }),
  follow: () => make({
    name: 'follow', kind: 'follow', at: min(1), agentId: 'a-mon-231', pr: gh('api', 231), work: { ...W231, base: 'main' }, canAlways: true, alwaysPlaces: [place('GitHub', 'Watch after merge')],
    headline: { subject: 'ENG-412', action: 'Watch main', detail: 'until it passes' },
    briefing: `#231 merged as ${hex('merge 231', 8)}. Its monitor can stay and watch the pipeline on main until it passes. Reject to end the monitor now.`,
  }),
  worktree: () => make({
    name: 'worktree', kind: 'worktree', at: min(1), pr: { key: `worktree:${HOME}/web/.claude/worktrees/dark-mode`, url: '', number: '', forge: '', repo: 'web', ref: 'worktree-dark-mode' }, work: work({ repo: 'web', branch: 'worktree-dark-mode' }), canAlways: true, alwaysPlaces: [place('Sessions', 'Delete unsaved work too')],
    headline: { subject: 'dark-mode', action: 'Delete worktree', detail: '3 uncommitted changes and 1 unpushed commit' },
    briefing: `The session using ${HOME}/web/.claude/worktrees/dark-mode closed. The worktree holds 3 uncommitted changes and 1 unpushed commit. Delete removes the worktree and its branch worktree-dark-mode for good. Reject keeps both.`,
  }),
  notice: () => make({
    name: 'notice', kind: 'notice', at: min(3), agentId: 'a-mon-231', pr: gh('api', 231), work: W231, title: 'deploy / preview needs a setting changed',
    job: { name: 'deploy / preview', id: '61200977', stage: 'deploy', url: 'https://github.com/acme/api/actions/runs/20418840/job/61200977' },
    notice: { category: 'setting', cause: 'Error: PREVIEW_BUCKET is not set (deploy/preview.ts:14)', fix: 'Add PREVIEW_BUCKET to the variables of the preview environment, under Settings › Environments in the acme/api repo. Staging uses acme-staging-files, so acme-preview-files fits.' },
  }),
}

const SUMMARY = ['id', 'kind', 'status', 'at', 'title', 'headline', 'preview', 'agentId', 'isRunning', 'isEditable', 'isOnApprovals', 'canAlways', 'result', 'work']
const brief = p => Object.fromEntries(SUMMARY.map(k => [k, p[k]]))

export const SCHEDULED = () => make({ name: 'sched', kind: 'retry', at: min(34), status: 'scheduled', agentId: 'a-mon-231', pr: gh('api', 231), work: W231, headline: { subject: 'ENG-412', action: 'Retry job', detail: 'unit' }, result: { isOk: true, message: 'Runs when run 20418840 ends: GitHub retries a job only once its whole run has ended', at: min(30) } })
export const HANDED = () => make({ name: 'handed', kind: 'move', at: min(58), status: 'handed', agentId: 'a-login', pr: gh('api', 229), work: W229, headline: { subject: 'worktree-login-cookie-path', action: 'Move', detail: '1 local commit onto 4f1c2aa' }, result: { isOk: true, message: 'Approved: the session moves its commits onto 4f1c2aa', at: min(50) } })
export const HANDED_GONE = () => make({ name: 'handed2', kind: 'push', at: hour(2), status: 'handed', pr: gh('web', 87), work: work({ repo: 'web' }), headline: { subject: 'faster-search', action: 'Address review', detail: '3 commits' }, result: { isOk: true, message: 'Approved without 1 commit(s): the session drops them, checks and asks again', at: hour(2) } })

export function sync(w) {
  const all = w.ap.all
  const wait = all.filter(p => p.status === 'pending' || p.status === 'failed').sort((a, b) => b.at - a.at)
  w.snapshot.proposals = wait.map(brief)
  w.snapshot.handed = all.filter(p => p.status === 'handed').map(p => ({ ...brief(p), isOnApprovals: false, isEditable: false, canAlways: false }))
  w.snapshot.scheduled = all.filter(p => p.status === 'scheduled').map(p => ({ ...brief(p), isOnApprovals: false, isEditable: false, canAlways: false }))
  w.snapshot.counts = counts(w.snapshot.agents, { proposals: wait.length, notes: w.snapshot.notes.length })
}

export const find = (w, name) => w.ap.all.find(p => p.name === name)
export const change = (w, name, part) => { Object.assign(find(w, name), part); sync(w) }
export const drop = (w, name) => { w.ap.all = w.ap.all.filter(p => p.name !== name); sync(w) }
export const failed = message => ({ status: 'failed', canAlways: false, isRunning: false, result: { isOk: false, message, at: min(0) } })

export const diffReply = p => ({ from: p.push.lease, to: p.push.head, files: p.files.map(({ before, after, ...f }) => ({ untracked: false, binary: false, viewed: false, ...f })), diff: '', isCut: false, review: p.review ?? null })

export function put(w, names, extra = []) {
  w.ap = { all: [...names.map(n => KINDS[n]()), ...extra] }
  sync(w)
  const at = path => w.ap.all.find(p => p.id === decodeURIComponent(path.split('/')[3].split('?')[0]))
  w.replies['GET /v1/approval-history'] = ok({ approvals: [], total: 64 })
  w.replies['GET /v1/proposals/*'] = ({ path }) => { const p = at(path); if (!p) return fail(404, 'That approval is gone'); const { files, review, name, ...full } = p; return ok(full) }
  w.replies['GET /v1/proposals/*/diff'] = ({ path, query }) => {
    const p = at(path)
    if (!p) return fail(404, 'That approval is gone')
    const one = query.get('path')
    if (!one) return ok(diffReply(p))
    const f = p.files.find(x => x.path === one)
    return ok({ ...diffReply(p), diff: f ? fileDiff(f, query.get('full') === 'true') : '', isCut: false })
  }
  w.replies['PUT /v1/proposals/*/viewed'] = ({ body }) => ok({ ...body })
  w.replies['PUT /v1/proposals/*/flags/reviewed'] = ({ body, path }) => {
    for (const f of at(path)?.files ?? []) for (const x of f.review?.flags ?? []) if (x.id === body.id) x.isReviewed = body.reviewed
    return ok({ ...body })
  }
}

const picture = file => { const p = join(import.meta.dirname, file); return existsSync(p) ? { status: 200, type: 'image/png', bytes: readFileSync(p).toString('base64') } : fail(404, 'That screenshot is gone.') }
export const shots = { 'GET /v1/proposals/*/images/0': () => picture('approvals-shot-paid.png'), 'GET /v1/proposals/*/images/1': () => picture('approvals-shot-error.png') }

export const answer = (isOk, message) => ok({ isOk, message })

export async function approved(t, name, message, button) {
  t.reply('POST /v1/proposals/*/approve', () => answer(true, message))
  await t.button(button, { exact: true }).click()
  await t.page.getByTestId('toast').waitFor()
  drop(t.w, name)
  await t.snapshot()
}
export async function refused(t, name, message, button) {
  t.reply('POST /v1/proposals/*/approve', () => { change(t.w, name, failed(message)); return answer(false, message) })
  await t.button(button, { exact: true }).click()
  await t.page.getByTestId('toast').waitFor()
  await t.snapshot()
}
export async function running(t, name, button) {
  const { PENDING } = await import('../world.mjs')
  t.reply('POST /v1/proposals/*/approve', PENDING)
  await t.button(button, { exact: true }).click()
  change(t.w, name, { isRunning: true })
  await t.snapshot()
}
export const tick = async (t, n) => { const boxes = t.page.locator('[data-diff-file] .cd-check input'); for (let i = 0; i < n; i++) { await boxes.nth(i).check(); await t.settle(60) } }
export const tickAll = async t => { await t.page.locator('.ap-dbar .cd-check input').check(); await t.settle(120) }
export const toTop = t => t.page.locator('section[aria-label=Proposal] .stack').evaluate(e => e.scrollTo(0, 0))

export const extraAgent = { tax: agent({ id: 'a-tax', title: 'Tax on credit notes', repo: 'billing', branch: 'ENG-405-credit-tax', role: 'worker', state: 'done', cmd: 'The tax on credit notes is fixed.', stateSince: min(6), since: hour(1), ctx: 48_000, tickets: ['ENG-405'], last: { who: 'agent', text: 'The tax on credit notes is fixed. I proposed the MR.' } }) }
export const openMr = () => make({
  name: 'openmr', kind: 'open', at: min(5), agentId: 'a-tax', pr: noPr('billing', 'ENG-405-credit-tax'), work: work({ repo: 'billing', forge: 'gitlab', ticket: 'ENG-405', branch: 'ENG-405-credit-tax', base: 'main', agent: 'Tax on credit notes' }), canAlways: true, alwaysPlaces: [place('GitLab', 'Open a finished PR')],
  headline: { subject: 'ENG-405', action: 'Open MR', detail: 'Take the tax off credit notes once' },
  open: { title: 'Take the tax off credit notes once', base: 'main', from: sha('billing base') },
  body: 'A credit note took the tax off twice when the invoice had a discount.\n\n- `creditOf` now starts from the net price\n- Two tests cover a credit note with and without a discount\n',
  ...pushOf('ENG-405-credit-tax', `${HOME}/billing/.claude/worktrees/ENG-405-credit-tax`, [commit('Take the tax off credit notes once', 1, 1)], changed([{ path: 'src/invoice/credit.ts', before: `export function creditOf(i: Invoice): Money {\n  return less(i.total, taxOf(i.total))\n}\n`, after: `export function creditOf(i: Invoice): Money {\n  return less(i.net, taxOf(i.net))\n}\n` }])),
})
export const otherWork = { ended: () => make({ name: 'ended', kind: 'jira', at: min(6), pr: { key: 'jira:ENG-377', url: 'https://acme.atlassian.net/browse/ENG-377', number: 'ENG-377', forge: 'jira', repo: 'ENG-377', ref: '' }, work: work({ ticket: 'ENG-377' }), headline: { subject: 'ENG-377', action: 'Jira comment', detail: '' }, body: 'Tested: the report opens with ten thousand rows.', canAlways: true, alwaysPlaces: [place('Jira', 'Post ticket comments')] }) }
export const ghComment = () => make({
  name: 'ghcomment', kind: 'comment', at: min(5), pr: gh('web', 87), work: work({ repo: 'web', forge: 'github', mr: { ref: '#87', title: '', url: 'https://github.com/acme/web/pull/87' } }),
  headline: { subject: 'faster-search', action: 'Comment', detail: 'src/search/index.ts:12' },
  body: 'nit: `query` can be empty here, and then every row matches. Return early?',
  comment: { path: 'src/search/index.ts', line: 12, side: 'RIGHT', sha: sha('87 head'), url: 'https://github.com/acme/web/pull/87/files#diff-a1R12', around: [
    { old: 9, new: 9, kind: '', text: '' },
    { old: 10, new: 10, kind: '', text: 'export function search(query: string, rows: Row[]): Row[] {' },
    { old: 11, new: null, kind: 'del', text: '  return rows.filter(r => r.name.includes(query))' },
    { old: null, new: 11, kind: 'add', text: '  const needle = query.trim().toLowerCase()' },
    { old: null, new: 12, kind: 'add', text: '  return rows.filter(r => r.key.startsWith(needle) || r.name.toLowerCase().includes(needle))', at: true },
    { old: 12, new: 13, kind: '', text: '}' },
  ] },
})
export const oldLine = () => ({ ...ghComment(), name: 'oldline', headline: { subject: 'faster-search', action: 'Comment', detail: 'src/search/legacy.ts:204', ref: '#87' }, title: 'faster-search · Comment: src/search/legacy.ts:204', body: 'This check for an empty list is gone. Is it safe to drop?', comment: { path: 'src/search/legacy.ts', line: 204, side: 'LEFT', sha: sha('87 head'), url: 'https://github.com/acme/web/pull/87/files#diff-b2L204' } })

const FLAG = (id, start, end, kind, why, o = {}) => ({ id: `${hex(id)}:0`, start, end, kind, why, isStale: false, isReviewed: false, ...o })
export function flag(w, { reviewed = [], stale = false, files } = {}) {
  w.setting('approvals.flags', true)
  const p = find(w, 'push')
  const r = id => ({ isReviewed: reviewed.includes(id) })
  p.review = { checkedAt: min(6) }
  const own = files ?? [
    [FLAG('key', 14, 15, 'data', 'One key covers all three tries, so the payment server charges the card once. A new key per try would charge it again.', r('key'))],
    [FLAG('tries', 2, 2, 'rule', 'Three tries is my guess. The ticket only says a few.', stale ? { isStale: true } : r('tries'))],
    [FLAG('whole', null, null, 'unsure', 'There is no test for a timeout, since I could not tell what the server does with a late charge.', r('whole'))],
  ]
  p.files = p.files.map((f, i) => ({ ...f, review: { isChecked: !(stale && i === 1), flags: own[i] ?? [] } }))
  return p
}

const past = o => ({ outcome: 'done', by: 'user', proposedAt: o.settledAt - 180_000, url: '', body: '', isEdited: false, thread: null, commits: [], agentId: null, ...o, id: `${o.settledAt}-${o.kind}-${hex(o.title + o.settledAt, 6)}`, work: work(o.work) })
const com = (subject, added, removed, isDropped = false) => ({ sha: sha(subject), subject, added, removed, isDropped })
const CSV = { repo: 'web', forge: 'github', mr: { ref: '#84', title: 'Keep the filters when you page', url: 'https://github.com/acme/web/pull/84' }, branch: 'worktree-keep-filters', agent: 'Keep the filters' }
export const history = () => [
  past({ kind: 'push', settledAt: min(18), agentId: 'a-mon-231', work: W231, title: 'Fix CI · 2 commits', message: 'Pushed 2 commits to ENG-412-retry-checkouts, now at 3f9c2d1', commits: [com('Wait for the fake payment server to start', 9, 2), com('Type the retry helper', 4, 4)] }),
  past({ kind: 'reply', settledAt: min(31), by: 'agent', agentId: 'a-mon-231', work: W231, title: 'Reply · @sam on src/checkout/client.ts:21', message: 'Posted the reply to @sam', thread: { author: 'sam', where: 'src/checkout/client.ts:21', body: 'Is 8 seconds enough for `POST /v2/charges` at night?' }, body: 'The slowest charge last month took 5.1 seconds, so 8 leaves room.' }),
  past({ kind: 'retry', settledAt: min(64), by: 'auto', agentId: 'a-mon-231', work: W231, title: 'Retry job · unit', message: 'Retried unit' }),
  past({ kind: 'jira', settledAt: hour(2), outcome: 'failed', agentId: 'a-checkout', work: W231, title: 'Jira comment · 1 screenshot', message: 'HTTP 413 on /rest/api/2/issue/ENG-412/attachments: The attachment is too large', body: 'Tested on the branch. The order is paid on the second try.' }),
  past({ kind: 'open', settledAt: hour(3), agentId: 'a-checkout', work: { ...W231, base: 'main', agent: 'Retry failed checkouts' }, title: 'Open PR · Retry failed checkouts with backoff', message: 'Pushed 3 commits to ENG-412-retry-checkouts and opened https://github.com/acme/api/pull/231', url: PR231.url, isEdited: true, body: '## What changed\n\nA checkout that fails because the payment server is down is tried again, with a longer wait each time.\n\n## How to check it\n\nStop the fake payment server, pay, and start it again within a second.', commits: [com('Add withRetry', 31, 0), com('Retry a failed charge', 6, 2), com('Test a charge that works', 12, 0)] }),
  past({ kind: 'comment', settledAt: min(40), outcome: 'rejected', agentId: 'a-review', work: W128, title: 'Comment · src/pdf/render.ts:90', message: 'Rejected', body: 'nit: this could be a map.' }),
  past({ kind: 'general', settledAt: min(52), agentId: 'a-review', work: W128, title: 'Comment on the MR', message: 'Posted the comment on platform/billing!128', body: 'Reading this now. The tests pass here.' }),
  past({ kind: 'push', settledAt: hour(4), outcome: 'handed', agentId: 'a-login', work: W229, title: 'Push · 3 commits', message: 'Approved without 1 commit(s): the session drops them, checks and asks again', commits: [com('Set the session cookie path to /', 1, 1), com('Log every cookie while I look', 14, 0, true), com('Test the cookie on /admin', 22, 0)] }),
  past({ kind: 'push', settledAt: hour(5), outcome: 'failed', agentId: 'a-login', work: W229, title: 'Push · 1 commit', message: 'Someone pushed to worktree-login-cookie-path since 77aa01c (now 9e4d2b0); nothing was pushed', commits: [com('Set the session cookie path to /', 1, 1)] }),
  past({ kind: 'open', settledAt: day(1), agentId: 's-filters', work: CSV, title: 'Open PR · Keep the filters when you page', message: 'Pushed 1 commit to worktree-keep-filters and opened https://github.com/acme/web/pull/84', url: CSV.mr.url, body: 'The filters were lost on page two.', commits: [com('Keep the filters in the URL', 18, 5)] }),
  past({ kind: 'worktree', settledAt: day(2), outcome: 'rejected', work: { repo: 'web', branch: 'worktree-old-export' }, title: 'Delete worktree · 1 uncommitted change', message: 'Rejected' }),
  past({ kind: 'jira', settledAt: day(9), agentId: 's-report', work: { ticket: 'ENG-377' }, title: 'Jira comment', message: 'Posted to ENG-377', body: 'Tested: the report opens with ten thousand rows.' }),
].sort((a, b) => b.settledAt - a.settledAt)
export const pastOne = past
export const ENDED = { id: 's-filters', jobId: 'job-filters', title: 'Keep the filters', repo: 'web', worktree: 'keep-filters', branch: 'worktree-keep-filters', ticket: '', cwd: `${HOME}/web/.claude/worktrees/keep-filters`, prompt: 'Keep the filters when you page', startedAt: day(2), endedAt: day(1), how: 'finished', kind: 'agent', role: null, hasFolder: true }

export const note = o => ({ file: `${o.at}000000-4242`, session: o.agentId ?? 's-ended', pane: '', agentId: null, ...o })
export const notes = () => [
  note({ at: min(1), agentId: 'a-export', title: 'Export timing', message: 'The export takes 41 seconds for the biggest account. 38 of those are one query.', detail: 'select * from orders where account_id = 5512 order by created_at', url: 'https://github.com/acme/web/actions/runs/20418871' }),
  note({ at: min(6), agentId: 'a-mon-231', title: 'PR #231', message: 'All checks passed and Amy approved. It can be merged.', url: 'https://github.com/acme/api/pull/231' }),
  note({ at: min(13), title: 'billing!121 merged: worktree kept', message: `Removing ${HOME}/billing/.claude/worktrees/babysit-121 would lose 1 uncommitted change. Save what you need, then remove it and its babysit branch yourself.` }),
]

export const readable = t => t.page.evaluate(() => {
  const real = window.fetch
  window.fetch = async u => {
    const img = [...document.images].find(i => i.src === String(u))
    if (!img || !String(u).startsWith('blob:')) return real(u)
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    c.getContext('2d').drawImage(img, 0, 0)
    const b = await new Promise(r => c.toBlob(r, 'image/png'))
    return new Response(b, { headers: { 'content-type': 'image/png' } })
  }
})

export const glReply = () => ({ ...KINDS.reply(), id: `${min(5)}-reply-a1b2c3`, name: 'glreply', at: min(5), agentId: null, pr: gl('billing', 128), work: { ...W128, agent: '' }, alwaysPlaces: [place('GitLab', 'Reply to comments')], headline: { subject: 'ENG-398', action: 'Reply', detail: '@sam on src/invoice/total.ts:44', ref: '!128' }, title: 'ENG-398 · Reply: @sam on src/invoice/total.ts:44', briefing: null, thread: { id: 'note:55120', author: 'sam', where: 'src/invoice/total.ts:44', body: 'Why round here at all?' }, body: 'So the PDF and the page show the same number.' })
export const pipeRetry = () => ({ ...KINDS.retry(), id: `${min(2)}-retry-d4e5f6`, name: 'piperetry', at: min(2), pr: { key: 'gitlab.acme.dev/platform/billing/pipelines/90412', url: 'https://gitlab.acme.dev/platform/billing/-/pipelines/90412', host: 'gitlab.acme.dev', project: 'platform/billing', number: 90412, forge: 'gitlab', repo: 'billing', ref: 'pipeline #90412', isPipeline: true }, work: work({ repo: 'billing', forge: 'gitlab', agent: 'monitor #231' }), alwaysPlaces: [place('GitLab', 'Retry flaky watched jobs')], headline: { subject: 'billing pipeline #90412', action: 'Retry job', detail: 'integration', ref: 'pipeline #90412' }, title: 'billing pipeline #90412 · Retry job: integration', job: { id: '771204', name: 'integration', stage: 'test', reason: 'the database container did not start in time' } })
