import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT, pullUrl, REPO_NAME } from '../../tests/fixtures/names.ts'

const nav = screen => async t => {
  await t.nav(screen)
  await t.page.locator(`nav[aria-label=Dominus] [data-screen=${screen}][aria-current=page]`).waitFor()
}

const proposal = id => async t => {
  await t.nav('approvals')
  await t.page.locator(`[data-proposal="${id}"]`).click()
  await t.page.locator(`[data-proposal="${id}"][aria-current]`).or(t.page.getByTestId('diff')).first().waitFor()
}

const githubProof = async t => {
  const { XDG_STATE_HOME } = t.w.box.env
  const id = '1010-general-gizmo'
  const kept = join(XDG_STATE_HOME, 'agent-hub', 'images', 'proposals', '2-proof', '0')
  mkdirSync(kept, { recursive: true })
  const image = join(kept, '01-saved.png')
  writeFileSync(image, await t.page.screenshot())
  const pr = { key: 'github.com/jd/gizmo#77', url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: REPO_NAME, ref: '#77' }
  const body = 'PASS 2/2, tested on `abc1234def56`.\n\n- Saving shows the toast: passed\n- A failed save shows the error: passed'
  writeFileSync(join(XDG_STATE_HOME, 'dominus', 'approvals', `${id}.json`), JSON.stringify({ id, kind: 'general', status: 'pending', at: Date.now() - 60_000, title: 'Comment on the PR', claude_session: 's-mon', session: 's-mon', key: 'general:0123456789ab', pr, body, images: [image], image_sources: [image], where: 'gizmo #77' }))
  await proposal(id)(t)
  await t.page.getByTestId('shots').locator('img').waitFor()
}

const videoProof = async t => {
  const { XDG_STATE_HOME } = t.w.box.env
  const id = '1014-general-gizmo'
  const batch = join(XDG_STATE_HOME, 'agent-hub', 'images', 'proposals', '5-video')
  for (const n of ['0', '1']) mkdirSync(join(batch, n), { recursive: true })
  const image = join(batch, '0', 'saved.png')
  const video = join(batch, '1', 'flow.webm')
  copyFileSync(new URL('../../tests/fixtures/video/flow.webm', import.meta.url), video)
  writeFileSync(image, await t.page.screenshot())
  const pr = { key: 'github.com/jd/gizmo#77', url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: REPO_NAME, ref: '#77' }
  const body = 'PASS 1/1, tested on `abc1234def56`.\n\n![Opening Approvals](flow.webm)'
  writeFileSync(join(XDG_STATE_HOME, 'dominus', 'approvals', `${id}.json`), JSON.stringify({ id, kind: 'general', status: 'pending', at: Date.now() - 60_000, title: 'Comment on the PR', claude_session: 's-mon', session: 's-mon', key: 'general:0123456789ac', pr, body, images: [image, video], image_sources: [image, video], where: 'gizmo #77' }))
  await proposal(id)(t)
  await t.page.getByTestId('shots').locator('video').waitFor()
}

const unreadVideo = async t => {
  const { XDG_STATE_HOME } = t.w.box.env
  const id = '1015-general-gizmo'
  const kept = join(XDG_STATE_HOME, 'agent-hub', 'images', 'proposals', '6-unread', '0')
  mkdirSync(kept, { recursive: true })
  const video = join(kept, 'unread.mp4')
  writeFileSync(video, Buffer.from('\0\0\0\x20ftypisom\0\0\x02\0', 'latin1'))
  const pr = { key: 'github.com/jd/gizmo#77', url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: REPO_NAME, ref: '#77' }
  writeFileSync(join(XDG_STATE_HOME, 'dominus', 'approvals', `${id}.json`), JSON.stringify({ id, kind: 'general', status: 'pending', at: Date.now() - 60_000, title: 'Comment on the PR', claude_session: 's-mon', session: 's-mon', key: 'general:0123456789ad', pr, body: 'See the video.', images: [video], image_sources: [video], where: 'gizmo #77' }))
  await proposal(id)(t)
  await t.page.getByTestId('shots').getByTitle('This video can’t play here').waitFor()
}

