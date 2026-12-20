import { ok, fail, PENDING } from '../world.mjs'
import { FIELDS, NO_JIRA, at, dictation, fact, jiraLogin, login, logins, main, leave, pinMenu, refuse, setting, toastBoard, whole, world } from './settings-data.mjs'

const label = (t, name) => t.page.getByLabel(name, { exact: true })
const folder = (t, name) => t.page.getByRole('combobox', { name, exact: true })
const jiraForm = fact('jira-login')
const loginBoard = (id, title, when, l) => ({ id, title, when, clip: fact(`${l.cli}-login`), hash: at(l.cli === 'gh' ? 'github' : 'gitlab'), world: w => { w.setting(l.cli === 'gh' ? 'monitors.githubHosts' : 'monitors.gitlabHosts', [l.host]); w.replies['GET /v1/logins'] = logins(l) } })
const jira = o => w => { w.replies['GET /v1/jira'] = ok(jiraLogin(o)) }
const noBoard = w => { w.setting('jira.board', ''); w.setting('jira.boardName', '') }
const fillJira = async t => {
  await label(t, 'Jira site').fill('https://acme.atlassian.net')
  await label(t, 'Jira email').fill('dev@acme.dev')
  await label(t, 'Jira API token').fill('paste-your-own-token-here')
}
const check = t => t.button('Check and save').click()
const NO_LOGIN = 'no site, email, token'
const pickBoard = t => t.button('Choose a board').click()

