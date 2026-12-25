import { ok, fail, PENDING, go } from '../world.mjs'
import { toastOnly } from './toast-data.mjs'
import { openPicker } from './picker-data.mjs'
import { change, listen, rule } from './automations-data.mjs'
const at = (tab, id) => go({ screen: 'automations', tab, id })
const PANEL = '.auto-panel'
const top = height => ({ size: [1280, 900], crop: [594, 143, 664, height] })
const field = (t, name) => t.page.locator(`select.field[aria-label="${name}"]`)
const answer = (t, name) => t.page.locator(`select.auto-answer[aria-label="${name}"]`)
const adds = async (t, typed, isSent) => {
  await t.button(/^Add a (person|repo)$/).click()
  if (typed) await t.page.locator('.auto-menu input').fill(typed)
  if (isSent) await t.page.keyboard.press('Enter')
  await t.settle(200)
}
const PEOPLE = 'POST /v1/automations/people'
const said = (status, message, o = {}) => ({ [PEOPLE]: ok({ status, message, ...o }) })
const MENU = { hash: at('github', 'comment'), size: [1280, 900], crop: [602, 586, 340, 300] }
const event = (id, app, topic, title, when, o = {}) => ({ id, title, when, hash: at(app, topic), ...top(165), ...o })

export default {
  id: 'automations', name: 'Automations', prefix: 'Auto', hash: at('github', 'opened-monitor'),
  world: listen,
  sections: [
    {
      id: 'jira', title: 'Jira', about: 'What starts when you move a ticket, and how ticket comments go out. Open Automations in the sidebar.',
      code: ['screens/automations.tsx', 'screens/automation-panel.tsx', 'screens/automation-model.ts', 'backend/settings/automations.ts'],
      boards: [
        { id: 'Jira', title: 'Start the worker', when: 'You open Automations. Each column of your board is a card with a switch. A worker starts when you move a ticket to a column that is on.', hash: at('jira', 'column-work') },
        event('Jira-Review', 'jira', 'column-review', 'Start the reviewer, its field open', 'You choose what the reviewer may do in this column. A column that left the board keeps its card until you remove it.', { size: [1280, 960], crop: PANEL, world: w => change(w, 'jira', 'column', [rule('jira', 'column', '1', 'work'), rule('jira', 'column', '2', 'review', { opt: 'fix' }), rule('jira', 'column', '7', 'review'), rule('jira', 'column', '3', 'test')]), act: async t => { await openPicker(t, field(t, 'What it may do, In Review')) } }),
        event('Jira-Test', 'jira', 'column-test', 'Start the tester, environments open', 'You choose where the tester works. The environment this rule used was deleted, so it says so.', { size: [1280, 860], crop: PANEL, world: w => change(w, 'jira', 'column', [rule('jira', 'column', '3', 'test', { env: 'c3d4e5f6a1b2' })]), act: async t => { await openPicker(t, field(t, 'Environment, In Testing')) } }),
        event('Jira-Comment', 'jira', 'comment', 'Post ticket comments, answers open', 'Ticket comments cannot be turned off, so the list has three answers.', { ...top(280), act: async t => { await openPicker(t, answer(t, 'Post ticket comments')) } }),
        event('Jira-Draft', 'jira', 'filed', 'Close the draft’s session', 'You pick the rule for a submitted draft. It is a plain switch.'),
        event('Jira-NoneOn', 'jira', 'column-work', 'No column on', 'Every column is off, so a line says that nothing starts.', { ...top(440), world: w => change(w, 'jira', 'column', []) }),
        { id: 'Jira-NoBoard', title: 'No Jira board picked', when: 'Jira is not set up yet. The line at the top leads to Settings.', hash: at('jira', 'column-review'), world: w => { w.auto.board = null; w.auto.where.jira = []; change(w, 'jira', 'column', []) } },
        { id: 'Jira-Unread', title: 'The board has not been read yet', when: 'A board is picked in Settings, but the app has not read its columns yet.', hash: at('jira', 'column-work'), crop: 'main[aria-label=Automations]', size: [1280, 560], world: w => { w.auto.board = null } },
        { id: 'Jira-NoBoardNow', title: 'Board gone while you save: toast', when: 'You turn on a column just after the board was removed in Settings.', hash: at('jira', 'column-work'), replies: { 'PUT /v1/automations/*/*': fail(409, 'Pick a Jira board first') }, ...toastOnly(async t => { await t.page.getByRole('switch', { name: 'Start the worker, To Do' }).click() }) },
      ],
    },
    {
      id: 'new', title: 'GitHub: new PRs', about: 'What happens when someone opens a PR or asks for your review. GitLab has the same rules.',
      code: ['screens/automations.tsx', 'screens/automation-panel.tsx', 'screens/automation-art.tsx'],
      boards: [
        { id: 'Github', title: 'Monitor new PRs', when: 'You open the GitHub tab. You and Amy each have a card with their own PR age, and everyone else is off.' },
        { id: 'Github-Age', title: 'PR age open', when: 'You choose how old a PR may be.', ...top(480), act: async t => { await openPicker(t, field(t, 'PR age, Me')) } },
        event('Github-Review', 'github', 'opened-review', 'Review new PRs, no one on', 'Every card is off, so a line says that nothing starts. The fields are off too.', top(400)),
        event('Github-Asked', 'github', 'asked-review', 'Review when I’m asked', 'You pick the rule for review requests. It is a plain switch.'),
        event('Github-AskedTest', 'github', 'asked-test', 'Test when I’m asked', 'You pick the rule that tests a PR when your review is requested. It has one field, the environment.', top(190)),
      ],
    },
    {
      id: 'comments', title: 'GitHub: review comments', about: 'What an agent does with a comment on a PR that has a monitor, for each person.',
      code: ['screens/automation-panel.tsx', 'screens/automation-art.tsx', 'screens/automation-model.ts'],
      boards: [
        { id: 'Github-Comment', title: 'Fix review comments', when: 'Each person has an answer and a way to fix. The bot is off, and Everyone else catches the rest.', hash: at('github', 'comment') },
        event('Github-How', 'github', 'comment', 'How it fixes, open', 'You choose how comments from Sam are fixed.', { ...top(560), act: async t => { await openPicker(t, field(t, 'How it fixes, sam')) } }),
        event('Github-Folded', 'github', 'comment', 'Cards folded', 'You press Collapse all. Each card that is on shows its choice as a tag.', { ...top(370), act: async t => { await t.button('Collapse all').click() } }),
        event('Github-OneFolded', 'github', 'comment', 'One card folded', 'You press the name on one card to fold it. The others stay open.', { ...top(530), act: async t => { await t.page.locator('button.auto-name').nth(1).click() } }),
        event('Github-Answer', 'github', 'answer', 'Reply to comments', 'Cards without a field have nothing to fold.', top(260)),
        event('Github-RemoveAsk', 'github', 'answer', 'Remove question', 'You press the cross on a person’s card.', { crop: undefined, clip: undefined, act: async t => { await t.button('Remove amy').click() } }),
        event('Github-Removed', 'github', 'answer', 'The last person removed', 'You removed the only person, so the card that is left says Everyone.', { ...top(205), act: async t => { await t.button('Remove amy').click(); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click(); await t.settle(300) } }),
      ],
    },
    {
      id: 'current', title: 'GitHub: keep up to date', about: 'How a PR with a monitor stays current with its base branch.',
      code: ['screens/automation-panel.tsx', 'backend/settings/automations.ts'],
      boards: [
        { id: 'Github-Answers', title: 'Rebase, no conflicts, answers open', when: 'You open the answer. Off, Ask me, Agent decides and Automatic each say what they do.', hash: at('github', 'behind-clean'), act: async t => { await openPicker(t, answer(t, 'Rebase, no conflicts')) } },
        event('Github-Behind', 'github', 'behind-clean', 'Rebase, no conflicts', 'The answer is Automatic, so it happens on its own.'),
        event('Github-Conflict', 'github', 'behind-conflict', 'Rebase, with conflicts', 'The answer is Ask me, so every such rebase waits in Approvals.'),
        event('Github-Pushed', 'github', 'pushed', 'Move my commits on top', 'The answer is Agent decides.'),
      ],
    },
    {
      id: 'runs', title: 'GitHub: runs', about: 'What happens while a run goes, when it fails, and after the merge.',
      code: ['screens/automation-panel.tsx', 'backend/settings/automations.ts'],
      boards: [
        { id: 'Github-Run', title: 'Watch my runs', when: 'You open the first rule of the group. It is a plain switch.', hash: at('github', 'run') },
        event('Github-After', 'github', 'after', 'Watch after merge, Until open', 'You choose when the monitor stops watching the base branch. This rule has no Agent decides.', { ...top(310), act: async t => { await openPicker(t, field(t, 'Until')) } }),
        event('Github-Fails', 'github', 'fails', 'Fix failed runs', 'You open the rule for a run that the code broke.'),
        event('Github-Flaky', 'github', 'flaky-pr', 'Retry flaky jobs on PRs, off', 'The answer is Off, so nothing is retried on PRs.'),
        event('Github-FlakyRun', 'github', 'flaky-pipeline', 'Retry flaky watched jobs', 'You open the rule for watched runs that have no PR.'),
        event('Github-Deploy', 'github', 'deploy', 'Approve deployments, always asks', 'This one cannot be changed, so it has a fixed label and no dropdown.'),
      ],
    },
    {
      id: 'pushes', title: 'GitHub: agent pushes and cleanup', about: 'Whether an agent may push on its own in each repo, and what closes after a merge.',
      code: ['screens/automation-panel.tsx', 'backend/settings/automations.ts'],
      boards: [
        { id: 'Github-Open', title: 'Open a finished PR', when: 'One repo has its own answer and every other repo asks.', hash: at('github', 'open') },
        event('Github-ByHand', 'github', 'byhand', 'Push other work', 'No repo was added, so there is one card for every repo.', top(205)),
        event('Github-Merged', 'github', 'merged-session', 'Close merged sessions', 'You open the rule that closes a session after its PRs merge.'),
        event('Github-MergedMonitor', 'github', 'merged-monitor', 'Remove monitor worktrees', 'You open the rule that cleans up after a monitor.'),
        event('Github-Closed', 'github', 'closed', 'Close unmerged sessions, off', 'The switch is off, so these sessions stay open.'),
      ],
    },
    {
      id: 'gitlab', title: 'GitLab', about: 'The same rules for your GitLab host. Its runs are called pipelines, and it has one rule more.',
      code: ['screens/automations.tsx', 'screens/automation-panel.tsx'],
      boards: [
        { id: 'Gitlab', title: 'Run manual jobs', when: 'You open the one rule that only GitLab has.', hash: at('gitlab', 'manual') },
        event('Gitlab-Monitor', 'gitlab', 'opened-monitor', 'Monitor new PRs', 'You and Amy are on, with a PR age for each.', { ...top(510) }),
        event('Gitlab-Review', 'gitlab', 'opened-review', 'Review new PRs', 'No one is on, so nothing starts.', { ...top(400) }),
        event('Gitlab-Asked', 'gitlab', 'asked-review', 'Review when I’m asked', 'The switch is on.', { ...top(165) }),
        event('Gitlab-AskedTest', 'gitlab', 'asked-test', 'Test when I’m asked, off', 'The switch is off, so its environment cannot be changed.', { ...top(190), world: w => change(w, 'gitlab', 'asked', [rule('gitlab', 'asked', 'me', 'review'), rule('gitlab', 'asked', 'me', 'test', { env: 'a1b2c3d4e5f6', isOn: false })]) }),
        event('Gitlab-Comment', 'gitlab', 'comment', 'Fix review comments', 'A GitLab bot has a plain username, so its face shows two letters.', { ...top(590) }),
        event('Gitlab-Answer', 'gitlab', 'answer', 'Reply to comments', 'Amy has one answer and Everyone else has another.', { ...top(260) }),
        event('Gitlab-Behind', 'gitlab', 'behind-clean', 'Rebase, no conflicts', 'The answer is Automatic.', { ...top(165) }),
        event('Gitlab-Conflict', 'gitlab', 'behind-conflict', 'Rebase, with conflicts', 'The answer is Ask me.', { ...top(165) }),
        event('Gitlab-Pushed', 'gitlab', 'pushed', 'Move my commits on top', 'The answer is Agent decides.', { ...top(165) }),
        event('Gitlab-Run', 'gitlab', 'run', 'Watch my pipelines', 'GitLab says pipelines where GitHub says runs.', { ...top(165) }),
        event('Gitlab-After', 'gitlab', 'after', 'Watch after merge', 'The answer is Automatic, and it watches until the pipeline passes.', { ...top(215) }),
        event('Gitlab-Fails', 'gitlab', 'fails', 'Fix failed pipelines', 'The answer is Ask me.', { ...top(165) }),
        event('Gitlab-Flaky', 'gitlab', 'flaky-pr', 'Retry flaky jobs on PRs, off', 'The answer is Off.', { ...top(165) }),
        event('Gitlab-FlakyRun', 'gitlab', 'flaky-pipeline', 'Retry flaky watched jobs', 'The answer is Automatic.', { ...top(165) }),
        event('Gitlab-Deploy', 'gitlab', 'deploy', 'Approve deployments, always asks', 'It has a fixed label and no dropdown.', { ...top(165) }),
        event('Gitlab-Open', 'gitlab', 'open', 'Open a finished PR', 'One repo has its own answer.', { ...top(260) }),
        event('Gitlab-ByHand', 'gitlab', 'byhand', 'Push other work', 'One card covers every repo.', { ...top(205) }),
        event('Gitlab-Merged', 'gitlab', 'merged-session', 'Close merged sessions', 'The switch is on.', { ...top(165) }),
        event('Gitlab-MergedMonitor', 'gitlab', 'merged-monitor', 'Remove monitor worktrees', 'The switch is on.', { ...top(165) }),
        event('Gitlab-Closed', 'gitlab', 'closed', 'Close unmerged sessions, off', 'The switch is off.', { ...top(165) }),
        { id: 'Gitlab-Off', title: 'GitLab is not set up', when: 'No GitLab host is on in Settings. The rules stay, but none of them run.', hash: at('gitlab', 'run'), world: w => { w.auto.where.gitlab = []; w.auto.repos.gitlab = []; w.auto.people.gitlab = [] } },
        { id: 'Gitlab-TwoHosts', title: 'Two GitLab hosts', when: 'You have two GitLab hosts on. Both are named at the top, and each repo shows its host.', hash: at('gitlab', 'open'), world: w => { w.auto.where.gitlab = ['gitlab.acme.dev', 'gitlab.com']; w.auto.repos.gitlab.push('gitlab.com/acme/status-page') } },
      ],
    },
    {
      id: 'sessions', title: 'Sessions', about: 'What happens to a worktree when its session closes.',
      code: ['screens/automations.tsx', 'screens/automation-panel.tsx'],
      boards: [
        { id: 'Sessions', title: 'Delete its worktree', when: 'You open the Sessions tab. It needs no host, so there is no line about one.', hash: at('sessions', 'ends-saved') },
        event('Sessions-Unsaved', 'sessions', 'ends-unsaved', 'Delete unsaved work too, answers open', 'An agent never decides this one, so the list has three answers.', { ...top(280), act: async t => { await openPicker(t, answer(t, 'Delete unsaved work too')) } }),
      ],
    },
    {
      id: 'add', title: 'Add a person or a repo', about: 'Give one person or one repo its own answer. Open it with the button under the cards.',
      code: ['screens/automation-add.tsx', 'screens/automation-model.ts', 'backend/daemon/automations.ts', 'backend/services/people.ts'],
      boards: [
        { id: 'Add', title: 'Add a person', when: 'You press Add a person. The list has people from your PRs who have no card yet, and bots are marked.', hash: at('github', 'comment'), act: async t => { await adds(t) } },
        { id: 'Add-Search', title: 'Searching', when: 'You type part of a name and the list gets shorter.', ...MENU, act: async t => { await adds(t, 'k') } },
        { id: 'Add-NoMatch', title: 'No one by that name yet', when: 'Nobody on your PRs matches. Enter asks GitHub about the name.', ...MENU, act: async t => { await adds(t, 'robin') } },
        { id: 'Add-NoOne', title: 'No people to suggest', when: 'Your PRs have no one else on them, so the list is empty until you type a username.', ...MENU, world: w => { w.auto.people.github = [] }, act: async t => { await adds(t) } },
        { id: 'Add-Checking', title: 'Checking the name', when: 'You pressed Enter and GitHub has not answered yet.', ...MENU, replies: { [PEOPLE]: PENDING }, act: async t => { await adds(t, 'robin', true) } },
        { id: 'Add-NotFound', title: 'No such user', when: 'GitHub has nobody with that username.', ...MENU, replies: said('missing', 'No GitHub user named robbin.'), act: async t => { await adds(t, 'robbin', true) } },
        { id: 'Add-Bot', title: 'It is a bot', when: 'There is no such user, but there is a bot with that name. The button adds the bot.', ...MENU, replies: said('missing', 'No GitHub user named dependabot. Did you mean the bot?', { bot: 'dependabot[bot]' }), act: async t => { await adds(t, 'dependabot', true) } },
        { id: 'Add-Unchecked', title: 'GitHub could not be reached', when: 'The name could not be checked, so nobody was added.', ...MENU, replies: said('unchecked', "Couldn’t reach GitHub, so robin wasn’t checked. Nothing was added."), act: async t => { await adds(t, 'robin', true) } },
        { id: 'Add-Listed', title: 'Already in the list', when: 'GitHub knows the person, who already has a card.', ...MENU, world: w => { change(w, 'github', 'comment', [rule('github', 'comment', '@amy', 'fix', { gate: 'agent' }), rule('github', 'comment', '@sam', 'askFirst', { gate: 'ask' }), rule('github', 'comment', '@renovate[bot]', 'ignore'), rule('github', 'comment', 'rest', 'fix', { gate: 'ask' })]) }, replies: { [PEOPLE]: ok({ status: 'found', name: 'amy', isBot: false, message: 'amy is on GitHub' }) }, act: async t => { await adds(t, '@Amy', true) } },
        { id: 'Add-BadName', title: 'Not a username', when: 'GitHub has no usernames with spaces, so nothing was looked up.', ...MENU, replies: said('invalid', 'GitHub has no usernames like robin hale.'), act: async t => { await adds(t, 'robin hale', true) } },
        { id: 'Add-HostOff', title: 'The app is off', when: 'No GitLab host is on in Settings, so the name cannot be checked.', size: [1280, 900], hash: at('gitlab', 'answer'), crop: [602, 256, 340, 250], world: w => { w.auto.where.gitlab = []; w.auto.people.gitlab = []; w.auto.repos.gitlab = [] }, replies: said('off', "GitLab is off in Settings, so robin wasn’t checked. Nothing was added."), act: async t => { await adds(t, 'robin', true) } },
        { id: 'Add-CheckFailed', title: 'The check itself failed', when: 'The daemon failed while it looked up the name.', ...MENU, replies: { [PEOPLE]: fail(500, 'Something went wrong') }, act: async t => { await adds(t, 'robin', true) } },
        { id: 'Add-Repo', title: 'Add a repo', when: 'You press Add a repo. The list has repos from your PRs and your clones that have no card yet.', hash: at('github', 'open'), ...top(450), act: async t => { await adds(t) } },
        { id: 'Add-RepoTyping', title: 'Nothing matches while you type', when: 'None of your repos has what you typed in its name.', hash: at('github', 'open'), ...top(350), act: async t => { await adds(t, 'mobile') } },
        { id: 'Add-RepoNone', title: 'No repo by that name', when: 'You pressed Enter on a name that is in none of your PRs or clones.', hash: at('github', 'open'), ...top(350), act: async t => { await adds(t, 'mobile', true) } },
        { id: 'Add-RepoMany', title: 'More than one repo matches', when: 'You pressed Enter on a name that fits two repos.', hash: at('github', 'open'), ...top(420), act: async t => { await adds(t, 'ap', true) } },
      ],
    },
    {
      id: 'save', title: 'Saving a change', about: 'Every change saves on its own, right after you make it.',
      code: ['screens/automation-panel.tsx', 'backend/daemon/automations.ts'],
      boards: [
        { id: 'Saved', title: 'Saved', when: 'You just added Kim. The new card has a green edge for a moment and starts with the answer of Everyone else.', hash: at('github', 'comment'), act: async t => { await adds(t, 'kim', true) } },
        event('Saving', 'github', 'comment', 'Saving', 'You changed an answer and it is not saved yet. Every control is off until then.', { ...top(590), replies: { 'PUT /v1/automations/*/*': PENDING }, act: async t => { await answer(t, 'Fix review comments, sam').selectOption('auto') } }),
        { id: 'Save-Refused', title: 'Not saved: toast', when: 'You turned on a column that someone removed from the Jira board a moment ago. The switch goes back.', hash: at('jira', 'column-work'), replies: { 'PUT /v1/automations/*/*': fail(422, "That column isn’t on the board", [{ field: 'rules', message: "That column isn’t on the board" }]) }, act: async t => { await t.page.getByRole('switch', { name: 'Start the worker, To Do' }).click() } },
        { id: 'Save-Unknown', title: 'Person not checked yet: toast', when: 'You add a person from the list, but the PR that named them closed a moment ago.', hash: at('github', 'comment'), replies: { 'PUT /v1/automations/*/*': fail(422, "kim hasn’t been checked on GitHub yet. Add them by username first.", [{ field: 'rules', message: "kim hasn’t been checked on GitHub yet. Add them by username first." }]) }, ...toastOnly(async t => { await adds(t, 'kim', true) }) },
      ],
    },
    {
      id: 'screen', title: 'Loading, long lists and narrow windows', about: 'The whole page before its rules arrive, when they cannot be read, and when space is short.',
      code: ['screens/automations.tsx', 'app.css'],
      boards: [
        { id: 'Loading', title: 'Reading the rules', when: 'The window just opened and the rules have not arrived yet.', replies: { 'GET /v1/automations': PENDING } },
        { id: 'Failed', title: 'The rules could not be read', when: 'The daemon failed while it read the settings file.', replies: { 'GET /v1/automations': fail(500, 'Something went wrong') } },
        { id: 'Long', title: 'Many people, all cards folded', when: 'Twelve people have their own card and you pressed Collapse all. Each card that is on shows its choice as a tag. Long names are cut short and the panel scrolls.', hash: at('github', 'comment'), world: w => { change(w, 'github', 'comment', [...['amy', 'sam', 'kim', 'noor', 'renovate[bot]', 'kestrel', 'platform-engineering-release-automation-service-account[bot]', 'ines', 'tomo', 'wren', 'oki', 'pax'].map((n, i) => (i === 4 ? rule('github', 'comment', `@${n}`, 'ignore') : rule('github', 'comment', `@${n}`, ['fix', 'askFirst', 'reply'][i % 3], { gate: ['ask', 'agent', 'auto'][i % 3] }))), rule('github', 'comment', 'rest', 'fix', { gate: 'ask' })]) }, act: async t => { await t.button('Collapse all').click() } },
        { id: 'Line-Hover', title: 'Pointing at a rule', when: 'You point at a rule in the list. Its line gets lighter.', hash: at('github', 'comment'), crop: '.auto-list', hover: true, act: async t => { await t.page.locator('[data-open=pushed]').hover() } },
        { id: 'Line-Keys', title: 'Moving with the arrow keys', when: 'You press the down arrow in the list. The next rule opens and has the focus ring.', hash: at('github', 'comment'), crop: '.auto-list', act: async t => { await t.page.locator('[data-open=comment]').focus(); await t.page.keyboard.press('ArrowDown') } },
        { id: 'Card-Hover', title: 'Pointing at a card', when: 'You point at the name on a card, which folds it when you press it.', ...top(250), hash: at('github', 'comment'), hover: true, act: async t => { await t.page.locator('button.auto-name').first().hover() } },
        { id: 'Narrow', title: 'Smallest main window', when: 'The main window is at its smallest. The list drops the words and keeps the marks.', size: [960, 600], hash: at('github', 'comment') },
        { id: 'Narrow-NoBoard', title: 'Smallest window, no Jira board', when: 'The setup line does not fit next to the tabs, so it wraps below them.', size: [960, 600], hash: at('jira', 'column-work'), world: w => { w.auto.board = null; w.auto.where.jira = []; change(w, 'jira', 'column', []) } },
      ],
    },
  ],
}
