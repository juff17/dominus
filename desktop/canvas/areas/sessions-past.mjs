import { ok, fail, PENDING, hour, day, go, glPr } from '../world.mjs'
import { past, pasts, runs, snap, terminals, tickets } from './sessions-data.mjs'
const at = id => go({ screen: 'session', agentId: id })
const side = '[aria-label=Agents]', view = '[aria-label="Past session"]', BEFORE = 1_000
const blur = t => t.page.evaluate(() => document.activeElement?.blur())
const toast = t => t.page.getByTestId('toast').waitFor()
const shut = w => { for (const g of ['needs', 'working', 'done', 'idle']) w.storage.local[`dominus.sessions.group.${g}`] = 'shut' }
const MR = glPr('billing', 126, 'Show the tax on refunds')
const turns = (from, list) => list.map(([role, text], i) => ({ role, text, at: from + i * 60_000 }))
const page = (list, nextCursor = null) => ok({ turns: [...list].reverse(), nextCursor })
const REFUNDS = turns(hour(7), [
  ['user', '/dominus:ticket-work https://acme.atlassian.net/browse/ENG-377'],
  ['assistant', 'I’ll read the ticket first, then find where refunds are drawn.'],
  ['tool', 'Read(src/refunds/summary.ts)'], ['tool', 'Read(src/invoices/tax.ts)'],
  ['assistant', 'An invoice works out its tax in one place, but a refund copies the total and drops the tax. I’ll use the same function for both.'],
  ['tool', 'Edit(src/refunds/summary.ts)'], ['tool', 'Edit(src/refunds/summary.test.ts)'], ['tool', 'Bash(npm test -- refunds)'],
  ['assistant', 'The tests pass: 31 passed, 0 failed.'],
  ['user', 'Show it on the PDF too.'],
  ['tool', 'Edit(src/pdf/refund.ts)'], ['tool', 'Bash(npm test)'],
  ['assistant', 'The refund PDF has its own tax line now. Two commits are on ENG-377-refund-tax, and the MR is open.\n\n- The refund page and the PDF share taxOf() with invoices.\n- Old refunds show their tax too, worked out from the invoice.'],
])
const STEPS = [
  ['tool', 'Read(src/teams/seats.sql)'], ['tool', 'Bash(npm test -- seats)'], ['assistant', 'Two tests fail: an owner who is also an admin counts twice.'],
  ['tool', 'Read(src/teams/members.ts)'], ['tool', 'Grep(memberships)'], ['assistant', 'The count joins memberships once for each role. I’ll count each person once.'],
  ['tool', 'Edit(src/teams/seats.sql)'], ['tool', 'Bash(npm test -- seats)'], ['assistant', 'Those pass. The billing page still shows the old number, so it must count on its own.'],
  ['tool', 'Read(src/billing/plan.ts)'], ['tool', 'Read(src/billing/plan.test.ts)'], ['user', 'Use the same query there. I don’t want two counts.'],
  ['tool', 'Edit(src/billing/plan.ts)'], ['tool', 'Bash(npm test -- billing)'], ['assistant', 'The billing page uses the same query now.'],
  ['tool', 'Bash(git diff --stat)'], ['assistant', 'Three files changed. I’ll check the report that sales gets each month.'], ['tool', 'Read(src/reports/seats.ts)'], ['tool', 'Read(src/reports/monthly.ts)'],
  ['assistant', 'The report reads a saved number, so old months stay as they were.'],
]
const SEATS = turns(day(1) - 100 * 60_000, Array.from({ length: 200 }, (_, i) => STEPS[i % STEPS.length])).map((t, i) => ({ ...t, at: t.at - i * 45_000 }))
const FLAKY = turns(hour(9), [
  ['user', 'Find out why the upload test fails one time in ten'], ['tool', 'Read(test/upload.test.ts)'], ['tool', 'Bash(npm test -- upload --repeat 50)'],
  ['assistant', 'It fails when two uploads get the same file name. I’ll run it again with a fixed clock.'], ['tool', 'Bash(npm test -- upload --repeat 200)'],
  ['assistant', 'API Error: Connection error.'],
])
const helpers = () => [
  past('p-mon-126', 'monitor !126', { repo: 'billing', kind: 'monitor', role: 'monitor', startedAt: hour(6), endedAt: hour(3), how: 'finished' }),
  past('p-draft', 'Draft: export limits', { repo: 'web', kind: 'drafter', role: 'writer', startedAt: hour(20), endedAt: hour(19), how: 'closed' }),
  past('p-mon-pipe', 'web main pipeline', { repo: 'web', kind: 'monitor', role: 'monitor', startedAt: day(2) - 3_600_000, endedAt: day(2) - 60_000, how: 'failed' }),
]
const NAMES = ['Cache the plan limits', 'Trim the docker image', 'Fix the invoice footer', 'Rename the jobs table', 'Speed up the seed script', 'Sort the audit log', 'Drop the old webhook', 'Check the rate limits']
const many = n => Array.from({ length: n }, (_, i) => past(`p-many-${i}`, NAMES[i % NAMES.length], { repo: ['api', 'web', 'billing', 'infra'][i % 4], how: ['finished', 'closed', 'finished'][i % 3], startedAt: day(5 + i / 2) - 3_600_000, endedAt: day(5 + i / 2) }))
const reopen = t => t.page.locator(`${view} header`).getByRole('button', { name: /^Reopen/ }).last().click()
const gone = (w, id, o) => Object.assign(w.past.find(p => p.id === id), { hasFolder: false, ...o })

