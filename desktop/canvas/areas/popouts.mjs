import { PENDING, fail, go, min, ok } from '../world.mjs'
import { busy, changes, diagrams, drawsPicture, openable, proposal, proposalDetail, recount, running, stoppedAgents, unanswered } from './shell-data.mjs'

const toast = '[data-testid=toast]'
const main = { id: 1, address: null }
const agentWin = (id, agentId, tab = 'terminal') => ({ id, address: { kind: 'agent', id: agentId, tab } })
const pageWin = (id, page) => ({ id, address: { kind: 'page', page } })
const pop = [900, 640], tall = [420, 600], least = [420, 300]
const A = 'pop/agent/a-parser'
const session = (tab = 'terminal') => go({ screen: 'session', agentId: 'a-parser', tab })
const opened = (...list) => w => { w.win.list = [main, ...list] }
const inPop = (id = 'a-parser', tab = 'terminal') => w => { w.win.me = 2; w.win.list = [main, agentWin(2, id, tab)] }
const inPage = page => w => { w.win.me = 2; w.win.list = [main, pageWin(2, page)] }
const held = (win, agentId = 'a-parser') => w => { w.win.holders = [{ agentId, win, isShown: true }] }
const all = (...f) => w => { for (const g of f) g(w) }
const openMenu = async t => { await t.page.getByRole('button', { name: /open windows?$/ }).click(); await t.page.getByRole('menu', { name: 'Open windows' }).waitFor() }
const gone = async t => { t.w.snapshot.agents = t.w.snapshot.agents.filter(a => a.id !== 'a-parser'); recount(t.w); await t.snapshot(); await t.settle(250) }
const few = [pageWin(2, 'board'), agentWin(3, 'a-checkout'), agentWin(4, 'a-parser', 'changes')]
const twelve = [pageWin(2, 'board'), pageWin(3, 'logs'), pageWin(4, 'monitors'), pageWin(5, 'todo'), agentWin(6, 'a-checkout'), agentWin(7, 'a-export'), agentWin(8, 'a-parser'), agentWin(9, 'a-review', 'changes'), agentWin(10, 'a-login', 'diagrams'), agentWin(11, 'a-docs', 'shell'), agentWin(12, 'a-infra'), agentWin(13, 'a-flaky')]
const reply = proposal({ id: 'p-reply', kind: 'reply', title: 'Reply to amy on #231', agentId: 'a-mon-231', isEditable: true, at: min(9) })
const approval = w => {
  w.snapshot.proposals = [reply]
  recount(w)
  w.replies['GET /v1/proposals/p-reply'] = ok(proposalDetail(reply, { body: 'Good catch. The cap is five tries now, and the last error is logged.', pr: { forge: 'gh', project: 'acme/api', repo: 'api', number: 231, ref: '#231', url: 'https://github.com/acme/api/pull/231' }, thread: { author: 'amy', body: 'Should there be a cap on the number of tries?', where: 'src/checkout/retry.ts:18', url: 'https://github.com/acme/api/pull/231' } }))
}
const picksParser = async t => { await t.page.locator('aside [data-agent=a-parser]').click(); await t.settle(1500) }
const PAGES = [
  ['Hub', 'hub', 'Hub'],
  ['Board', 'board', 'Board'],
  ['Sessions', 'session', 'Sessions'],
  ['Logs', 'logs', 'Logs'],
  ['Monitors', 'monitors', 'Monitors'],
  ['Approvals', 'approvals', 'Approvals'],
  ['Tickets', 'tickets', 'Tickets'],
  ['Todo', 'todo', 'Todo'],
  ['Diagrams', 'diagrams', 'Diagrams'],
]

