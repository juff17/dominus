import { ok, fail, PENDING } from '../world.mjs'
import { at, pinMenu, promptRow, prompts, refuse, rowOf, setting, toastBoard, whole, world } from './settings-data.mjs'

const label = (t, name) => t.page.getByLabel(name, { exact: true })
const box = (t, name) => t.page.getByRole('textbox', { name })
const plain = (name, value) => ({ name, value, isSecret: false })
const secret = name => ({ name, isSecret: true })
const QA = { id: '3f9a1c20b7de', name: 'QA', instructions: 'Use the test card 4242 4242 4242 4242. The shop resets every night at 02:00.', variables: [plain('URL', 'https://qa.acme.dev'), plain('USERNAME', 'tester@acme.dev'), secret('PASSWORD')] }
const STAGING = { id: '81b04ce2aa13', name: 'Staging', instructions: '', variables: [plain('URL', 'https://staging.acme.dev'), plain('USERNAME', 'qa-bot'), secret('PASSWORD'), secret('API_TOKEN')] }
const LOCAL = { id: 'c27d5580f1e4', name: 'Local', instructions: 'Start the app with npm run dev first.', variables: [plain('URL', 'http://localhost:3000')] }
const envs = (list, o = {}) => ok({ environments: list, store: 'keyring', hasKeyring: true, ...o })
const THREE = [QA, STAGING, LOCAL]
const panel = '[data-testid=environments]'
const form = '.envs-form'
const refused = message => fail(422, message, [{ field: 'variables[1]', message }])
const save = t => t.button('Save', { exact: true }).click()
const newEnv = async (t, name, vars) => {
  await t.button('Add an environment').click()
  await label(t, 'Nickname').fill(name)
  for (const [i, [k, v]] of vars.entries()) {
    if (i) await t.button('Add a variable').click()
    await label(t, 'Variable name').nth(i).fill(k)
    await label(t, `Value of ${k}`).fill(v)
  }
}
const OWN = 'Run the checkout tests before you commit.\nKeep commit messages under 20 words.'
const skill = (w, key, value, more) => { const r = rowOf(w, key); r.value = value; r.choices = [...r.choices, ...more] }
const MINE = [{ value: 'acme-ticket', label: 'acme-ticket' }, { value: 'team:ship-ticket', label: 'team:ship-ticket' }]

const part = [470, 32, 970, 560]
const menu = (id, title, when, name, o = {}) => ({ id, title, when, crop: part, act: async t => { await label(t, name).first().click() }, ...o })
const envToast = (id, title, when, message, vars, name = 'Demo') => toastBoard(id, title, when, { replies: { 'POST /v1/environments': refused(message) }, act: async t => { await newEnv(t, name, vars); await save(t) } })
const skillAsk = (id, title, when, key, own, n) => ({ id, title, when, clip: '[role=alertdialog]', world: w => skill(w, key, own, MINE), act: async t => { await label(t, 'Skill').nth(n).selectOption('acme-ticket') } })
const URL_VAR = ['URL', 'https://demo.acme.dev']