const playedVideo = async t => {
  await videoProof(t)
  await t.page.getByRole('button', { name: 'Open video 2: flow.webm' }).click()
  await t.page.getByTestId('shot-video').evaluate(async v => {
    const moved = new Promise(done => v.addEventListener('timeupdate', done, { once: true }))
    await v.play()
    await moved
    v.pause()
  })
}

const openedWithShots = async t => {
  const { XDG_STATE_HOME } = t.w.box.env
  const id = '1012-open-gizmo'
  const kept = join(XDG_STATE_HOME, 'agent-hub', 'images', 'proposals', '4-open', '0')
  mkdirSync(kept, { recursive: true })
  const image = join(kept, 'after.png')
  writeFileSync(image, await t.page.screenshot())
  const approvals = join(XDG_STATE_HOME, 'dominus', 'approvals')
  const push = JSON.parse(readFileSync(join(approvals, '1001-push-gizmo.json'), 'utf8'))
  const body = 'The board fits a narrow window.\n\n![After](after.png)\n\n## Why\n\nCards were cut off.'
  writeFileSync(join(approvals, `${id}.json`), JSON.stringify({ ...push, id, kind: 'open', key: 'open', title: 'jd/sync-retry · Open PR: Fit the board', subject: 'jd/sync-retry', action: 'Open PR', detail: 'Fit the board', pr_title: 'Fit the board', base: 'main', from: push.lease, at: Date.now() - 60_000, body, images: [image], image_sources: [image] }))
  await proposal(id)(t)
  await t.page.getByTestId('shots').locator('img').waitFor()
}

const describedPush = async t => {
  const approvals = join(t.w.box.env.XDG_STATE_HOME, 'dominus', 'approvals')
  const id = '1013-push-gizmo'
  const push = JSON.parse(readFileSync(join(approvals, '1001-push-gizmo.json'), 'utf8'))
  const body = 'A failed payout is retried up to three times, and the user can cancel it.\n\n## Why\n\nOne network error lost the payout.\n\n## What changed\n\n- Each payout is tried three times\n- A waiting retry has a Cancel button'
  writeFileSync(join(approvals, `${id}.json`), JSON.stringify({ ...push, id, at: Date.now() - 60_000, body, body_was: 'A failed payout is retried once.\n\n## Why\n\nOne network error lost the payout.\n\n## What changed\n\n- Each payout is tried twice' }))
  await proposal(id)(t)
  await t.page.getByRole('region', { name: 'Description' }).waitFor()
}

const attachments = async t => {
  const { XDG_STATE_HOME } = t.w.box.env
  const id = '1011-comment-gizmo'
  const batch = join(XDG_STATE_HOME, 'agent-hub', 'images', 'proposals', '3-inline')
  for (const n of ['0', '1']) mkdirSync(join(batch, n), { recursive: true })
  const image = join(batch, '0', 'menu.png')
  const log = join(batch, '1', 'run.log')
  writeFileSync(image, await t.page.screenshot())
  writeFileSync(log, 'FAIL menu.test.ts\n  expected 1 menu, got 2\n')
  const pr = { key: 'gitlab.com/jd/gizmo!78', url: 'https://gitlab.com/jd/gizmo/-/merge_requests/78', host: 'gitlab.com', project: PROJECT, number: 78, forge: 'gitlab', repo: REPO_NAME, ref: '!78' }
  const comment = { path: 'src/menu.ts', line: 12, side: 'RIGHT', sha: 'abc1234', around: [{ old: 11, new: 11, kind: '', text: 'function open() {' }, { old: null, new: 12, kind: 'add', text: '  menus.push(menu)', at: true }, { old: 12, new: 13, kind: '', text: '}' }] }
  const body = 'Opening it twice leaves two menus on screen:\n\n![Two menus](menu.png)'
  writeFileSync(join(XDG_STATE_HOME, 'dominus', 'approvals', `${id}.json`), JSON.stringify({ id, kind: 'comment', status: 'pending', at: Date.now() - 60_000, title: 'Comment: src/menu.ts:12', claude_session: 's-mon', session: 's-mon', key: 'comment:RIGHT:src/menu.ts:12:0123456789ab', pr, comment, body, images: [image], image_sources: [image], files: [log], file_sources: [log], where: 'gizmo !78' }))
  await proposal(id)(t)
  await t.page.getByTestId('shots').locator('img').waitFor()
}