export default {
  id: 'popouts', name: 'Pop-out windows', prefix: 'Pop',
  world: w => { busy(w); changes(w); diagrams(w); running(w); openable(w); approval(w) },
  sections: [
    {
      id: 'open', title: 'Opening a window', about: 'Any session and any page except Automations and Settings can open in a window of its own. Use the arrow button in its header, Ctrl+click or the middle mouse button.',
      code: ['screens/popout.tsx', 'windows.ts', '../main/windows.ts'],
      boards: [
        { id: 'Open', title: 'The button on a session', when: 'You point at the arrow button in the header of a session.', hash: session(), hover: true, act: async t => { await t.button('Open Streaming tokenizer in its own window').hover() } },
        { id: 'Open-Page', title: 'The button on a page', when: 'You point at the arrow button in the header of a page.', hash: 'board', crop: 'main[aria-label=Board] > header', pad: 16, hover: true, act: async t => { await t.button('Open Board in its own window').hover() } },
        { id: 'Limit', title: 'Twelve windows are open', when: 'You open one more window when twelve are already open.', hash: session(), world: w => { w.snapshot.agents.push(stoppedAgents()[0]); opened(...twelve)(w); w.win.popOut = '12 windows are open already. Close one first.' }, act: async t => { await t.button('Open Streaming tokenizer in its own window').click(); await t.page.locator(toast).waitFor() } },
      ],
    },
    {
      id: 'menu', title: 'Windows menu', about: 'The title bar of the main window counts the open windows. Its menu brings one to the front or closes them all.',
      code: ['screens/popout.tsx', 'screens/titlebar.tsx'],
      hash: 'board',
      boards: [
        { id: 'Menu', title: 'Menu open', when: 'A page and two sessions are in their own windows.', world: opened(...few), act: openMenu },
        { id: 'Menu-None', title: 'No window open', when: 'The button is gone when there is nothing to list.', crop: [1120, 0, 320, 44] },
        { id: 'Menu-One', title: 'One window open', when: 'You opened one window.', crop: [1120, 0, 320, 44], world: opened(pageWin(2, 'board')) },
        { id: 'Menu-Three', title: 'Three windows open', when: 'The button shows how many there are.', crop: [1120, 0, 320, 44], world: opened(...few) },
        { id: 'Menu-Rows', title: 'Every kind of row', when: 'The list holds a page, sessions on each tab, one that stopped and one that ended.', crop: [950, 0, 490, 480], world: w => { w.snapshot.agents.push(stoppedAgents()[0]); opened(pageWin(2, 'logs'), agentWin(3, 'a-export'), agentWin(4, 'a-parser', 'changes'), agentWin(5, 'a-login', 'diagrams'), agentWin(6, 'a-infra', 'shell'), agentWin(7, 'a-flaky'), agentWin(8, 'a-gone'))(w) }, act: openMenu },
        { id: 'Menu-Hover', title: 'Pointer on a window', when: 'You point at the window you want to bring to the front.', crop: [950, 0, 490, 260], hover: true, world: opened(...few), act: async t => { await openMenu(t); await t.page.getByRole('menuitem', { name: /Retry failed checkouts/ }).hover() } },
        { id: 'Menu-Long', title: 'A long session name', when: 'The name is cut to fit the menu.', crop: [950, 0, 490, 160], world: w => { w.snapshot.agents.find(a => a.id === 'a-parser').title = 'Refactor the parser into a streaming tokenizer for very large files'; opened(agentWin(2, 'a-parser'))(w) }, act: openMenu },
        { id: 'Menu-Twelve', title: 'Twelve windows', when: 'As many windows are open as Dominus allows.', world: w => { w.snapshot.agents.push(stoppedAgents()[0]); opened(...twelve)(w) }, act: openMenu },
      ],
    },
    {
      id: 'session', title: 'A session in its own window', about: 'The window opens on the tab you were on. The arrow in its title bar takes the session back to the main window.',
      code: ['screens/popout.tsx', 'screens/session.tsx', 'main.tsx'],
      size: pop,
      boards: [
        { id: 'Session', title: 'Terminal', when: 'You opened a session from its Terminal tab.', size: pop, hash: `${A}/terminal`, world: inPop() },
        { id: 'Session-Shell', title: 'Shell', when: 'You opened it from the Shell tab.', size: pop, hash: `${A}/shell`, world: inPop('a-parser', 'shell') },
        { id: 'Session-Changes', title: 'Changes', when: 'You opened it from the Changes tab.', size: pop, hash: `${A}/changes`, world: inPop('a-parser', 'changes'), wait: 900 },
        { id: 'Session-Diagrams', title: 'Diagrams', when: 'You opened it from the Diagrams tab.', size: pop, hash: `${A}/diagrams`, world: inPop('a-parser', 'diagrams'), act: drawsPicture },
        { id: 'Bar-Needs', title: 'Title bar: needs you', when: 'The session waits for an answer.', size: pop, clip: 'header.titlebar', pad: 0, hash: 'pop/agent/a-checkout/terminal', world: inPop('a-checkout') },
        { id: 'Bar-Working', title: 'Title bar: working', when: 'The session is working.', size: pop, clip: 'header.titlebar', pad: 0, hash: `${A}/terminal`, world: inPop() },
        { id: 'Bar-Done', title: 'Title bar: done', when: 'The session has finished its turn.', size: pop, clip: 'header.titlebar', pad: 0, hash: 'pop/agent/a-docs/terminal', world: inPop('a-docs') },
        { id: 'Bar-Idle', title: 'Title bar: idle', when: 'Nobody has asked the session for anything in a while.', size: pop, clip: 'header.titlebar', pad: 0, hash: 'pop/agent/a-infra/terminal', world: inPop('a-infra') },
        { id: 'Bar-Stopped', title: 'Title bar: stopped', when: 'The background agent has stopped.', size: pop, clip: 'header.titlebar', pad: 0, hash: 'pop/agent/a-flaky/terminal', world: w => { w.snapshot.agents.push(stoppedAgents()[0]); inPop('a-flaky')(w) } },
        { id: 'Bar-Maximized', title: 'Title bar: maximized', when: 'The window fills the screen, so Maximize turns into Restore.', size: pop, clip: 'header.titlebar', pad: 0, hash: `${A}/terminal`, world: w => { inPop()(w); w.win.isMaximized = true } },
        { id: 'Bar-Back', title: 'Pointer on the way back', when: 'You point at the arrow that brings it back to the main window.', size: pop, clip: 'header.titlebar', pad: 0, hash: `${A}/terminal`, world: inPop(), hover: true, act: async t => { await t.button('Bring it back to the main window').hover() } },
        { id: 'Session-Connecting', title: 'Connecting', when: 'The window opened before dominusd answered.', size: pop, hash: `${A}/terminal`, replies: unanswered(PENDING), world: inPop() },
        { id: 'Session-Gone', title: 'The session ended', when: 'The session ended while its window was open.', size: pop, hash: `${A}/terminal`, world: inPop(), act: gone },
        { id: 'Session-Gone-Reload', title: 'The session is not there any more', when: 'The window loaded after the session had ended, so it has no name.', size: pop, hash: 'pop/agent/a-gone/terminal', world: inPop('a-gone') },
        { id: 'Session-Gone-Shell', title: 'Ended with its shell open', when: 'The session ended while you were on Shell, which keeps running.', size: pop, hash: `${A}/shell`, world: inPop('a-parser', 'shell'), act: gone },
      ],
    },
    {
      id: 'page', title: 'A page in its own window', about: 'The same page without the sidebar. A link to another page opens in the main window.',
      code: ['screens/popout.tsx', 'main.tsx', 'api.ts'],
      boards: PAGES.map(([id, page, label]) => ({ id: `Page-${id}`, title: label, when: `You opened ${label} in its own window.`, size: pop, hash: `pop/page/${page}`, world: inPage(page), wait: 500, ...(page === 'diagrams' ? { act: drawsPicture } : page === 'session' ? { act: picksParser } : {}) })),
    },
    {
      id: 'terminal', title: 'A terminal shown in another window', about: 'A terminal can be drawn in one window at a time. Every other place says where it is and offers to take it back.',
      code: ['screens/popout.tsx', 'windows.ts', '../main/holds.ts'],
      boards: [
        { id: 'Elsewhere', title: 'In its own window', when: 'You opened the session in its own window and look at it in the main one.', hash: session(), world: all(opened(agentWin(2, 'a-parser')), held(2)) },
        { id: 'Elsewhere-Own', title: 'Bring it back', when: 'Bring it back closes the other window.', hash: session(), crop: [596, 466, 440, 115], world: all(opened(agentWin(2, 'a-parser')), held(2)) },
        { id: 'Elsewhere-Page', title: 'In the Sessions window', when: 'The terminal is open in a window that shows the whole Sessions page.', hash: session(), crop: [596, 466, 440, 115], world: all(opened(pageWin(2, 'session')), held(2)) },
        { id: 'Elsewhere-Logs', title: 'In the Logs window', when: 'The logs chat in the Logs window shows the same terminal.', hash: session(), crop: [596, 466, 440, 115], world: all(opened(pageWin(2, 'logs')), held(2)) },
        { id: 'Elsewhere-Hub', title: 'In the Hub window', when: 'The side panel of the Hub window shows the same terminal.', hash: session(), crop: [596, 466, 440, 115], world: all(opened(pageWin(2, 'hub')), held(2)) },
        { id: 'Elsewhere-Shell', title: 'A shell in another window', when: 'The shell of the session is open in its own window.', hash: session('shell'), world: all(opened(agentWin(2, 'a-parser', 'shell')), held(2, 'shell:a-parser')) },
        { id: 'Elsewhere-Main', title: 'In the main window', when: 'You look at the session in the Sessions window while the main window shows its terminal.', size: pop, hash: 'pop/page/session', world: all(inPage('session'), held(1, 'a-checkout')), act: async t => { await t.page.locator('[data-agent=a-checkout]').click(); await t.page.mouse.move(0, 0) } },
        { id: 'Elsewhere-Pop', title: 'Taken from its own window', when: 'You pressed Show it here in the Sessions window, so the session’s own window lost it.', size: pop, hash: `${A}/terminal`, world: w => { w.win.me = 2; w.win.list = [main, agentWin(2, 'a-parser'), pageWin(3, 'session')]; held(3)(w) } },
        { id: 'Elsewhere-Focus', title: 'Show it here, picked with the keyboard', when: 'You move to the button with Tab.', hash: session(), crop: [596, 466, 440, 115], world: all(opened(pageWin(2, 'session')), held(2)), act: async t => { await t.button('Show window').focus(); await t.page.keyboard.press('Tab') } },
      ],
    },
    {
      id: 'messages', title: 'Messages in a window', about: 'Banners sit at the bottom of a pop-out. Questions and toasts show in the window that raised them.',
      code: ['main.tsx'],
      boards: [
        { id: 'Lost', title: 'Lost dominusd', when: 'dominusd stopped while the window was open.', size: pop, hash: `${A}/terminal`, world: inPop(), act: async t => { await t.connection(false) } },
        { id: 'Unreachable', title: 'Can’t reach dominusd', when: 'The window opened and dominusd could not be reached.', size: pop, hash: 'pop/page/board', world: inPage('board'), replies: unanswered({ status: 0, type: '', body: { title: 'socket hang up' } }), act: async t => { await t.connection(false) } },
        { id: 'Stale', title: 'dominusd is behind', when: 'dominusd has not looked at your agents for over ten seconds.', size: pop, hash: 'pop/page/board', world: w => { inPage('board')(w); w.snapshot.stale = 'dominusd last looked 34s ago' } },
        { id: 'Read-Failed', title: 'A read failed', when: 'The todos could not be read.', size: pop, hash: 'pop/page/todo', world: inPage('todo'), replies: { 'GET /v1/todos': fail(500, 'Something went wrong') } },
        { id: 'Question', title: 'A question', when: 'You stop an agent from the Sessions window.', size: pop, hash: 'pop/page/session', world: inPage('session'), act: async t => { await t.page.locator('aside [data-agent=a-docs]').hover(); await t.page.getByRole('button', { name: /^Stop API docs/ }).click(); await t.page.locator('[role=alertdialog]').waitFor() } },
        { id: 'Toast', title: 'A toast', when: 'You marked a todo as done and dominusd refused it.', size: pop, hash: 'pop/page/todo', world: inPage('todo'), replies: { 'PATCH /v1/todos/*': fail(404, 'That todo is gone.') }, act: async t => { await t.button('Done', { exact: true }).first().click(); await t.page.locator(toast).waitFor() } },
        { id: 'Question-Narrow', title: 'A question in the smallest window', when: 'The question shrinks to fit.', size: least, hash: 'pop/page/session', world: inPage('session'), act: async t => { await t.page.locator('aside [data-agent=a-checkout]').hover(); await t.page.getByRole('button', { name: /^Stop Retry failed/ }).click(); await t.page.locator('[role=alertdialog]').waitFor() } },
        { id: 'Lost-Narrow', title: 'A banner in the smallest window', when: 'The banner wraps and covers the foot of the terminal.', size: least, after: 1500, hash: `${A}/terminal`, world: inPop(), act: async t => { await t.connection(false) } },
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows', about: 'A pop-out can be as small as 420 by 300, so each page folds to fit beside your editor.',
      code: ['app.css', '../main/main.ts'],
      boards: [
        { id: 'Narrow', title: 'A session, narrow', when: 'You made the window of a session narrow.', size: tall, hash: `${A}/terminal`, world: inPop() },
        { id: 'Narrow-Least', title: 'The smallest window', when: 'You shrink a session as far as it goes.', size: least, wait: 1800, hash: `${A}/terminal`, world: inPop() },
        { id: 'Narrow-Name', title: 'A long name', when: 'The name is cut to fit the title bar.', size: least, clip: 'header.titlebar', pad: 0, hash: `${A}/terminal`, world: w => { inPop()(w); w.snapshot.agents.find(a => a.id === 'a-parser').title = 'Refactor the parser into a streaming tokenizer for very large files' } },
        { id: 'Narrow-Changes', title: 'Changes, narrow', when: 'You made the window narrow on Changes.', size: tall, hash: `${A}/changes`, world: inPop('a-parser', 'changes'), wait: 900 },
        { id: 'Narrow-Elsewhere', title: 'Terminal in another window, narrow', when: 'The terminal is open in the Sessions window.', size: least, hash: `${A}/terminal`, world: w => { w.win.me = 2; w.win.list = [main, agentWin(2, 'a-parser'), pageWin(3, 'session')]; held(3)(w) } },
        ...PAGES.map(([id, page, label]) => ({ id: `Narrow-${id}`, title: `${label}, narrow`, when: `You made the ${label} window narrow.`, size: tall, hash: `pop/page/${page}`, world: inPage(page), wait: 500, ...(page === 'diagrams' ? { act: drawsPicture } : page === 'session' ? { act: picksParser } : {}) })),
        { id: 'Narrow-Board-Tall', title: 'Board, narrow and tall', when: 'The window is at least 700 pixels high, so the lanes stand two by two.', size: [420, 900], hash: 'pop/page/board', world: inPage('board') },
      ],
    },
  ],
}