const typeFolder = async (t, name, text) => { await folder(t, name).click(); await folder(t, name).fill(text) }
const saveFolder = async (t, name, text) => { await typeFolder(t, name, text); await folder(t, name).press('Escape'); await leave(t) }
const part = [470, 32, 970, 560]
const replacements = w => { w.setting('dictation.replaceWords', true); w.setting('dictation.words', ['work tree=worktree', 'git hub=GitHub', 'post gres=Postgres']) }
const rechecked = (id, title, when, isOk, message) => toastBoard(id, title, when, { replies: { 'POST /v1/logins/check': ok({ isOk, message }) }, act: async t => { await t.button('Check again').click() } })
const jiraToast = (id, title, when, message) => toastBoard(id, title, when, { world: jira(NO_JIRA), replies: { 'PUT /v1/jira': fail(409, message) }, act: async t => { await fillJira(t); await check(t) } })
const moveToast = (id, title, when, message) => toastBoard(id, title, when, { world: jira({ store: 'file' }), replies: { 'POST /v1/jira/keyring': fail(409, message) }, act: async t => { await t.button('Move to keyring').click() } })
const clearAsk = (id, title, when, n) => ({ id, title, when, clip: '[role=alertdialog]', act: async t => { await t.button('Clear').nth(n).click() } })
const cleared = (id, title, when, n, left) => toastBoard(id, title, when, { act: async t => { const now = jiraLogin(left); t.reply('PUT /v1/jira', ok({ ...now, name: null })); await t.button('Clear').nth(n).click(); t.reply('GET /v1/jira', ok(now)); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Clear' }).click() } })
const team = (id, title, when, change, o = {}) => ({ id, title, when, clip: setting('jira.teamId'), size: [1440, 1000], world: w => { const f = FIELDS(); change(f, w); w.replies['GET /v1/tickets/fields'] = ok(f) }, ...o })

export default {
  id: 'settings-app', name: 'Settings: app and integrations', prefix: 'SetApp',
  hash: at('general'), world,
  sections: [
    {
      id: 'general', title: 'General', about: 'What every part of Dominus shares. Open Settings from the gear at the bottom of the sidebar. A change is saved as soon as you make it.',
      code: ['screens/settings.tsx', 'screens/folderfield.tsx', '../../../backend/settings/catalog.ts'],
      boards: [
        whole('General', 'general', 1023, { title: 'General', when: 'You open Settings. General is the first section.' }),
        { id: 'General-Changed', title: 'Every control changed', when: 'The home page, the tray, the sandbox and the code colors were all changed, and each one is saved.', clip: main, pad: 0, world: w => { w.setting('general.homePage', 'hub'); w.setting('general.tray', false); w.setting('sandbox.agents', 'all'); w.setting('sandbox.localSockets', true); w.setting('general.codeColors', 'tokyo-night'); w.setting('general.folder', '') } },
        { id: 'General-Menu', title: 'Home page menu open', when: 'You open a setting that has five choices or more.', act: async t => { await label(t, 'Home page').click() } },
        { id: 'General-Colors-Menu', title: 'Code colors menu open', when: 'You open Code colors. The list goes up because there is no room under it, and it scrolls.', crop: [470, 392, 970, 508], act: async t => { await label(t, 'Code colors').click() } },
        { id: 'General-Folder', title: 'Default folder open', when: 'You click the folder field. It lists the folders inside the one that is set.', act: async t => { await folder(t, 'Default folder').click(); await pinMenu(t) } },
        { id: 'General-Folder-Typed', title: 'Folder typed in part', when: 'You type the start of a name. The list narrows, and Tab fills in the rest.', crop: part, act: async t => { await typeFolder(t, 'Default folder', '/home/dev/projects/bi'); await pinMenu(t) } },
        { id: 'General-Folder-None', title: 'No folder with that name', when: 'No folder there has what you typed in its name.', crop: part, act: async t => { await typeFolder(t, 'Default folder', '/home/dev/projects/shop'); await pinMenu(t) } },
        { id: 'General-Folder-Empty', title: 'Folder with no folders', when: 'You went into a folder that holds no other folder.', crop: part, act: async t => { await typeFolder(t, 'Default folder', '/home/dev/projects/notes/'); await pinMenu(t) } },
        { id: 'General-Folder-Missing', title: 'Folder that does not exist', when: 'The path you typed is not on this computer.', crop: part, act: async t => { await typeFolder(t, 'Default folder', '/home/dev/work/'); await pinMenu(t) } },
        { id: 'General-Folder-Locked', title: 'Folder that cannot be read', when: 'The folder is there, but you are not allowed to look inside it.', crop: part, act: async t => { await typeFolder(t, 'Default folder', '/root/'); await pinMenu(t) } },
        { id: 'General-Folder-Failed', title: 'Folders not listed', when: 'dominusd could not list the folder, so the menu and a banner both say so.', replies: { 'GET /v1/folders/inside': fail(500, 'Something went wrong') }, act: async t => { await folder(t, 'Default folder').click(); await pinMenu(t) } },
        { id: 'General-Refused', title: 'Setting refused', when: 'You typed a folder that does not start with / or ~/. The old one comes back.', replies: { 'PATCH /v1/settings': fail(422, 'Not a value for general.folder.', [{ field: 'general.folder', message: 'Not a value for general.folder.' }]) }, act: async t => { await folder(t, 'Default folder').click(); await folder(t, 'Default folder').fill('projects'); await folder(t, 'Default folder').press('Escape'); await t.page.evaluate(() => document.activeElement.blur()) } },
        toastBoard('General-NotSaved', 'Setting not saved', 'The settings file holds broken JSON, so dominusd cannot save a change.', { replies: { 'PATCH /v1/settings': fail(500, 'Something went wrong') }, act: async t => { await t.page.getByRole('switch', { name: 'Show in the system tray' }).click() } }),
      ],
    },
    {
      id: 'reset', title: 'Reset every setting', about: 'The last row of General puts every setting back to its default. It keeps your instructions and your rules in Automations.',
      code: ['screens/settings.tsx', '../../../backend/settings/settings.ts'],
      boards: [
        { id: 'Reset-Ask', title: 'Reset all question', when: 'You click Reset all settings.', act: async t => { await t.button('Reset all settings').click() } },
        { id: 'Reset-Done', title: 'Every setting reset', when: 'You said yes. Every control shows its default again, with no message.', size: [1440, 1023], world: w => { w.setting('general.homePage', 'hub'); w.setting('sandbox.agents', 'all'); w.setting('general.codeColors', 'nord') }, act: async t => { for (const [k, v] of [['general.homePage', 'board'], ['general.folder', ''], ['sandbox.agents', 'each'], ['general.codeColors', 'dominus']]) t.w.setting(k, v); t.reply('DELETE /v1/settings', ok(structuredClone(t.w.settings))); t.reply('GET /v1/settings', ok(structuredClone(t.w.settings))); await t.button('Reset all settings').click(); await t.button('Reset all', { exact: true }).click() } },
        toastBoard('Reset-Refused', 'Reset failed', 'dominusd could not write the settings file.', { replies: { 'DELETE /v1/settings': fail(500, 'Something went wrong') }, act: async t => { await t.button('Reset all settings').click(); await t.button('Reset all', { exact: true }).click() } }),
      ],
    },
    {
      id: 'finding', title: 'Find a setting', about: 'The box over the section list looks through every setting by its name, its description and its key. The group names fold their sections.',
      code: ['screens/settings.tsx'],
      boards: [
        { id: 'Search', title: 'Search with results', when: 'You type a word. Each result says which section it is from and can be changed right here.', act: async t => { await label(t, 'Filter settings').fill('sandbox') } },
        { id: 'Search-None', title: 'Search with no results', when: 'No setting has that word in it.', act: async t => { await label(t, 'Filter settings').fill('font size') } },
        { id: 'Folded', title: 'Groups folded', when: 'You click App and Monitors in the list to fold them.', clip: 'aside.side', pad: 0, act: async t => { await t.page.getByRole('button', { name: 'App', exact: false }).filter({ hasText: /^App$/ }).click(); await t.page.locator('.setting-group').filter({ hasText: /^Monitors$/ }).click(); await t.page.setViewportSize({ width: 1440, height: 560 }) } },
        { id: 'Narrow', title: 'Smallest window', when: 'The window is at its smallest size, 960 by 600. Radio buttons that no longer fit go under each other.', size: [960, 600], hash: at('editor') },
      ],
    },
    {
      id: 'unread', title: 'Settings that cannot be read', about: 'Settings waits for dominusd to send the file. Until then there is nothing to show.',
      code: ['screens/settings.tsx', 'api.ts'],
      boards: [
        { id: 'Reading', title: 'Reading settings', when: 'Settings is open and the first answer has not come yet.', replies: { 'GET /v1/settings': PENDING } },
        { id: 'Unread', title: 'Settings not read', when: 'dominusd answers with an error, so the page stays empty.', replies: { 'GET /v1/settings': fail(500, 'Something went wrong') } },
      ],
    },
    {
      id: 'editor', title: 'Editor', about: 'Which editor the Editor buttons open a repo or a file in.',
      code: ['screens/settings.tsx', '../../../backend/settings/editor.ts'],
      boards: [
        whole('Editor', 'editor', 900, { title: 'Editor', when: 'You open Settings and click Editor.' }),
        { id: 'Editor-Menu', title: 'Editor menu open', when: 'You open the list of editors.', crop: part, hash: at('editor'), act: async t => { await label(t, 'Editor').last().click() } },
        { id: 'Editor-Other', title: 'Another editor', when: 'You picked other and typed the command that starts your editor.', clip: main, pad: 0, hash: at('editor'), size: [1440, 420], world: w => { w.setting('editor.app', 'other'); w.setting('editor.command', 'hx --vsplit'); w.setting('editor.window', 'new') } },
      ],
    },
    {
      id: 'terminal', title: 'Terminal', about: 'Which terminal Show in opens an agent in.', hash: at('terminal'),
      code: ['screens/settings.tsx', 'screens/folderfield.tsx', '../../../backend/settings/apps.ts'],
      world: w => { w.setting('terminal.installer', '/usr/bin/konsole') },
      boards: [
        whole('Terminal', 'terminal', 900, { title: 'Terminal', when: 'You open Settings and click Terminal. Install found the terminal it ran in.' }),
        { id: 'Terminal-Other', title: 'Another terminal', when: 'You picked other, set its path and the arguments it needs.', clip: main, pad: 0, size: [1440, 460], world: w => { w.setting('terminal.app', 'other'); w.setting('terminal.path', '/usr/bin/gnome-terminal'); w.setting('terminal.args', '--') } },
        { id: 'Terminal-NoInstaller', title: 'No terminal found by install', when: 'Install ran over ssh, so it could not tell which terminal you use.', clip: setting('terminal.installer'), world: w => { w.setting('terminal.installer', '') } },
        { id: 'Terminal-Program', title: 'Picking a program', when: 'You click Other terminal and type a folder. It lists only programs and folders.', act: async t => { await folder(t, 'Other terminal').click(); await folder(t, 'Other terminal').fill('/usr/bin/'); await pinMenu(t) } },
        { id: 'Terminal-Program-None', title: 'No program with that name', when: 'No program or folder there has what you typed in its name.', crop: part, act: async t => { await typeFolder(t, 'Other terminal', '/usr/bin/tilix'); await pinMenu(t) } },
        { id: 'Terminal-Program-Empty', title: 'Folder with no programs', when: 'You went into a folder that holds no program and no folder.', crop: part, act: async t => { await typeFolder(t, 'Other terminal', '/home/dev/projects/notes/'); await pinMenu(t) } },
        { id: 'Terminal-Missing', title: 'Program that does not exist', when: 'The path you typed is not on this computer, so it is not saved.', replies: { 'PATCH /v1/settings': fail(422, "/usr/bin/konsol doesn’t exist", [{ field: 'terminal.path', message: "/usr/bin/konsol doesn’t exist" }]) }, act: async t => { await folder(t, 'Other terminal').click(); await folder(t, 'Other terminal').fill('/usr/bin/konsol'); await folder(t, 'Other terminal').press('Escape'); await t.page.evaluate(() => document.activeElement.blur()) } },
        toastBoard('Terminal-NotFile', 'Folder instead of a program', 'You left the field with a folder in it.', { replies: refuse("/usr/bin isn’t a program"), act: t => saveFolder(t, 'Other terminal', '/usr/bin') }),
        toastBoard('Terminal-NotExecutable', 'File that cannot run', 'The file you typed is there, but it is not a program you can run.', { replies: refuse("/usr/share/applications/kitty.desktop isn’t executable"), act: t => saveFolder(t, 'Other terminal', '/usr/share/applications/kitty.desktop') }),
      ],
    },
    {
      id: 'agents', title: 'Agents', about: 'How the app shows the agents you start, when it asks before it stops one, and the instructions every agent gets.', hash: at('hub'),
      code: ['screens/settings.tsx', '../../../backend/settings/prompts.ts'],
      boards: [
        whole('Agents', 'hub', 1076, { title: 'Agents', when: 'You open Settings and click Agents.' }),
        { id: 'Agents-Limit', title: 'Agents per group limited', when: 'Limit agents shown per group is on, so the number for it shows under it.', crop: [470, 32, 970, 372], world: w => { w.setting('hub.limitGroups', true); w.setting('hub.groupMax', 5) } },
        { id: 'Agents-NotNumber', title: 'Number refused', when: 'You typed something that is not a number. The old one comes back.', world: w => { w.setting('hub.limitGroups', true) }, act: async t => { await label(t, 'Most agents per group').fill('five'); await label(t, 'Most agents per group').press('Enter'); await t.page.evaluate(() => document.activeElement.blur()) } },
        toastBoard('Agents-OutOfRange', 'Number out of range', 'You typed a number that is too high. The old one comes back.', { world: w => { w.setting('hub.limitGroups', true) }, replies: refuse('Not a value for hub.groupMax.'), act: async t => { await label(t, 'Most agents per group').fill('500'); await label(t, 'Most agents per group').press('Enter') } }),
      ],
    },
    {
      id: 'dictation', title: 'Dictation', about: 'Speaking into the boxes where you start or message an agent. It runs on this computer and needs a speech model first.', hash: at('dictation'),
      code: ['screens/settings.tsx', 'screens/speechmodel.tsx', 'screens/replacements.tsx', '../../../backend/services/dictation/model.ts'],
      world: w => { w.setting('dictation.on', true); w.replies['GET /v1/dictation'] = dictation(true) },
      boards: [
        { id: 'Dictation-Off', title: 'Dictation off', when: 'You open Dictation for the first time. The download waits until dictation is on.', world: w => { w.setting('dictation.on', false); w.replies['GET /v1/dictation'] = dictation(false) } },
        whole('Dictation', 'dictation', 955, { title: 'Dictation on, with replacements', when: 'Dictation and Replace misheard words are on, and the speech model is installed.', world: w => { w.setting('dictation.replaceWords', true); w.replies['GET /v1/dictation'] = dictation(true, 'ready', 100) } }),
        { id: 'Model-Missing', title: 'Speech model not installed', when: 'Dictation is on and the model is not on this computer yet.', clip: fact('speech-model') },
        { id: 'Model-Downloading', title: 'Speech model downloading', when: 'You clicked Download.', clip: fact('speech-model'), replies: { 'GET /v1/dictation': dictation(true, 'downloading', 42) } },
        { id: 'Model-Unpacking', title: 'Speech model unpacking', when: 'The download is done and its files are being unpacked.', clip: fact('speech-model'), replies: { 'GET /v1/dictation': dictation(true, 'unpacking', 100) } },
        { id: 'Model-Ready', title: 'Speech model installed', when: 'The model is on this computer and dictation can be used.', clip: fact('speech-model'), replies: { 'GET /v1/dictation': dictation(true, 'ready', 100) } },
        { id: 'Model-Failed', title: 'Speech model not installed: failed', when: 'The download stopped on an error. Try again starts it over.', clip: fact('speech-model'), replies: { 'GET /v1/dictation': dictation(true, 'failed', 0, 'the download answered 503') } },
        toastBoard('Model-Refused', 'Download refused', 'Dictation was turned off in another window just before you clicked Download.', { replies: { 'POST /v1/dictation/model': fail(409, 'Dictation is off in Settings › Dictation.') }, act: async t => { await t.button('Download').click() } }),
        { id: 'Words-Empty', title: 'No replacements', when: 'You removed every pair from the list.', clip: '.replacements', world: w => { replacements(w); w.setting('dictation.words', []) } },
        { id: 'Words-Adding', title: 'New replacement typed', when: 'You typed what it hears and what to write instead, so Add can be clicked.', clip: '.replacements', world: replacements, act: async t => { await label(t, 'When it hears').fill('kube control'); await label(t, 'Write').fill('kubectl') } },
        { id: 'Words-Bad', title: 'Replacement with a comma', when: 'A word has = or a comma in it, so it cannot be added.', clip: '.replacements', world: w => { w.setting('dictation.replaceWords', true); w.setting('dictation.words', ['work tree=worktree', 'git hub=GitHub', 'post gres=Postgres']) }, act: async t => { await label(t, 'When it hears').fill('yes, please'); await label(t, 'Write').fill('yes') } },
      ],
    },
    {
      id: 'forges', title: 'GitHub and GitLab', about: 'Which hosts Dominus reads PRs and pipelines from, how often, and whether the gh and glab tools are logged in to them.', hash: at('github'),
      code: ['screens/settings.tsx', 'screens/logins.tsx', '../../../backend/services/logins.ts'],
      boards: [
        whole('GitHub', 'github', 900, { title: 'GitHub with two hosts', when: 'You read PRs from github.com and from a GitHub Enterprise host, and gh is logged in to both.', world: w => { w.setting('monitors.githubHosts', ['github.com', 'github.acme.dev']); w.replies['GET /v1/logins'] = logins(login('gh', 'github.com'), login('gh', 'github.acme.dev')) } }),
        whole('GitLab', 'gitlab', 900, { title: 'GitLab', when: 'Reading GitLab is on, for one host of your own.', world: w => { w.replies['GET /v1/logins'] = logins(login('gh', 'github.com'), login('glab', 'gitlab.acme.dev', { source: 'file' })) } }),
        { id: 'GitLab-Off', title: 'GitLab off', when: 'Reading GitLab is off, which is how a new install starts. Its hosts and its login are hidden.', hash: at('gitlab'), clip: main, pad: 0, size: [1440, 420], world: w => { w.setting('monitors.gitlab', false) } },
        { id: 'Host-Adding', title: 'Adding a host', when: 'You click Add and type a host. Enter adds it.', clip: setting('monitors.githubHosts'), act: async t => { await t.button('Add a host').click(); await label(t, 'New GitHub hosts').fill('github.acme.dev') } },
        { id: 'Host-None', title: 'No host left', when: 'You removed every host, so there is no login to check.', clip: main, pad: 0, size: [1440, 540], world: w => { w.setting('monitors.githubHosts', []); w.replies['GET /v1/logins'] = logins() } },
        { id: 'Host-Refused', title: 'Host refused', when: 'What you typed is not a host name. It stays in the box so you can fix it.', replies: { 'PATCH /v1/settings': fail(422, 'Not a value for monitors.githubHosts.') }, act: async t => { await t.button('Add a host').click(); await label(t, 'New GitHub hosts').fill('github_acme'); await label(t, 'New GitHub hosts').press('Enter') } },
      ],
    },
    {
      id: 'logins', title: 'Login states', about: 'The login row in GitHub and GitLab. Dominus uses the login that gh and glab already have and checks it every ten minutes.', hash: at('github'),
      code: ['screens/logins.tsx', 'screens/termpanel.tsx', '../../../backend/services/logins.ts', '../../../backend/daemon/logins.ts'],
      boards: [
        { id: 'Login-Run', title: 'Logging in', when: 'You click Log in. gh runs in the terminal panel, and the login is checked again when it ends.', world: w => { w.replies['GET /v1/logins'] = logins(login('gh', 'github.com', { state: 'out', account: '', source: null, err: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' })); w.pty = ({ argv }) => (argv?.[0] === 'gh' ? '\x1b[0;32m?\x1b[0m \x1b[1mWhat is your preferred protocol for Git operations on this host?\x1b[0m  \x1b[2m[Use arrows to move, type to filter]\x1b[0m\r\n\x1b[0;36m> HTTPS\x1b[0m\r\n  SSH' : '') }, act: async t => { await t.button('Log in').click(); await t.settle(500) } },
        { id: 'Login-Reading', title: 'Reading logins', when: 'You open GitHub and the first answer has not come yet.', clip: fact('gh-login'), replies: { 'GET /v1/logins': PENDING } },
        { id: 'Login-Unread', title: 'Logins not read', when: 'dominusd answers with an error, so the login row stays as it was before the first answer.', replies: { 'GET /v1/logins': fail(500, 'Something went wrong') } },
        loginBoard('Login-In', 'Logged in', 'gh is logged in and its token is in the system keyring.', login('gh', 'github.com')),
        loginBoard('Login-In-File', 'Logged in, token in a file', 'glab is logged in and keeps its token in its own config file.', login('glab', 'gitlab.acme.dev', { source: 'file' })),
        loginBoard('Login-In-NoName', 'Logged in, no name', 'glab says that the login works but not whose it is.', login('glab', 'gitlab.acme.dev', { account: '', source: null })),
        loginBoard('Login-Checking', 'Checking a login', 'The host was just added, or you clicked Re-check.', login('gh', 'github.com', { state: 'checking', account: '', source: null })),
        loginBoard('Login-Out', 'Not logged in', 'gh has no login for this host.', login('gh', 'github.com', { state: 'out', account: '', source: null, err: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' })),
        loginBoard('Login-Refused', 'Login refused', 'The host turned down the token that gh holds, on an Enterprise host that needs its own login.', login('gh', 'github.acme.dev', { state: 'out', err: 'Failed to log in to github.acme.dev account dev (keyring)' })),
        loginBoard('Login-Scopes', 'Scopes missing', 'gh is logged in, but its token cannot read your organization.', login('gh', 'github.com', { missingScopes: ['read:org'] })),
        loginBoard('Login-NoCli', 'glab not installed', 'The tool for this host is not on this computer.', login('glab', 'gitlab.acme.dev', { state: 'missing', account: '', source: null })),
        loginBoard('Login-Env', 'Token from the environment', 'A token is exported in your shell profile, and it wins over the login.', login('gh', 'github.com', { source: 'env', envVar: 'GH_TOKEN' })),
        loginBoard('Login-Env-Refused', 'Exported token refused', 'A token is exported in your shell profile and the host turns it down. There is no Log in until you unset it.', login('gh', 'github.com', { state: 'out', source: 'env', envVar: 'GH_TOKEN', err: 'Failed to log in to github.com account dev (GH_TOKEN)' })),
        loginBoard('Login-Failed', 'Login not checked', 'gh did not answer in time.', login('gh', 'github.com', { state: 'failed', account: '', source: null, err: 'no answer in 20 s' })),
        { id: 'Login-Rechecked', title: 'Checked again: logged in', when: 'You clicked Re-check and the login still works.', replies: { 'POST /v1/logins/check': ok({ isOk: true, message: 'gh is logged in to github.com as dev.' }) }, act: async t => { await t.button('Check again').click() } },
        rechecked('Login-Rechecked-NoName', 'Checked again: no name', 'The login works, but the tool does not say whose it is.', true, 'glab is logged in to gitlab.acme.dev.'),
        rechecked('Login-Rechecked-Out', 'Checked again: not logged in', 'The host turned the login down.', false, "gh isn’t logged in to github.com."),
        rechecked('Login-Rechecked-NoCli', 'Checked again: not installed', 'The tool is not on this computer any more.', false, "gh isn’t installed."),
        rechecked('Login-Rechecked-Failed', 'Checked again: no answer', 'The tool did not answer in time.', false, "Couldn’t check gh on github.com: no answer in 20 s"),
        toastBoard('Login-Link-Failed', 'Link not opened', 'You clicked Install glab and this computer could not open the page.', { hash: at('gitlab'), world: w => { w.replies['GET /v1/logins'] = logins(login('glab', 'gitlab.acme.dev', { state: 'missing', account: '', source: null })); w.open.url = 'Failed to open: no application is registered' }, act: async t => { await t.button('Install glab').click() } }),
      ],
    },
    {
      id: 'jira', title: 'Jira', about: 'Where Tickets reads your sprint board from: the login, the board, the team and the values a new ticket starts with.', hash: at('jira'),
      code: ['screens/settings.tsx', 'screens/jira.tsx', 'screens/boardpicker.tsx', 'screens/choicepick.tsx', '../../../backend/daemon/tickets.ts'],
      boards: [
        whole('Jira', 'jira', 1000, { title: 'Jira set up', when: 'Jira accepted the login, you picked a board, and the token is in the system keyring.', world: w => { w.setting('jira.teamId', '36885b3c-1bf0-4f85-a357-c5b858c31de4'); w.setting('jira.fieldDefaults', ['customfield_10050=2']) } }),
        { id: 'Jira-Empty', title: 'Jira not set up', when: 'Nothing is saved yet, and no board is chosen. The teams and the fields cannot be listed until there is a login.', size: [1440, 1010], world: w => { jira(NO_JIRA)(w); noBoard(w); w.replies['GET /v1/tickets/boards'] = fail(409, NO_LOGIN); w.replies['GET /v1/tickets/fields'] = fail(409, 'set up the Jira login and board in Tickets first') } },
        { id: 'Jira-Filled', title: 'Login typed', when: 'You typed the site, the email and the token. Check and save can be clicked.', clip: jiraForm, world: jira(NO_JIRA), act: fillJira },
        { id: 'Jira-Checking', title: 'Checking with Jira', when: 'You clicked Check and save, and Jira has not answered yet.', clip: jiraForm, world: jira(NO_JIRA), replies: { 'PUT /v1/jira': PENDING }, act: async t => { await fillJira(t); await check(t) } },
        { id: 'Jira-Saved', title: 'Login accepted', when: 'Jira answered with your name, and the token went to the system keyring.', world: jira(NO_JIRA), act: async t => { await fillJira(t); t.reply('PUT /v1/jira', ok({ ...jiraLogin(), name: 'Dev Moss' })); t.reply('GET /v1/jira', ok(jiraLogin())); await check(t) } },
        toastBoard('Jira-Saved-Part', 'Saved without a check', 'You saved only the site and the email. Jira is asked once there is a token too.', { world: jira(NO_JIRA), act: async t => { const now = jiraLogin({ isTokenSet: false, store: 'none' }); await label(t, 'Jira site').fill(now.site); await label(t, 'Jira email').fill(now.email); t.reply('PUT /v1/jira', ok({ ...now, name: null })); t.reply('GET /v1/jira', ok(now)); await check(t) } }),
        { id: 'Jira-Refused', title: 'Login refused', when: 'Jira turned the login down. Nothing is saved and what you typed stays.', world: jira(NO_JIRA), replies: { 'PUT /v1/jira': fail(409, "Jira didn’t accept these, so nothing was saved: HTTP 401 on /ex/jira/4f1c2a7e/rest/api/3/myself") }, act: async t => { await fillJira(t); await check(t) } },
        jiraToast('Jira-NoAnswer', 'Jira did not answer', 'Jira took longer than ten seconds.', "Jira didn’t accept these, so nothing was saved: Jira didn’t answer on /_edge/tenant_info: timed out after 10 s"),
        jiraToast('Jira-NotASite', 'Not a Jira site', 'The site answered, but it is not a Jira Cloud site.', "Jira didn’t accept these, so nothing was saved: No cloud id from https://acme.atlassian.net/_edge/tenant_info"),
        jiraToast('Jira-Limited', 'Jira is busy', 'Jira asked Dominus to slow down.', "Jira didn’t accept these, so nothing was saved: HTTP 429"),
        jiraToast('Jira-Invalid', 'Value that cannot be kept', 'The email you typed has both kinds of quote in it.', "JIRA_EMAIL can’t hold both kinds of quote"),
        { id: 'Jira-Scopes', title: 'Scopes for the token', when: 'You open the list of scopes under the form.', clip: jiraForm, act: async t => { await t.page.getByText('The scopes to tick on the token').click() } },
        { id: 'Jira-Clear', title: 'Clear the token question', when: 'You click Clear next to the token.', act: async t => { await t.button('Clear').nth(2).click() } },
        clearAsk('Jira-Clear-Site', 'Clear the site question', 'You click Clear next to the site.', 0),
        clearAsk('Jira-Clear-Email', 'Clear the email question', 'You click Clear next to the email.', 1),
        { id: 'Jira-Cleared', title: 'Token cleared', when: 'You said yes. Tickets stops reading the board until there is a token again.', act: async t => { const gone = jiraLogin({ isTokenSet: false, store: 'none' }); t.reply('PUT /v1/jira', ok({ ...gone, name: null })); await t.button('Clear').nth(2).click(); t.reply('GET /v1/jira', ok(gone)); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Clear' }).click() } },
        cleared('Jira-Cleared-Site', 'Site cleared', 'You said yes to clearing the site.', 0, { site: '' }),
        cleared('Jira-Cleared-Email', 'Email cleared', 'You said yes to clearing the email.', 1, { email: '' }),
        { id: 'Jira-Env', title: 'Login from the environment', when: 'Every value is exported in your shell, so it cannot be changed here.', clip: jiraForm, world: jira({ fromEnv: ['site', 'email', 'token', 'kind'], store: 'env' }) },
        { id: 'Jira-Env-Part', title: 'Token from the environment', when: 'Only the token is exported in your shell. The site and the email can still be changed.', clip: jiraForm, world: jira({ fromEnv: ['token'], store: 'env' }) },
        { id: 'Jira-Unread', title: 'Jira login not read', when: 'dominusd answers with an error, so the form is missing.', replies: { 'GET /v1/jira': fail(500, 'Something went wrong') } },
      ],
    },
    {
      id: 'jira-store', title: 'Where the Jira token is kept', about: 'The token goes to your system keyring. When it is in a plain file, the form says so.', hash: at('jira'),
      code: ['screens/jira.tsx', '../../../backend/settings/env.ts'],
      boards: [
        { id: 'Store-File', title: 'Token in a file', when: 'The token was written in the file by hand, and this computer has a keyring it can move to.', world: jira({ store: 'file' }) },
        { id: 'Store-File-Only', title: 'Token in a file, no keyring', when: 'This computer has no keyring that Dominus can use.', clip: jiraForm, world: jira({ store: 'file', hasKeyring: false, kind: 'classic' }) },
        { id: 'Store-Moved', title: 'Token moved', when: 'You clicked Move to keyring and the keyring took it.', world: jira({ store: 'file' }), act: async t => { t.reply('POST /v1/jira/keyring', ok(jiraLogin())); t.reply('GET /v1/jira', ok(jiraLogin())); await t.button('Move to keyring').click() } },
        moveToast('Store-Locked', 'Keyring did not take it', 'The keyring is locked, so the token stays in the file.', "The system keyring didn’t take the token, so it stays in .env. Unlock the keyring and try again."),
        moveToast('Store-NoKeyring', 'Keyring not reached', 'The keyring tool was removed after this page opened.', 'No system keyring can be reached, so the token stays in .env.'),
        moveToast('Store-NoToken', 'No token to move', 'The token was taken out of the file after this page opened.', 'No token is kept in .env to move.'),
      ],
    },
    {
      id: 'jira-board', title: 'Board, team and field defaults', about: 'What Tickets shows and what a new ticket starts with. The lists come from Jira.', hash: at('jira'),
      code: ['screens/boardpicker.tsx', 'screens/choicepick.tsx', 'screens/choices.ts'],
      boards: [
        { id: 'Board-Pick', title: 'Picking a board', when: 'You click Choose a board.', act: pickBoard },
        { id: 'Board-NoName', title: 'Board without a name', when: 'Only the number of the board is saved, as an older version did.', clip: fact('board'), world: w => { w.setting('jira.boardName', '') } },
        { id: 'Team-Menu', title: 'Team menu open', when: 'You open Team. It lists the teams that tickets in the project have.', crop: [470, 520, 970, 400], size: [1440, 1000], act: async t => { await label(t, 'Team').click() } },
        team('Team-Reading', 'Reading the team', 'A team is saved and Jira has not sent the list yet.', (f, w) => { w.setting('jira.teamId', f.teams[0].id) }, { replies: { 'GET /v1/tickets/fields': PENDING } }),
        team('Team-Unknown', 'Team that is gone', 'The saved team is not in the list that Jira sends.', (_, w) => { w.setting('jira.teamId', 'b51e0c9a-1f7e-4c59-8d7a-6f1f2a3b4c5d') }),
        team('Team-None', 'No team in use', 'No ticket in the project has a team.', f => { f.teams = [] }),
        team('Team-NoField', 'No Team field', 'Tickets in this project have no Team field.', f => { f.teams = []; f.types[0].fields = f.types[0].fields.filter(x => x.kind !== 'team') }),
        team('Team-Failed', 'Teams not listed', 'Jira sent the fields but turned down the search for teams.', f => { f.teams = []; f.teamsErr = 'HTTP 403 on /ex/jira/4f1c2a7e/rest/api/3/search/jql' }),
        { id: 'Fields-Add', title: 'Adding a field default', when: 'You open Add a field and see the list fields of your project that have no default.', crop: [470, 520, 970, 480], size: [1440, 1000], act: async t => { await t.page.getByRole('combobox', { name: 'Add a field' }).scrollIntoViewIfNeeded(); await t.page.getByRole('combobox', { name: 'Add a field' }).click() } },
        { id: 'Fields-Added', title: 'Field default added', when: 'You added Work type and picked a value for it.', clip: setting('jira.fieldDefaults'), size: [1440, 1000], world: w => { w.setting('jira.fieldDefaults', ['customfield_10050=2', 'customfield_10061=1']) } },
        { id: 'Fields-Reading', title: 'Reading the fields', when: 'Jira has not sent the fields yet.', clip: setting('jira.fieldDefaults'), size: [1440, 1000], replies: { 'GET /v1/tickets/fields': PENDING } },
        { id: 'Fields-None', title: 'No list fields', when: 'The project has no field with a list of values.', clip: setting('jira.fieldDefaults'), size: [1440, 1000], world: w => { const f = FIELDS(); f.types[0].fields = f.types[0].fields.filter(x => x.kind === 'team'); w.replies['GET /v1/tickets/fields'] = ok(f) } },
        { id: 'Fields-Failed', title: 'Teams and fields not listed', when: 'Jira could not be reached, so the lists say why.', size: [1440, 1030], replies: { 'GET /v1/tickets/fields': fail(409, "Couldn’t reach Jira.") } },
      ],
    },
  ],
}