const session = tab => async t => {
  await t.nav('board')
  await t.page.getByRole('radio', { name: 'Lanes' }).click()
  await t.page.locator('section[aria-label="Needs you"] [data-agent=s-perm]').click()
  await t.page.getByRole('tab', { name: tab }).click()
}

const chat = async t => {
  await t.d.call('PATCH', '/v1/settings', { 'general.agentView': 'chat' })
  await session('Chat')(t)
  await t.page.getByTestId('chat').getByRole('region', { name: 'Permission' }).or(t.page.getByTestId('chat').getByText('only its terminal can show')).waitFor()
}

const monitorTab = name => async t => {
  await t.nav('monitors')
  await t.view(name).click()
  await t.page.getByRole('button', { name: 'Refresh' }).click()
}

export const FEATURES = [
  {
    id: 'hub',
    does: 'The home screen: a grid of widgets the user adds, moves and resizes, each a small live copy of another screen. A row opens its item in the side panel.',
    code: ['desktop/src/renderer/screens/hub/', 'backend/services/workspace/hub/'],
    routes: ['/v1/hub', '/v1/snapshot'],
    tests: ['desktop/tests/tasks.test.mjs', 'desktop/tests/hubpanel.test.mjs', 'desktop/tests/hublogs.test.mjs', 'tests/e2e/hub.test.mjs'],
    tasks: [
      { does: 'Arrange the widgets', file: 'desktop/tests/tasks.test.mjs', test: 'arrange the Hub: drag a widget, make it taller, remove one, undo, and find it so again' },
      { does: 'Settle an approval or a note without leaving it', file: 'desktop/tests/hubpanel.test.mjs', test: 'Hub: the panel closes once its approval is sent or its note is settled, and one that failed opens again' },
    ],
    views: { hub: nav('hub') },
  },
  {
    id: 'board',
    does: 'Every agent in a lane by what it needs: Needs you, Working, Done, Idle. Monitors sit under them. Hovering a card shows the task, the last message and the context used.',
    code: ['desktop/src/renderer/screens/board.tsx', 'backend/agents/board.ts'],
    routes: ['/v1/snapshot', '/v1/events', '/v1/agents'],
    tests: ['desktop/tests/app.test.mjs', 'desktop/tests/boardtip.test.mjs', 'desktop/tests/titletip.test.mjs'],
    tasks: [
      { does: 'See which agent needs you and open it', file: 'desktop/tests/app.test.mjs', test: 'a card opens its session: the sidebar as it was, live terminal, inspector' },
      { does: 'Narrow the agents to the one you look for', file: 'desktop/tests/app.test.mjs', test: 'the filter narrows the board, and the list view orders by need' },
    ],
    views: {
      board: async t => {
        await t.nav('board')
        await t.page.getByRole('radio', { name: 'Lanes' }).click()
      },
      'board-list': async t => {
        await t.nav('board')
        await t.page.getByRole('radio', { name: 'List' }).click()
      },
    },
  },
  {
    id: 'session',
    does: 'One agent: its live terminal, a shell in its folder, its changes against a base with review flags, and its details.',
    code: ['desktop/src/renderer/screens/session.tsx', 'desktop/src/renderer/screens/changes.tsx', 'backend/services/agents/routes.ts'],
    routes: ['/v1/agents/{agentId}/terminal', '/v1/agents/{agentId}/changes', '/v1/agents/{agentId}/changes/diff', '/v1/history'],
    tests: ['desktop/tests/tasks.test.mjs', 'desktop/tests/app.test.mjs', 'desktop/tests/sessiondetails.test.mjs', 'desktop/tests/changes-color.test.mjs', 'desktop/tests/changes-reads.test.mjs', 'desktop/tests/popout.test.mjs', 'tests/e2e/sessions.test.mjs'],
    tasks: [
      { does: 'Answer an agent', file: 'desktop/tests/tasks.test.mjs', test: 'answer an agent: open the one that needs you from the Board, type, and it gets the words' },
      { does: 'Read an agent’s changes and send it a note on a line', file: 'desktop/tests/app.test.mjs', test: 'Changes: the files against main, side by side or inline, another base, keys, a note typed into the agent' },
      { does: 'Stop an agent', file: 'desktop/tests/app.test.mjs', test: 'Stop on a session row stops it, and Don’t ask again stops the next without asking' },
      { does: 'Restart a stopped agent', file: 'desktop/tests/app.test.mjs', test: 'opening a finished agent marks it read, and a stopped one restarts' },
      { does: 'Reopen a past agent', file: 'desktop/tests/tasks.test.mjs', test: 'reopen a past agent: find it in Past, read what it did, and carry on with it' },
    ],
    views: { session: session('Chat'), 'session-changes': session(/^Changes/) },
  },
  {
    id: 'chat',
    does: 'An agent’s session as a chat, in place of its terminal when Settings › General › Show agents as is Chat: messages, tool calls, the agent’s tasks and subagents, / for skills, permission prompts and questions. Also in Monitors, Logs, the Hub’s panel and pop-outs.',
    code: ['desktop/src/renderer/screens/chat/', 'backend/services/chat/', 'backend/agents/screen.ts'],
    routes: ['/v1/agents/{agentId}/chat', '/v1/agents/{agentId}/chat/ask', '/v1/agents/{agentId}/chat/limit', '/v1/agents/{agentId}/commands'],
    tests: ['desktop/tests/chat.test.mjs', 'tests/e2e/chat.test.mjs'],
    tasks: [
      { does: 'Find a skill', file: 'desktop/tests/chat.test.mjs', test: 'chat: / filters the skills as you type, Tab picks one, and its hint shows until you write' },
      { does: 'See the tasks and the subagents at work', file: 'desktop/tests/chat.test.mjs', test: 'chat: the strip over the box keeps the tasks and agents in sight, five tasks at most until you ask for all' },
      { does: 'Read what a subagent does', file: 'desktop/tests/chat.test.mjs', test: 'chat: a subagent opens in place of the chat, read only, and Back to chat returns' },
      { does: 'Allow a command', file: 'desktop/tests/chat.test.mjs', test: 'chat: a permission prompt is answered from its card' },
      { does: 'Answer a question', file: 'desktop/tests/chat.test.mjs', test: 'chat: questions one after the other, then the answers in the talk' },
    ],
    views: { chat },
  },
  {
    id: 'logs',
    does: 'Streams a service from Docker or kubectl, filters it, asks the read-only logs agent about lines, and runs log watchers that report problems.',
    code: ['desktop/src/renderer/screens/logs/', 'backend/services/logs/'],
    routes: ['/v1/logs/stream', '/v1/logs/search', '/v1/logs/status', '/v1/watchers', '/v1/reports'],
    tests: ['desktop/tests/logs.test.mjs', 'desktop/tests/logs-state.test.mjs', 'tests/e2e/logs.test.mjs', 'tests/e2e/logs-follow.test.mjs'],
    tasks: [
      { does: 'Follow a service’s logs', file: 'desktop/tests/logs.test.mjs', test: 'from nothing to a live log: a context, a namespace, a service, and new lines as they come' },
      { does: 'Ask about lines', file: 'desktop/tests/logs.test.mjs', test: 'Ask puts the picked lines at the prompt and does not send them' },
      { does: 'Have an agent watch for a problem', file: 'desktop/tests/logs.test.mjs', test: 'Watch from picked lines starts a watcher with them, and opens it' },
    ],
    views: { logs: nav('logs') },
  },
  {
    id: 'monitors',
    does: 'The agents that watch PRs and pipelines: their events, chat, approvals and pipelines. Also every PR and pipeline the user follows, on GitHub and GitLab alike.',
    code: ['desktop/src/renderer/screens/monitors.tsx', 'desktop/src/renderer/screens/pipelines-tab.tsx', 'backend/services/monitors/', 'backend/clients/forge/'],
    routes: ['/v1/monitors', '/v1/prs', '/v1/pipelines', '/v1/pipelines/{pipelineKey}/jobs'],
    tests: ['desktop/tests/app.test.mjs', 'desktop/tests/tasks.test.mjs', 'desktop/tests/family.test.mjs', 'desktop/tests/monitorgroup.test.mjs', 'desktop/tests/pipelines.test.mjs', 'tests/e2e/pipeline-jobs.test.mjs'],
    tasks: [
      { does: 'Watch a PR, then stop watching', file: 'desktop/tests/tasks.test.mjs', test: 'watch a PR: pick it, see its monitor run and what happens on it, then stop the monitor' },
      { does: 'Run a pipeline’s waiting job', file: 'desktop/tests/app.test.mjs', test: 'monitors: a pipeline’s waiting job runs from its row, and a branch can be watched' },
    ],
    views: {
      monitors: async t => {
        await t.nav('monitors')
        await t.page.locator('[data-monitor="s-mon:t1"]').first().click()
      },
      'monitors-prs': async t => {
        await monitorTab('PRs')(t)
        await t.page.locator('tr[data-pr]').first().waitFor()
      },
      'monitors-pipelines': async t => {
        await monitorTab('Pipelines')(t)
        await t.page.locator('[data-pipeline]').first().waitFor()
      },
    },
  },
  {
    id: 'approvals',
    does: 'Everything agents want to send under the user’s name, whole, before it goes: pushes and new PRs with their diff and screenshots, replies, comments, jobs. Nothing is sent until the user approves or a rule allows it.',
    code: ['desktop/src/renderer/screens/approvals.tsx', 'backend/services/approvals/', 'backend/services/approvals/routes.ts'],
    routes: ['/v1/proposals', '/v1/proposals/{proposalId}/diff', '/v1/proposals/{proposalId}/approve', '/v1/proposals/{proposalId}/reject', '/v1/approval-history'],
    tests: ['desktop/tests/app.test.mjs', 'desktop/tests/approval-description.test.mjs', 'desktop/tests/approval-video.test.mjs', 'tests/e2e/api.test.mjs', 'tests/e2e/attachments.test.mjs', 'tests/e2e/approval-history.test.mjs'],
    tasks: [
      { does: 'Approve a push, edit and send a reply, reject a comment', file: 'desktop/tests/app.test.mjs', test: 'approvals: a push is read whole before it runs, a reply is edited, one is rejected, a failed one dismissed' },
    ],
    views: { approvals: proposal('1001-push-gizmo'), 'approvals-reply': proposal('1002-reply-ci'), 'approvals-comment': proposal('1007-comment-ci'), 'approvals-proof': githubProof, 'approvals-video': videoProof, 'approvals-video-open': playedVideo, 'approvals-video-broken': unreadVideo, 'approvals-attachments': attachments, 'approvals-open': openedWithShots, 'approvals-push-description': describedPush },
  },
  {
    id: 'tickets',
    does: 'The Jira board: move tickets, open one to read it, start a worker, reviewer or tester on it, and write drafts that the user files.',
    code: ['desktop/src/renderer/screens/tickets.tsx', 'desktop/src/renderer/screens/ticket-sheet.tsx', 'backend/services/tickets/', 'backend/clients/jira/'],
    routes: ['/v1/tickets', '/v1/tickets/{ticketKey}/details', '/v1/tickets/{ticketKey}/agents', '/v1/tickets/drafts', '/v1/environments'],
    tests: ['desktop/tests/tasks.test.mjs', 'desktop/tests/app.test.mjs', 'desktop/tests/tickets.test.mjs', 'tests/e2e/tickets-context.test.mjs', 'tests/e2e/drafts.test.mjs', 'tests/e2e/environments.test.mjs'],
    tasks: [
      { does: 'Start an agent on a ticket', file: 'desktop/tests/app.test.mjs', test: 'tickets: the sprint board from Jira, a ticket’s drawer, starting its worker' },
      { does: 'Move a ticket', file: 'desktop/tests/tasks.test.mjs', test: 'move a ticket: drag its card to another column, Jira moves it, and it stays there' },
      { does: 'Write a ticket and submit it', file: 'desktop/tests/tasks.test.mjs', test: 'write a ticket: ask for a draft, read it, fill what Jira needs and submit it' },
    ],
    views: {
      tickets: async t => {
        await t.nav('tickets')
        await t.page.locator('[data-ticket=ENG-1]').waitFor()
      },
      'tickets-open': async t => {
        await t.nav('tickets')
        await t.page.locator('[data-ticket=ENG-1]').click()
        await t.page.locator('aside[aria-label=ENG-1]').getByRole('article', { name: 'Description' }).waitFor()
      },
    },
  },
  {
    id: 'todo',
    does: 'The user’s own list across repos. A todo can be handed to a new agent.',
    code: ['desktop/src/renderer/screens/todo.tsx', 'backend/services/workspace/todos/'],
    routes: ['/v1/todos', '/v1/todos/handoff'],
    tests: ['desktop/tests/app.test.mjs', 'desktop/tests/layout.test.mjs'],
    tasks: [
      { does: 'Add, finish and hand off a todo', file: 'desktop/tests/app.test.mjs', test: 'todo: add by hand, finish, undo, and hand one off' },
    ],
    views: { todo: nav('todo') },
  },
  {
    id: 'diagrams',
    does: 'The pictures agents draw with the diagram-pane plugin, by session, with zoom and the source.',
    code: ['desktop/src/renderer/screens/diagrams.tsx', 'backend/services/workspace/diagrams/diagrams.ts'],
    routes: ['/v1/diagrams', '/v1/agents/{agentId}/diagrams/{diagramId}/image'],
    tests: ['desktop/tests/app.test.mjs', 'tests/e2e/diagrams.test.mjs', 'desktop/tests/layout.test.mjs'],
    tasks: [
      { does: 'Look at an agent’s diagram', file: 'desktop/tests/app.test.mjs', test: 'diagrams: the one the finished agent drew, drawn again from its Mermaid source' },
    ],
    views: {
      diagrams: async t => {
        await t.nav('diagrams')
        await t.page.getByTestId('diagram-image').waitFor()
      },
    },
  },
  {
    id: 'automations',
    does: 'The one home for every “when this happens, do that” rule, and for whether each kind of approval asks, is left to the agent or runs by itself.',
    code: ['desktop/src/renderer/screens/automations.tsx', 'backend/settings/automations.ts'],
    routes: ['/v1/automations', '/v1/automations/{app}/{event}'],
    tests: ['desktop/tests/tickets.test.mjs', 'tests/e2e/api.test.mjs'],
    tasks: [
      { does: 'Turn a rule on, change it and turn it off', file: 'desktop/tests/tickets.test.mjs', test: 'Automations: turn a Jira column on, change its setting, turn it off, and Tickets has no Automation tab' },
    ],
    views: {
      automations: nav('automations'),
      'automations-review': async t => {
        await t.nav('automations')
        await t.page.locator('[role=tab][data-tab=github]').click()
        await t.page.locator('[data-open=opened-review]').click()
        await t.page.locator('[data-topic=opened-review]').waitFor()
      },
    },
  },
  {
    id: 'settings',
    does: 'Every setting in sections, each saved as it changes, with logins, prompts, environments and dictation.',
    code: ['desktop/src/renderer/screens/settings.tsx', 'backend/settings/catalog.ts'],
    routes: ['/v1/settings', '/v1/prompts', '/v1/logins'],
    tests: ['desktop/tests/tasks.test.mjs', 'desktop/tests/layout.test.mjs', 'tests/e2e/api.test.mjs', 'tests/e2e/monitors-settings.test.mjs'],
    tasks: [
      { does: 'Change a setting', file: 'desktop/tests/tasks.test.mjs', test: 'change a setting: pick another model, and New agent starts with it, also after a restart' },
    ],
    views: {
      settings: async t => {
        await t.nav('settings')
        await t.page.locator('[data-setting]').first().waitFor()
      },
    },
  },
  {
    id: 'new-agent',
    does: 'The dialog that starts an agent: folder, task with pasted images or dictation, model, effort, work skill and worktree.',
    code: ['desktop/src/renderer/screens/newagent.tsx', 'backend/agents/start.ts'],
    routes: ['/v1/agents', '/v1/folders', '/v1/images', '/v1/dictation/sessions'],
    tests: ['desktop/tests/newagent.test.mjs', 'desktop/tests/dictation.test.mjs', 'desktop/tests/app.test.mjs'],
    tasks: [
      { does: 'Start an agent', file: 'desktop/tests/app.test.mjs', test: 'New agent starts a background agent with what the form says' },
      { does: 'Dictate the task', file: 'desktop/tests/dictation.test.mjs', test: 'the shortcut dictates at the cursor, words appear while recording, and nothing is sent' },
    ],
    views: {
      'new-agent': async t => {
        await t.page.locator('nav[aria-label=Dominus]').getByRole('button', { name: 'New agent' }).click()
        await t.page.getByRole('dialog', { name: 'New agent' }).waitFor()
      },
    },
  },
  {
    id: 'sidebar',
    does: 'The pages, with a count on each, over the agents. Edit removes pages and adds them back, and it folds to a strip of icons.',
    code: ['desktop/src/renderer/screens/nav.tsx', 'desktop/src/renderer/screens/queue.tsx', 'desktop/src/renderer/sidebar.ts', 'desktop/src/renderer/navpages.ts'],
    routes: ['/v1/snapshot'],
    tests: ['desktop/tests/sidebar.test.mjs'],
    tasks: [
      { does: 'Remove a page you don’t use, and add it back', file: 'desktop/tests/sidebar.test.mjs', test: 'a page can be removed from the sidebar and added back, and stays removed after a reload' },
    ],
    views: {
      'sidebar-edit': async t => {
        await t.nav('board')
        await t.page.getByRole('button', { name: 'Edit pages' }).click()
        await t.page.getByRole('button', { name: 'Remove Diagrams' }).click()
      },
    },
  },
  {
    id: 'palette',
    does: 'Ctrl+K: search running and past agents, what was said in their chats, monitors, PRs, tickets, todos, pages and settings, or run an action, from the keyboard.',
    code: ['desktop/src/renderer/screens/palette.tsx'],
    routes: ['/v1/prs', '/v1/tickets', '/v1/todos', '/v1/history', '/v1/search'],
    tests: ['desktop/tests/tickets.test.mjs', 'desktop/tests/app.test.mjs'],
    tasks: [
      { does: 'Find an agent and open it', file: 'desktop/tests/app.test.mjs', test: 'the palette finds agents and runs actions' },
    ],
    views: {
      palette: async t => {
        await t.nav('board')
        await t.page.keyboard.press('Control+k')
        await t.page.getByRole('dialog', { name: 'Search or run' }).waitFor()
      },
    },
  },
]

export const VIEWS = new Map(FEATURES.flatMap(f => Object.entries(f.views)))
