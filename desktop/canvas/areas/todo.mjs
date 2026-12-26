import { ok, fail, PENDING, NOW, hour, day, go } from '../world.mjs'
import { toastOnly } from './toast-data.mjs'
import { openPicker } from './picker-data.mjs'
import { filing, filingFailed, handed, listed, pastePictures, todo, todos } from './todo-data.mjs'
const ASK = '[aria-label="Describe a todo"]'
const DIALOG = '.dialog[role=dialog]'
const row = (t, id) => t.page.locator(`.item[data-todo="${id}"]`)
const on = (t, id, name) => row(t, id).getByRole('button', { name, exact: true }).click()
const addForm = async t => { await t.button('Add by hand').click(); await t.settle(250) }
const editForm = id => async t => { await on(t, id, 'Edit'); await t.settle(250) }
const pick = async (t, ...ids) => { for (const id of ids) await row(t, id).getByRole('checkbox').check() }
const send = async t => { await t.page.getByRole('region', { name: 'Hand off' }).getByRole('button', { name: 'Hand off' }).click(); await t.settle(300) }
const UPLOADED = { status: 201, type: 'application/json', body: { path: '/home/dev/.local/state/dominus/todo-images/3f1c9a52.png' } }
const result = (isOk, message, ids = []) => ({ w, body }) => {
  w.list = w.list.map(x => (ids.includes(x.id) && body.todoIds.includes(x.id) ? { ...x, handoff: handed(`${x.title.toLowerCase().split(' ').slice(0, 4).join('-')}-${x.id}`, { at: NOW }) } : x))
  return ok({ isOk, message })
}
const longOnes = () => [
  todo({ id: 'l1', title: 'Find out why the CSV export of the orders table takes more than forty seconds on accounts with a lot of archived orders, and whether paging would fix it', category: 'bug', type: 'research', repo: 'web', note: 'Amy measured 43 seconds on the biggest account and 2 seconds on a new one. The export loads every row before it writes the first line, so memory goes up too. Look at the report job first, since it reads the same table and may already have the answer.', images: [{ n: 1, path: '/home/dev/a.png' }, { n: 2, path: '/home/dev/b.png' }, { n: 3, path: '/home/dev/c.png' }], branch: 'ENG-455-slow-export-of-archived-orders-on-big-accounts' }),
  ...todos().slice(1),
  ...['Move the webhook signing key to the new store', 'Add a test for an empty invoice', 'Drop the old checkout feature flag', 'Update the diagram in the setup guide', 'Alert when the queue is older than 5 minutes', 'Split the settings page by team'].map((title, i) => todo({ id: `x${i}`, title, category: ['feature', 'follow-up', 'follow-up', 'docs', 'feature', 'other'][i], repo: ['infra', 'billing', 'api', 'docs', 'infra', 'web'][i], createdAt: day(i + 1) })),
]