const says = (id, title, when, { act = async t => { await reopen(t); await toast(t) }, ...o }) => ({ id: `Toast-${id}`, title, when, crop: '[data-testid=toast]', pad: 10, ...o, act: async t => { await act(t); await snap(t) } })
const REOPEN = 'POST /v1/history/*/reopen', TREE = '/home/dev/projects/billing/.claude/worktrees/ENG-377-refund-tax', T = 'Show the tax on refunds'
const no = message => ({ [REOPEN]: ok({ isOk: false, message }) })
const anew = async t => { await t.button('More actions').click(); await t.page.getByRole('menuitem', { name: /Reopen in new/ }).click(); await toast(t) }
const group = '[data-group=past]'

export default {
  id: 'sessions-past', name: 'Sessions: closed agents', prefix: 'Past',
  hash: at('p-refunds'),
  world: w => {
    terminals(w); tickets(w)
    w.storage.local['dominus.sessions.group.past'] = 'open'
    w.past = pasts(); w.helpers = helpers()
    w.replies['GET /v1/monitors'] = ok({ monitors: runs() })
    w.replies['GET /v1/history'] = ({ query, w }) => {
      const ids = query.get('ids')?.split(','), q = query.get('q') ?? '', limit = Number(query.get('limit') ?? 200)
      const found = [...w.past, ...(ids || query.get('helpers') === '1' ? w.helpers : [])].filter(p => (ids ? ids.includes(p.id) : `${p.title} ${p.repo} ${p.worktree} ${p.branch} ${p.ticket}`.toLowerCase().includes(q))).sort((a, b) => b.endedAt - a.endedAt)
      return ok({ agents: found.slice(0, limit), total: found.length, helpers: w.helpers.length })
    }
    w.replies['GET /v1/history/*/links'] = ok({ prs: [], tickets: [] })
    w.replies['GET /v1/history/p-refunds/links'] = ok({ prs: [MR], tickets: [{ key: 'ENG-377', url: 'https://acme.atlassian.net/browse/ENG-377' }] })
    w.replies['GET /v1/history/*/transcript'] = page(REFUNDS)
    w.replies['GET /v1/history/p-flaky/transcript'] = page(FLAKY)
    w.replies['GET /v1/history/p-seats/transcript'] = page(SEATS, String(BEFORE))
    const list = w.replies['GET /v1/prs'].body.prs
    list.push({ ...list[2], ...MR, author: 'dev', head: 'ENG-377-refund-tax', mine: true, review: false, reviews: { approvedBy: ['amy'], required: 2, changes: false, waiting: true, threads: 0, reviewers: ['amy', 'sam'] } })
  },
  sections: [
    {
      id: 'list', title: 'Closed agents in the list', about: 'Past is the last group in Sessions. Open it to read what a closed agent did, or to carry on with it.',
      code: ['screens/past.tsx', 'sidegroup.tsx', 'paging.tsx'],
      boards: [
        { id: 'Past', title: 'A closed agent and its transcript', when: 'You pick an agent that finished. The details show its ticket and its merge request.' },
        { id: 'Folded-Rows', title: 'The newest five', when: 'You open the group. Older agents and helpers wait behind the last two lines.', crop: group, pad: 4, world: shut },
        { id: 'Helpers', title: 'Monitors and drafters shown', when: 'You click the last line of the group. It also lists the agents Dominus started to watch or to draft.', clip: side, world: w => { shut(w); w.past = w.past.slice(0, 6); w.storage.local['dominus.sessions.past.helpers'] = 'on' }, act: async t => { await t.page.getByRole('button', { name: /^Show .* older/ }).click(); await blur(t) } },
        { id: 'Older-Failed', title: 'Older agents couldn’t be read', when: 'You scroll past the first 100 and the next read fails.', clip: side, world: w => { shut(w); w.past.push(...many(140)); const was = w.replies['GET /v1/history']; w.replies['GET /v1/history'] = o => (o.query.get('limit') === '200' ? fail(500, 'history is locked') : was(o)) }, act: async t => { await t.page.getByRole('button', { name: /^Show .* older/ }).click(); await t.page.locator(side).evaluate(e => { e.scrollTop = e.scrollHeight }); await t.page.getByText('Couldn’t read older').waitFor(); await t.page.locator(side).evaluate(e => { e.scrollTop = e.scrollHeight }); await blur(t) } },
        { id: 'Older-Loading', title: 'Older agents being read', when: 'You scroll past the first 100. More load by themselves.', clip: side, world: w => { shut(w); w.past.push(...many(140)); const was = w.replies['GET /v1/history']; w.replies['GET /v1/history'] = o => (o.query.get('limit') === '200' ? PENDING : was(o)) }, act: async t => { await t.page.getByRole('button', { name: /^Show .* older/ }).click(); await t.page.locator(side).evaluate(e => { e.scrollTop = e.scrollHeight }); await t.page.getByText('Reading older…').waitFor(); await t.page.locator(side).evaluate(e => { e.scrollTop = e.scrollHeight }); await blur(t) } },
        { id: 'Only-Helpers', title: 'Only helpers were closed', when: 'No agent of yours was closed yet, but Dominus closed some of its own.', crop: group, pad: 4, hash: at('a-parser'), world: w => { shut(w); w.past = [] } },
      ],
    },
    {
      id: 'read', title: 'Read what it did', about: 'The transcript is read-only. It has what you said, what the agent said and each tool it used.',
      code: ['screens/past.tsx'],
      boards: [
        { id: 'Failed', title: 'Agent that failed', when: 'Claude ended the agent with an error.', hash: at('p-flaky') },
        { id: 'Earlier', title: 'Long transcript of an agent you closed', when: 'It has more than 200 turns. Show older turns puts older ones on top.', hash: at('p-seats'), clip: view },
        { id: 'Blank', title: 'Transcript with nothing in it', when: 'The transcript is still being read, or nothing was said.', hash: at('p-cors'), clip: view, replies: { 'GET /v1/history/*/transcript': PENDING } },
        { id: 'Unread', title: 'Transcript couldn’t be read', when: 'The agent came back to the Board in the meantime.', hash: at('p-openapi'), clip: view, replies: { 'GET /v1/history/*/transcript': fail(409, "That agent is running again: it’s on the Board.") } },
      ],
    },
    {
      id: 'reopen', title: 'Reopen it or remove it', about: 'Reopen carries on the same conversation, in the same folder or in a new worktree.',
      code: ['screens/past.tsx', 'screens/moreactions.tsx'],
      boards: [
        { id: 'Menu', title: 'More actions open', when: 'You click the three dots. Without a worktree there is only a Remove button.', act: async t => { await t.button('More actions').click(); await blur(t) } },
        { id: 'Reopening', title: 'Reopen under way', when: 'You click Reopen and Claude is starting. The button waits.', clip: `${view} header`, replies: { 'POST /v1/history/*/reopen': PENDING }, act: async t => { await reopen(t); await blur(t) } },
        { id: 'Reopened', title: 'Reopened', when: 'Claude started it. It moves from Past to the live groups a moment later.', world: w => { w.replies['POST /v1/history/*/reopen'] = ({ w }) => { w.past = w.past.filter(p => p.id !== 'p-refunds'); return ok({ isOk: true, message: 'Reopened Show the tax on refunds in /home/dev/projects/billing/.claude/worktrees/ENG-377-refund-tax', jobId: 'job-new' }) } }, act: async t => { await reopen(t); await toast(t); await t.page.getByText('Reopening it').waitFor(); await blur(t) } },
        { id: 'Reopen-Failed', title: 'Reopen failed', when: 'The new worktree could not be made. Claude’s own errors show the same way.', world: w => { gone(w, 'p-refunds'); w.replies['POST /v1/history/*/reopen'] = ok({ isOk: false, message: "Couldn’t make the worktree: fatal: 'ENG-377-refund-tax' is already used by worktree at '/home/dev/projects/billing-2'" }) }, act: async t => { await reopen(t); await toast(t); await blur(t) } },
        says('Reopened-New', 'Reopened in a new worktree', 'You pick Reopen in new worktree.', { replies: { [REOPEN]: ok({ isOk: true, message: `Reopened ${T} in a new worktree, ${TREE}-2`, jobId: 'job-new' }) }, act: anew }),
        says('Not-Reopened', 'Claude couldn’t start it', 'Claude gave an error when it started.', { replies: no(`Couldn’t reopen ${T}: No conversation found with session ID p-refunds`) }),
        says('No-Transcript', 'Its transcript is gone', 'The transcript was deleted, so there is nothing to carry to a new worktree.', { replies: no(`Couldn’t reopen ${T}: Its transcript is gone.`), act: anew }),
        says('Not-Trusted', 'The repo isn’t trusted', 'Claude does not trust the folder yet.', { replies: no(`Claude doesn’t trust ~/projects/billing yet. Trust it on the Board to start ${T}`) }),
        says('No-Folder', 'Its folder just went', 'The folder was deleted after you opened this page.', { replies: { [REOPEN]: fail(409, `Its folder ${TREE} is gone, so it can’t reopen there. Reopen in new worktree makes a fresh one.`) } }),
        says('No-Repo', 'Its repo is gone', 'The whole repo was deleted, so no worktree can be made.', { replies: { [REOPEN]: fail(409, 'Its repo /home/dev/projects/billing is gone.') }, act: anew }),
        says('Running', 'It is running again', 'It was reopened somewhere else first.', { replies: { [REOPEN]: fail(409, "That agent is running again: it’s on the Board.") } }),
        says('Not-There', 'Not in History any more', 'It was removed in another window.', { replies: { [REOPEN]: fail(404, "That agent isn’t in History.") } }),
        says('No-Sandbox', 'The sandbox needs packages', 'Agents run in the sandbox, and its packages are missing.', { replies: no("A sandboxed agent can’t start: the sandbox needs bubblewrap and socat, which aren’t installed. Run ~/.local/share/dominus/current/install.sh in a terminal to install them (sudo), or turn off Run in the sandbox.") }),
        says('No-AppArmor', 'AppArmor stops the sandbox', 'Ubuntu blocks the sandbox until install has run once.', { replies: no("A sandboxed agent can’t start: Ubuntu’s AppArmor would stop every command it runs. Run ~/.local/share/dominus/current/install.sh in a terminal once (sudo) to give the sandbox its own AppArmor profile, or turn on Settings › General › Allow local sockets.") }),
        says('Holds-Home', 'The folder holds your home folder', 'A sandboxed agent may not run there.', { replies: no("A sandboxed agent can’t start in /home/dev: it holds your home folder, which the sandbox can’t keep it out of. Pick a project folder, or set Settings › General › Default folder to one.") }),
        { id: 'Worktree-Gone', title: 'Its worktree is gone', when: 'The worktree was deleted. Reopening makes a new one on the same branch.', hash: at('p-search'), world: w => { gone(w, 'p-search'); w.replies['GET /v1/history/*/transcript'] = page(turns(day(2) - 9 * 3_600_000, [['user', 'Let support search customers by email'], ['tool', 'Read(src/search/customers.ts)'], ['tool', 'Edit(src/search/customers.ts)'], ['assistant', 'Support can search by email now. The search ignores upper and lower case.']])) } },
        { id: 'Folder-Gone', title: 'Its folder is gone', when: 'It did not run in a worktree and its folder was deleted, so Reopen is off.', hash: at('p-alerts'), world: w => { gone(w, 'p-alerts', { cwd: '/home/dev/projects/infra-old', repo: 'infra-old' }); w.replies['GET /v1/history/*/transcript'] = page(turns(day(2) - 3_600_000, [['user', 'Quiet the disk alerts'], ['tool', 'Read(alerts/disk.yml)'], ['tool', 'Edit(alerts/disk.yml)'], ['assistant', 'The alert waits for 15 minutes over 90% now, so a nightly backup does not set it off.']])) } },
        { id: 'Remove-Ask', title: 'Remove question', when: 'You pick Remove from History. Afterwards the first live agent opens.', act: async t => { await t.button('More actions').click(); await t.page.getByRole('menuitem', { name: /Remove/ }).click() } },
        { id: 'Narrow', title: 'Smallest window', when: 'The window is at its smallest size. The details move behind a button.', size: [960, 600], isShut: true },
        { id: 'Narrow-Details', title: 'Details open in a small window', when: 'You click Details.', size: [960, 600], isShut: true, act: async t => { await t.button('Details', { exact: true }).click(); await blur(t) } },
      ],
    },
  ],
}