export default {
  id: 'settings-agents', name: 'Settings: agents and monitors', prefix: 'SetAg',
  hash: at('newAgent'), world,
  sections: [
    {
      id: 'agents', title: 'New agent, Todo and Tickets', about: 'What each kind of agent starts with: its model, how it may work, its branch and the instructions you add.',
      code: ['screens/settings.tsx', '../../../backend/settings/catalog.ts'],
      boards: [
        whole('NewAgent', 'newAgent', 1130, { title: 'New agent', when: 'You open Settings and click New agent.' }),
        whole('Todo', 'todo', 1190, { title: 'Todo', when: 'You open Settings and click Todo.' }),
        whole('Tickets', 'tickets', 2480, { title: 'Tickets', when: 'You open Settings and click Tickets. The worker, the reviewer, the tester and the writer each have their own part.' }),
        menu('Model-Menu', 'Model menu open', 'You open a model setting.', 'Model'),
        menu('Mode-Menu', 'Permission mode menu open', 'You open a permission mode setting.', 'Permission mode'),
        menu('Effort-Menu', 'Effort menu open', 'You open an effort setting.', 'Effort'),
        menu('Recent-Menu', 'Number menu open', 'A number with few choices is a list too, such as how many recent folders show.', 'Recent folders shown', { crop: [470, 620, 970, 510], size: [1440, 1130] }),
        { id: 'NewAgent-Changed', title: 'New agent changed', when: 'You gave new agents another model and mode, the sandbox, and a pull request at the end.', clip: 'main.main', pad: 0, size: [1440, 1130], world: w => { w.setting('newAgent.task.model', 'sonnet'); w.setting('newAgent.task.mode', 'plan'); w.setting('newAgent.task.effort', 'high'); w.setting('newAgent.task.branch', 'current'); w.setting('newAgent.task.merge', 'pr'); w.setting('newAgent.task.sandbox', true); w.setting('worktree.fetch', false); w.setting('newAgent.recent', 5); w.setting('newAgent.rankBy', 'recent'); w.setting('newAgent.gitOnly', false) } },
        { id: 'Narrow', title: 'Smallest window', when: 'The window is at its smallest size, 960 by 600.', size: [960, 600], act: async t => { await t.page.locator(setting('newAgent.task.merge')).scrollIntoViewIfNeeded() } },
      ],
    },
    {
      id: 'skills', title: 'Your own skill', about: 'A ticket agent can run a skill of yours in place of the one that comes with Dominus.', hash: at('tickets'),
      code: ['screens/settings.tsx', '../../../backend/settings/rows.ts', '../../../backend/core/skills.ts'],
      boards: [
        { id: 'Skill-Ask', title: 'Own skill question', when: 'You picked your own skill for the ticket worker.', world: w => skill(w, 'tickets.handoff.skill', 'dominus:ticket-work', MINE), act: async t => { await label(t, 'Skill').first().selectOption('acme-ticket') } },
        skillAsk('Skill-Ask-Reviewer', 'Own skill question: reviewer', 'You picked your own skill for the reviewer.', 'tickets.review.skill', 'dominus:review', 1),
        skillAsk('Skill-Ask-Tester', 'Own skill question: tester', 'You picked your own skill for the tester.', 'tickets.test.skill', 'dominus:test', 2),
        skillAsk('Skill-Ask-Writer', 'Own skill question: writer', 'You picked your own skill for the ticket writer.', 'tickets.write.skill', 'dominus:ticket-write', 3),
        { id: 'Skill-Menu', title: 'Skill menu open', when: 'You open Skill. Your own skills and those of your plugins come after the one from Dominus.', size: [1440, 1500], crop: [470, 900, 970, 400], world: w => skill(w, 'tickets.handoff.skill', 'dominus:ticket-work', MINE), act: async t => { await label(t, 'Skill').first().click() } },
        { id: 'Skill-Own', title: 'Own skill in use', when: 'You said yes, so the worker runs your skill.', size: [1440, 1500], clip: setting('tickets.handoff.skill'), world: w => skill(w, 'tickets.handoff.skill', 'acme-ticket', MINE) },
        { id: 'Skill-Gone', title: 'Skill not installed', when: 'The skill you picked earlier is no longer on this computer.', world: w => skill(w, 'tickets.handoff.skill', 'acme-ticket', [{ value: 'acme-ticket', label: 'acme-ticket (not installed)' }]), act: async t => { await t.page.locator(setting('tickets.handoff.skill')).evaluate(e => e.scrollIntoView({ block: 'center' })) } },
      ],
    },
    {
      id: 'prompts', title: 'Your instructions', about: 'Each kind of agent has a box for your own instructions. It saves when you click outside it, and Reset to default puts the first text back right away.', hash: at('newAgent'),
      code: ['screens/settings.tsx', '../../../backend/settings/prompts.ts'],
      boards: [
        { id: 'Prompt-Typing', title: 'Writing instructions', when: 'You click the box and type. Nothing is saved until you leave it.', act: async t => { const b = box(t, 'Your instructions text'); await b.click(); await b.fill(OWN) } },
        { id: 'Prompt-Saved', title: 'Instructions saved', when: 'Your text is in its own file, and you can put the default back.', clip: promptRow('task'), replies: { 'GET /v1/prompts': prompts({ task: OWN }) } },
        { id: 'Prompt-Refused', title: 'Instructions not saved', when: 'The file could not be written, so the old text comes back.', replies: { 'PUT /v1/prompts/*': fail(500, 'Something went wrong') }, act: async t => { const b = box(t, 'Your instructions text'); await b.fill(OWN); await b.blur() } },
        toastBoard('Prompt-Reset-Refused', 'Reset failed', 'The file with your instructions could not be removed.', { replies: { 'GET /v1/prompts': prompts({ task: OWN }), 'DELETE /v1/prompts/*': fail(500, 'Something went wrong') }, act: async t => { await t.button('Reset to default').click() } }),
        { id: 'Prompt-Unread', title: 'Instructions not read', when: 'dominusd answers with an error, so the box is empty and says it uses the default.', replies: { 'GET /v1/prompts': fail(500, 'Something went wrong') } },
        { id: 'Prompt-Long', title: 'Long instructions', when: 'The box grows with your text up to 14 lines, and then it scrolls.', clip: promptRow('task'), size: [1440, 1200], replies: { 'GET /v1/prompts': prompts({ task: Array.from({ length: 18 }, (_, i) => `${i + 1}. ${['Run the tests before you commit.', 'Keep each commit to one change.', 'Ask before you add a package.'][i % 3]}`).join('\n') }) } },
      ],
    },
    {
      id: 'environments', title: 'Environments', about: 'Where a tester can test, with the test account it uses there. Testers get an environment by name and never see its secrets in the chat.', hash: at('environments'),
      code: ['screens/environments.tsx', 'screens/environment-model.ts', '../../../backend/settings/environments.ts'],
      world: w => { w.replies['GET /v1/environments'] = envs(THREE) },
      boards: [
        whole('Env', 'environments', 900, { title: 'Environments', when: 'You open Settings and click Environments. The first one is open.' }),
        { id: 'Env-None', title: 'No environments yet', when: 'You have not added an environment.', replies: { 'GET /v1/environments': envs([]) } },
        { id: 'Env-Reading', title: 'Reading environments', when: 'The page is open and the first answer has not come yet.', clip: 'main.main', pad: 0, size: [1440, 260], replies: { 'GET /v1/environments': PENDING } },
        { id: 'Env-First', title: 'First environment', when: 'You click New environment with no other there. There is no list to search yet.', clip: panel, replies: { 'GET /v1/environments': envs([]) }, act: async t => { await t.button('Add an environment').click() } },
        { id: 'Env-New', title: 'New environment', when: 'You click New environment. Save waits for a nickname.', clip: panel, act: async t => { await t.button('Add an environment').click() } },
        { id: 'Env-New-Filled', title: 'New environment filled in', when: 'You named a variable PASSWORD, so it became a secret by itself.', clip: panel, act: async t => { await newEnv(t, 'Demo', [['URL', 'https://demo.acme.dev'], ['PASSWORD', 'a-test-password']]) } },
        { id: 'Env-Replace', title: 'Replacing a secret', when: 'You click Replace on a saved secret. Keep saved goes back to the old one.', clip: form, act: async t => { await t.button('Replace PASSWORD').click() } },
        { id: 'Env-No-Variables', title: 'No variables', when: 'You removed every variable, so only the button to add one is left.', clip: form, act: async t => { for (const n of ['URL', 'USERNAME', 'PASSWORD']) await t.button(`Remove ${n}`).click() } },
        { id: 'Env-Not-Secret', title: 'Secret turned off', when: 'You turned Secret off on a saved one. Its old value stays hidden, so the box is empty.', clip: form, act: async t => { await t.page.getByRole('switch', { name: 'PASSWORD is a secret' }).click() } },
        { id: 'Env-Find-None', title: 'No environment with that name', when: 'You typed a name in the find box that no environment has.', clip: panel, act: async t => { await label(t, 'Filter environments').fill('prod') } },
        { id: 'Env-Saving', title: 'Saving an environment', when: 'You clicked Save and the answer has not come yet.', clip: form, replies: { 'PUT /v1/environments/*': PENDING }, act: async t => { await label(t, 'Nickname').fill('QA europe'); await save(t) } },
        { id: 'Env-Saved', title: 'Environment saved', when: 'Its secrets are in your system keyring now.', act: async t => { const next = { ...QA, name: 'QA europe' }; t.reply('PUT /v1/environments/*', ok(next)); await label(t, 'Nickname').fill('QA europe'); t.reply('GET /v1/environments', envs([next, STAGING, LOCAL])); await save(t) } },
        { id: 'Env-Name-Taken', title: 'Name already taken', when: 'Another environment has that nickname. What you typed stays.', replies: { 'POST /v1/environments': refused('You already have an environment called Staging.') }, act: async t => { await newEnv(t, 'Staging', [['URL', 'https://staging.acme.dev']]); await save(t) } },
        { id: 'Env-Bad-Variable', title: 'Variable name refused', when: 'A variable has a name that a shell cannot use.', replies: { 'POST /v1/environments': refused("BASE-URL can’t be a variable’s name. Use letters, digits and _, starting with a letter or _.") }, act: async t => { await newEnv(t, 'Demo', [['BASE-URL', 'https://demo.acme.dev']]); await save(t) } },
        envToast('Env-No-Name-Variable', 'Variable with no name', 'You typed a value and left its name empty.', 'name must not be empty', [URL_VAR]),
        envToast('Env-Reserved', 'Reserved name', 'The name belongs to the system or to Dominus.', 'PATH is used by the system or by Dominus. Pick another name.', [URL_VAR, ['PATH', '/opt/bin']]),
        envToast('Env-Twice', 'Same name twice', 'Two variables have the same name.', 'USERNAME is there twice.', [['USERNAME', 'amy']]),
        envToast('Env-Too-Many-Variables', 'Too many variables', 'You added more than 50 variables.', 'An environment has at most 50 variables.', [URL_VAR]),
        envToast('Env-Too-Many', 'Too many environments', 'You already have 100 environments.', 'You can have at most 100 environments.', [URL_VAR]),
        envToast('Env-Short-Secret', 'Secret too short', 'A secret has fewer than four characters.', "PASSWORD needs at least 4 characters, or Dominus can’t hide it.", [URL_VAR, ['PASSWORD', 'abc']]),
        envToast('Env-Secret-Space', 'Space around a secret', 'You pasted a secret with a space at its end.', 'PASSWORD starts or ends with a space. Remove it.', [URL_VAR, ['PASSWORD', 'a-test-password ']]),
        envToast('Env-Secret-Quotes', 'Secret with every quote', 'A secret holds all three kinds of quote.', "PASSWORD can’t hold all three kinds of quote.", [URL_VAR, ['PASSWORD', 'a\'b"c`d']]),
        envToast('Env-Long-Value', 'Value too long', 'You pasted a value of more than 8192 characters.', 'CERT is too long: at most 8192 characters.', [['CERT', 'x'.repeat(8200)]]),
        toastBoard('Env-No-Value', 'Secret with no new value', 'You turned Secret off on a saved one and typed no value for it.', { replies: { 'PUT /v1/environments/*': refused('Give PASSWORD a value.') }, act: async t => { await t.page.getByRole('switch', { name: 'PASSWORD is a secret' }).click(); await save(t) } }),
        toastBoard('Env-Gone', 'Environment gone', 'It was deleted in another window just before you saved it.', { replies: { 'PUT /v1/environments/*': fail(404, 'That environment is gone.') }, act: async t => { await label(t, 'Nickname').fill('QA europe'); await save(t) } }),
        { id: 'Env-Delete', title: 'Delete question', when: 'You click Delete environment.', act: async t => { await t.button('Remove environment').click() } },
        { id: 'Env-Leave', title: 'Leaving without saving', when: 'You changed an environment and clicked another page.', act: async t => { await label(t, 'Nickname').fill('QA europe'); await t.nav('tickets') } },
        { id: 'Env-Open-Other', title: 'Opening another without saving', when: 'You changed an environment and clicked another one in the list.', clip: '[role=alertdialog]', act: async t => { await label(t, 'Nickname').fill('QA europe'); await t.button('Staging').click() } },
        { id: 'Env-File', title: 'Secrets in a file', when: 'This computer has no system keyring, so the note says where secrets are kept.', clip: `${panel} > .banner`, replies: { 'GET /v1/environments': envs(THREE, { store: 'file', hasKeyring: false }) } },
        { id: 'Env-File-Move', title: 'Some secrets still in a file', when: 'The computer has a keyring now, but some secrets were saved before it did.', clip: `${panel} > .banner`, replies: { 'GET /v1/environments': envs(THREE, { store: 'file' }) } },
        { id: 'Env-Unread', title: 'Environments not read', when: 'The file with your environments holds broken JSON.', replies: { 'GET /v1/environments': fail(500, 'Something went wrong') } },
        { id: 'Env-Narrow', title: 'Environments in a small window', when: 'The window is 960 wide, so the list goes over the form.', size: [960, 900] },
      ],
    },
    {
      id: 'monitors', title: 'Monitors, PRs and Pipelines', about: 'How monitors run and stop, what they watch on a PR, and which pipelines the Pipelines view shows.',
      code: ['screens/settings.tsx', '../../../backend/settings/catalog.ts'],
      boards: [
        whole('Monitors', 'monitors', 900, { title: 'Monitors', when: 'You open Settings and click Monitors.' }),
        whole('PRs', 'prs', 900, { title: 'PRs', when: 'You open Settings and click PRs.' }),
        { id: 'PRs-Changed', title: 'Watching changed', when: 'New monitors also ping you on every comment and stop after a day.', clip: 'main.main', pad: 0, hash: at('prs'), world: w => { w.setting('monitors.watch', ['comments', 'ping']); w.setting('monitors.until', '24h'); w.setting('prBabysit.notifyStage', true) } },
        whole('Pipelines', 'pipelines', 900, { title: 'Pipelines', when: 'You open Settings and click Pipelines. Two projects are listed on top of the ones with an open PR.', world: w => { w.setting('monitors.pipelines.projects', ['github.com/acme/api', 'gitlab.acme.dev/platform/billing']); w.setting('monitors.pipelines.show', ['mine', 'review', 'started', 'branches']) } }),
        { id: 'Pipelines-Default', title: 'No projects listed', when: 'No project is listed, finished pipelines stay for good, and agents may run manual jobs.', clip: 'main.main', pad: 0, hash: at('pipelines'), world: w => { w.setting('monitors.pipelines.keepMins', 0); w.setting('monitors.pipelines.runManual', true) } },
        toastBoard('Pipelines-Project', 'Project refused', 'A project needs its host first, so a short name is turned down.', { hash: at('pipelines'), replies: refuse('Not a value for monitors.pipelines.projects.'), act: async t => { await t.button('Add a project').click(); await label(t, 'New Projects').fill('acme/api'); await label(t, 'New Projects').press('Enter') } }),
      ],
    },
    {
      id: 'logs', title: 'Logs and Approvals', about: 'What the Logs screen may read and how its watchers behave, and how Approvals groups and guards what agents propose.',
      code: ['screens/settings.tsx', 'screens/folderfield.tsx', '../../../backend/settings/catalog.ts'],
      boards: [
        whole('Logs', 'logs', 1160, { title: 'Logs', when: 'You open Settings and click Logs. Watchers may read two clusters only.', world: w => { w.setting('logs.contexts', ['acme-staging', 'acme-prod']) } }),
        { id: 'Logs-File', title: 'Picking a kubeconfig', when: 'You click Kubeconfig and type a folder. It lists files as well as folders.', hash: at('logs'), act: async t => { const f = t.page.getByRole('combobox', { name: 'Kubeconfig' }); await f.click(); await f.fill('~/.kube/'); await pinMenu(t) } },
        { id: 'Logs-File-Empty', title: 'Empty folder', when: 'You went into a folder that holds nothing.', hash: at('logs'), crop: part, act: async t => { const f = t.page.getByRole('combobox', { name: 'Kubeconfig' }); await f.click(); await f.fill('/home/dev/projects/notes/'); await pinMenu(t) } },
        { id: 'Logs-File-None', title: 'No file with that name', when: 'No file or folder there has what you typed in its name.', hash: at('logs'), crop: part, act: async t => { const f = t.page.getByRole('combobox', { name: 'Kubeconfig' }); await f.click(); await f.fill('~/.kube/prod'); await pinMenu(t) } },
        whole('Approvals', 'approvals', 900, { title: 'Approvals', when: 'You open Settings and click Approvals.' }),
        whole('Approvals-Flags', 'approvals', 900, { title: 'Flags on, groups moved', when: 'Flag the code that needs review is on, so its instructions show, and groups are named by ticket first.', world: w => { w.setting('approvals.flags', true); w.setting('approvals.groupBy', ['ticket', 'mr', 'branch']) } }),
      ],
    },
  ],
}