export default {
  id: 'todo', name: 'Todo', prefix: 'Todo', hash: go({ screen: 'todo' }),
  world: w => { listed(w, todos()); w.replies['UPLOAD /v1/images'] = UPLOADED },
  sections: [
    {
      id: 'list', title: 'The list', about: 'Everything you want to come back to, from every repo. Open it with Todo in the sidebar.',
      code: ['screens/todo.tsx', 'backend/services/todos/store.ts', 'backend/daemon/todos.ts'],
      boards: [
        { id: 'List', title: 'Open todos by category', when: 'You open Todo. Items are grouped by category, with the type, the repo and the number of images on each.' },
        { id: 'List-Repo', title: 'Grouped by repo', when: 'You switch the grouping to By repo.', act: async t => { await t.page.getByRole('radio', { name: 'By repo' }).click() } },
        { id: 'List-Linked', title: 'One todo picked from a link', when: 'You came here from a search result for this todo, so its border is a little lighter than the rest.', hash: go({ screen: 'todo', id: 'm2a' }), crop: 'section[aria-label=feature]', pad: 12 },
        { id: 'List-Done', title: 'Finished today, opened', when: 'You open the line that counts what was finished today. Undo puts an item back on the list.', act: async t => { await t.page.getByRole('button', { name: /done today/i }).click(); await t.page.locator('.stack').evaluate(e => { e.scrollTop = e.scrollHeight }) } },
        { id: 'List-Empty', title: 'Nothing on the list', when: 'There are no open todos and none were finished today.', world: w => listed(w, []) },
        { id: 'List-AllDone', title: 'Everything done today', when: 'The last open todo was finished today, so only the count of finished ones is left.', world: w => listed(w, todos().filter(x => x.doneAt)) },
        { id: 'List-Loading', title: 'Reading the list', when: 'The window just opened and the list has not arrived yet.', replies: { 'GET /v1/todos': PENDING } },
        { id: 'List-Failed', title: 'The list could not be read', when: 'The daemon could not read the todo file. The screen keeps its loading text and the banner says what failed.', replies: { 'GET /v1/todos': fail(500, 'Something went wrong') } },
        { id: 'List-DoneRefused', title: 'Done refused: toast', when: 'You press Done on a todo that another window already removed.', replies: { 'PATCH /v1/todos/*': fail(404, 'That todo is gone.') }, act: async t => { await on(t, 'p9x', 'Done') } },
      ],
    },
    {
      id: 'file', title: 'Let Claude file it', about: 'Describe an item in your own words and paste screenshots. Claude picks the repo, the category and the title.',
      code: ['screens/todo.tsx', 'ui.tsx', 'backend/services/todos/work.ts', 'backend/bin/lib/todo-cli.ts'],
      boards: [
        { id: 'File-Typed', title: 'Typed, with two pictures pasted', when: 'You described an item and pasted two screenshots into the line. File it is on.', act: async t => { await pastePictures(t, ASK, ['export', 'orders']); await t.page.locator(ASK).fill('CSV export gets slower every Friday, see the pictures'); await t.page.locator('.thumb').nth(1).waitFor() } },
        { id: 'File-Remove', title: 'Removing a pasted picture', when: 'You point at the cross on the second picture. It turns red.', crop: [240, 120, 200, 110], hover: true, act: async t => { await pastePictures(t, ASK, ['export', 'orders']); await t.page.locator('.thumb-x').nth(1).hover() } },
        { id: 'File-Picture', title: 'A pasted picture, opened', when: 'You click a pasted picture to see it at full size.', act: async t => { await pastePictures(t, ASK, ['export', 'orders']); await t.page.locator('.thumb-open').nth(1).click(); await t.settle(250) } },
        { id: 'File-PictureRefused', title: 'Picture not added: toast', when: 'You paste a picture in a format the app does not take, such as TIFF.', replies: { 'UPLOAD /v1/images': fail(415, 'Send a PNG, JPEG, GIF or WebP image.') }, act: async t => { await pastePictures(t, ASK, ['export'], 'image/tiff') } },
        { id: 'File-PictureTooBig', title: 'Picture too large: toast', when: 'You paste a picture that is over the size limit.', replies: { 'UPLOAD /v1/images': fail(413, 'Too large') }, ...toastOnly(async t => { await pastePictures(t, ASK, ['export']) }) },
        { id: 'File-Sent', title: 'Sent to Claude: toast', when: 'You press File it. Your words show at the top under Filing until Claude has filed the item.', replies: { 'POST /v1/todos/file': ({ w }) => { w.list = [filing({ createdAt: NOW }), ...w.list]; return ok({ isOk: true, message: 'Sent to Claude. It shows here once it’s filed.' }) } }, act: async t => { await t.page.locator(ASK).fill('The invoice PDF cuts off long customer names, fix it in billing'); await t.button('File it').click() } },
        { id: 'File-NotSent', title: 'Could not be sent: toast', when: 'The filing command could not start. Your text stays in the line.', replies: { 'POST /v1/todos/file': ok({ isOk: false, message: "Couldn’t run dominus-todo: spawn EAGAIN" }) }, act: async t => { await t.page.locator(ASK).fill('The invoice PDF cuts off long customer names, fix it in billing'); await t.button('File it').click() } },
        { id: 'File-Rows', title: 'One being filed, one that failed', when: 'Claude is still working on the first item and ran out of time on the second. Neither can be selected, edited or handed off yet.', world: w => listed(w, [filing(), filingFailed(), ...todos()]), crop: 'section[aria-label=filing]', pad: 12 },
        { id: 'File-Reasons', title: 'Other reasons a filing fails', when: 'Claude stopped with an error, finished without adding anything, or could not start. A filing command that died leaves no reason.', world: w => listed(w, ['claude exited with code 1: Error: not logged in', 'Claude finished without filing it: Which repo do you mean?', "couldn’t start claude: spawn claude ENOENT", null].map((filingError, i) => filingFailed({ id: `f${i}`, title: ['Ask Amy about the refund limits', 'Clean up the old test data', 'Check the alert for slow queries', 'Update the docs for the new login'][i], filingError }))), crop: 'section[aria-label=filing]', pad: 12 },
        { id: 'File-Retried', title: 'Filed again: toast', when: 'You press Retry on an item whose filing failed, and Claude starts on it again.', world: w => listed(w, [filingFailed(), ...todos()]), replies: { 'POST /v1/todos/*/retry': ({ w }) => { w.list = w.list.map(x => (x.id === 'f2b' ? { ...x, filing: 'filing', filingError: null } : x)); return ok({ isOk: true, message: 'Asked Claude again' }) } }, act: async t => { await on(t, 'f2b', 'Try again') } },
        { id: 'File-DropAsk', title: 'Discard question', when: 'You press Discard on an item Claude has not filed yet.', world: w => listed(w, [filing(), ...todos()]), act: t => on(t, 'f1a', 'Discard') },
        { id: 'File-DropLate', title: 'Dropped too late: toast', when: 'You press Discard just after Claude filed the item, so it stays on the list.', world: w => listed(w, [filing(), ...todos()]), replies: { 'DELETE /v1/todos/*': ({ w }) => { w.list = w.list.map(x => (x.id === 'f1a' ? { ...x, title: 'Wrap long customer names in the invoice PDF', category: 'bug', type: 'action', repo: 'billing', filing: null } : x)); return fail(409, 'Claude filed it meanwhile, so it stays as a todo.') } }, act: async t => { await on(t, 'f1a', 'Discard'); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click() } },
      ],
    },
    {
      id: 'form', title: 'Add or edit by hand', about: 'The same form adds a todo and changes one. Open it with Add by hand, or with Edit on a row.',
      code: ['screens/todoform.tsx', 'ui.tsx'],
      boards: [
        { id: 'Add', title: 'Add a todo', when: 'You press Add by hand with nothing typed. Add todo stays off until there is a title.', act: addForm },
        { id: 'Add-Filled', title: 'Filled in, with pictures', when: 'You typed in the line above and pasted two pictures first, so the form starts with them. Then you filled in the rest.', clip: DIALOG, act: async t => { await pastePictures(t, ASK, ['export', 'orders']); await t.page.locator(ASK).fill('CSV export gets slower every Friday'); await addForm(t); await t.page.locator('select[aria-label=Category]').selectOption('bug'); await t.page.locator('select[aria-label=Type]').selectOption('research'); await t.page.locator('textarea[aria-label=Note]').fill('Friday and Saturday take about seven minutes.\nThe other days take under three.'); await t.page.locator('select[aria-label=Repo]').selectOption({ label: 'web' }) } },
        { id: 'Add-Category', title: 'Category list open', when: 'You open the Category dropdown.', crop: DIALOG, pad: 12, act: async t => { await addForm(t); await openPicker(t, t.page.locator('select[aria-label=Category]')) } },
        { id: 'Add-Type', title: 'Type list open', when: 'You open the Type dropdown. None is the default.', crop: DIALOG, pad: 12, act: async t => { await addForm(t); await openPicker(t, t.page.locator('select[aria-label=Type]')) } },
        { id: 'Add-NoAgent', title: 'No agent to take the repo from', when: 'No agent is running, so the todo goes to the default folder in Settings unless you pick a repo.', clip: DIALOG, world: w => { w.snapshot.agents = []; w.snapshot.counts = { ...w.snapshot.counts, needs: 0, working: 0, done: 0, idle: 0, watching: 0, monitors: 0 } }, act: addForm },
        { id: 'Add-Failed', title: 'Not added', when: 'The todo file could not be written. The form stays open with what you typed.', clip: DIALOG, replies: { 'POST /v1/todos': fail(500, 'Something went wrong') }, act: async t => { await addForm(t); await t.page.locator('input[aria-label=Title]').fill('Check the alert for slow queries'); await t.button('Add todo').click() } },
        { id: 'Edit', title: 'Edit a todo', when: 'You press Edit on a row. The form has what the todo holds now, and Save is on.', clip: DIALOG, act: editForm('k3f') },
        { id: 'Edit-Moved', title: 'Edit, moved to another repo', when: 'You edit a todo and pick another repo. The note says what the move drops.', act: async t => { await editForm('p9x')(t); await t.page.locator('select[aria-label=Repo]').selectOption({ label: 'docs' }) } },
        { id: 'Edit-Saving', title: 'Saving', when: 'You pressed Save and the answer has not come back yet.', clip: DIALOG, replies: { 'PATCH /v1/todos/*': PENDING }, act: async t => { await editForm('k3f')(t); await t.button('Save').click() } },
        { id: 'Edit-Failed', title: 'Not saved', when: 'The todo was removed elsewhere while you edited it. The form stays open with what you typed.', clip: DIALOG, replies: { 'PATCH /v1/todos/*': fail(404, 'That todo is gone.') }, act: async t => { await editForm('k3f')(t); await t.button('Save').click() } },
      ],
    },
    {
      id: 'handoff', title: 'Hand off to agents', about: 'Pick one or more todos and start an agent on each, in the background. Press Hand off on a row or tick its box.',
      code: ['screens/todo.tsx', 'backend/services/todos/work.ts', 'backend/services/todos/agent.ts'],
      boards: [
        { id: 'Hand-One', title: 'One todo selected', when: 'You tick an item. The bar at the bottom asks where the agent should work.', act: async t => { await pick(t, 'm2a') } },
        { id: 'Hand-Busy', title: 'Handing off', when: 'You ticked three todos and this branch, then pressed Hand off. The button is off until every agent has started.', replies: { 'POST /v1/todos/handoff': PENDING }, act: async t => { await pick(t, 'k3f', 'm2a', 't7c'); await t.page.getByRole('radio', { name: 'Current branch' }).click(); await send(t) } },
        { id: 'Hand-Started', title: 'Handed to one agent: toast', when: 'The agent started. The row now says who has it.', replies: { 'POST /v1/todos/handoff': result(true, 'Handed to an agent in the background: Let admins export the audit log', ['m2a']) }, act: async t => { await pick(t, 'm2a'); await send(t) } },
        { id: 'Hand-StartedMany', title: 'Handed to several agents: toast', when: 'You handed off two todos of the same repo and both agents started.', replies: { 'POST /v1/todos/handoff': result(true, 'Handed 2 todos to agents in the background', ['m2a', 't7c']) }, act: async t => { await pick(t, 'm2a', 't7c'); await send(t) } },
        { id: 'Hand-SomeFailed', title: 'Only one started: toast', when: 'One agent started and the other did not. The one that failed stays selected.', replies: { 'POST /v1/todos/handoff': result(false, "Started 1; couldn’t start Rename the old env vars: claude --bg failed: Error: not logged in. Run claude login.", ['m2a']) }, act: async t => { await pick(t, 'm2a', 't7c'); await send(t) } },
        { id: 'Hand-Failed', title: 'None started: toast', when: 'The repo was deleted from disk, so no agent could start there.', replies: { 'POST /v1/todos/handoff': result(false, "couldn’t start Do we still need the staging proxy?: infra is gone from disk") }, act: async t => { await pick(t, 'q1z'); await send(t) } },
        { id: 'Hand-Untrusted', title: 'Folder not trusted yet: toast', when: 'Claude does not trust the folder of the repo yet, so the agent waits for you on the Board.', replies: { 'POST /v1/todos/handoff': result(false, "couldn’t start Let admins export the audit log: Claude doesn’t trust ~/projects/api yet. Trust it on the Board to start Let admins export the audit log") }, ...toastOnly(async t => { await pick(t, 'm2a'); await send(t) }) },
        { id: 'Hand-NoClaude', title: 'Claude not found: toast', when: 'The claude command could not run.', replies: { 'POST /v1/todos/handoff': result(false, "couldn’t start Let admins export the audit log: couldn’t start claude: spawn claude ENOENT") }, ...toastOnly(async t => { await pick(t, 'm2a'); await send(t) }) },
        { id: 'Hand-NoWorktree', title: 'Worktree not made: toast', when: 'A todo for Dominus itself always gets a worktree of its own when agents run in the sandbox, and Git could not make one.', world: w => listed(w, [todo({ id: 'm2a', title: 'Shorten the tray menu', repo: 'dominus' }), ...todos().filter(x => x.id !== 'm2a')]), replies: { 'POST /v1/todos/handoff': result(false, "couldn’t start Shorten the tray menu: Couldn’t make a worktree for the agent in /home/dev/projects/dominus: No space left on device") }, ...toastOnly(async t => { await pick(t, 'm2a'); await send(t) }) },
        { id: 'Hand-NoSandbox', title: 'Sandbox not installed: toast', when: 'Agents should run in the sandbox, but a package it needs is missing.', replies: { 'POST /v1/todos/handoff': result(false, "couldn’t start Let admins export the audit log: A sandboxed agent can’t start: the sandbox needs bubblewrap, which aren’t installed. Run ~/.local/share/dominus/current/install.sh in a terminal to install them (sudo), or turn off Run in the sandbox.") }, ...toastOnly(async t => { await pick(t, 'm2a'); await send(t) }) },
        { id: 'Hand-NoAppArmor', title: 'Sandbox blocked by Ubuntu: toast', when: 'Agents should run in the sandbox, but Ubuntu would stop every command in it.', replies: { 'POST /v1/todos/handoff': result(false, "couldn’t start Let admins export the audit log: A sandboxed agent can’t start: Ubuntu’s AppArmor would stop every command it runs. Run ~/.local/share/dominus/current/install.sh in a terminal once (sudo) to give the sandbox its own AppArmor profile, or turn on Settings › General › Allow local sockets.") }, ...toastOnly(async t => { await pick(t, 'm2a'); await send(t) }) },
        { id: 'Hand-HomeFolder', title: 'Todo in the home folder: toast', when: 'The todo was added in your home folder, where an agent in the sandbox cannot start.', world: w => listed(w, [todo({ id: 'm2a', title: 'Let admins export the audit log', repo: 'none', root: '/home/dev' })]), replies: { 'POST /v1/todos/handoff': result(false, "couldn’t start Let admins export the audit log: A sandboxed agent can’t start in /home/dev: it holds your home folder, which the sandbox can’t keep it out of. Pick a project folder, or set Settings › General › Default folder to one.") }, ...toastOnly(async t => { await pick(t, 'm2a'); await send(t) }) },
        { id: 'Hand-OwnCheckout', title: 'Todo for Dominus itself: toast', when: 'You picked this branch for a todo in the Dominus repo, where an agent in the sandbox needs a worktree.', world: w => listed(w, [todo({ id: 'm2a', title: 'Shorten the tray menu', repo: 'dominus' })]), replies: { 'POST /v1/todos/handoff': result(false, "couldn’t start Shorten the tray menu: A sandboxed agent can’t start in /home/dev/projects/dominus: it holds Dominus itself, whose code runs outside the sandbox. Start it in a worktree of Dominus, or another folder.") }, ...toastOnly(async t => { await pick(t, 'm2a'); await t.page.getByRole('radio', { name: 'Current branch' }).click(); await send(t) }) },
        { id: 'Hand-Twice', title: 'Already being handed off: toast', when: 'Another window is handing off the same todo at this moment.', replies: { 'POST /v1/todos/handoff': fail(409, 'That todo is being handed off already') }, act: async t => { await pick(t, 'm2a'); await send(t) } },
        { id: 'Hand-Rows', title: 'Todos that agents have', when: 'One agent still runs, so its row has Go to agent. The others have ended. Older items can name a tab.', world: w => listed(w, [
          todo({ id: 'k3f', title: 'Look into the slow CSV export', type: 'research', repo: 'web', note: 'Only on accounts with more than 50,000 rows.', handoff: handed('look-into-the-slow-k3f', { at: hour(2), agentId: 'a-export' }) }),
          todo({ id: 'w4d', title: 'Delete the unused retry helper', repo: 'web', handoff: handed('delete-the-unused-retry-w4d', { at: day(1) }) }),
          todo({ id: 't7c', title: 'Rename the old env vars', type: 'chore', repo: 'api', handoff: handed('rename-the-old-env-t7c', { where: 'tab', at: day(3), pane: '%12' }) }),
        ]), crop: 'section[aria-label=follow-up]', pad: 12 },
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows', about: 'The same list in the smallest main window and in a small window of its own.',
      code: ['screens/todo.tsx', 'screens/popout.tsx'],
      boards: [
        { id: 'Narrow', title: 'Smallest main window, long list', when: 'The main window is at its smallest and the list is longer than the screen. Long titles and notes wrap.', size: [960, 600], world: w => listed(w, longOnes()), act: async t => { await pick(t, 'p9x') } },
        { id: 'Narrow-Own', title: 'In a small window of its own', when: 'You opened Todo in its own window and made it as narrow as it goes.', size: [420, 720], hash: 'pop/page/todo' },
      ],
    },
  ],
}
