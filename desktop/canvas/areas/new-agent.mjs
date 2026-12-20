import { ok, fail, PENDING, NOW, min, HOME, go, agent, } from '../world.mjs'
import { started, trustRepo, use, busy } from './board-data.mjs'

const DIALOG = '[role=dialog]'
const dialog = t => t.page.getByRole('dialog', { name: 'New agent' })
const open = async t => {
  await t.button('New agent').first().click()
  await dialog(t).waitFor()
  await t.settle(400)
}
const then = (...acts) => async t => { for (const a of acts) await a(t) }
const task = text => async t => { await t.page.getByRole('textbox', { name: 'Task' }).fill(text) }
const TASK = 'Find out why the CSV export takes 40 seconds on big accounts, then fix it. Add a test with 50,000 rows.'
const typed = task(TASK)
const radio = name => async t => { await t.page.getByRole('radio', { name }).click() }
const folder = t => t.page.getByRole('combobox', { name: 'Folder' })
const type = path => async t => {
  await folder(t).click()
  await folder(t).fill(path)
  await t.settle(450)
}
const openPicker = async t => { await folder(t).click(); await t.settle(400) }
const leave = async t => { await t.page.keyboard.press('Escape'); await t.settle(400) }
const focusTask = async t => { await t.page.getByRole('textbox', { name: 'Task' }).focus() }
const menu = name => async t => { await t.page.getByRole('combobox', { name }).click() }
const noJump = async t => { await t.page.getByRole('checkbox', { name: 'Jump to session' }).click() }
const press = name => async t => { await dialog(t).getByRole('button', { name }).click() }
const toast = async t => { await t.page.getByTestId('toast').waitFor(); await t.settle(200) }
const form = { crop: DIALOG, pad: 28 }
const TOAST = { crop: '.toast', pad: 16 }
const CUT_OFF = { status: 0, type: '', body: { title: 'dominusd closed the connection part way through its answer' } }
const START = 'POST /v1/agents'
const refused = message => ({ [START]: ok({ isOk: false, message }) })
const tryStart = then(typed, press(/^(Start agent|Trust and start)$/), toast)

const repo = name => ({ name, isRepoRoot: true, hasFolders: true })
const plain = (name, hasFolders = true) => ({ name, isRepoRoot: false, hasFolders })
const TREE = {
  '~': [plain('.cache'), plain('.config'), plain('Desktop', false), plain('Documents'), plain('Downloads', false), plain('projects')],
  '~/projects': [repo('api'), repo('billing'), repo('docs'), repo('infra'), plain('notes', false), plain('playground'), repo('web')],
  '~/projects/api': [plain('.github'), plain('.vscode', false), plain('db'), plain('docs', false), plain('public'), plain('scripts', false), plain('src'), plain('test')],
  '~/projects/notes': [],
  '~/projects/playground': Array.from({ length: 264 }, (_, i) => plain(`spike-${String(i + 1).padStart(3, '0')}`, i % 3 === 0)),
  '/': ['bin', 'etc', 'home', 'opt', 'root', 'srv', 'tmp', 'usr', 'var'].map(n => plain(n)),
}
const tilde = p => p.replace('/home/dev', '~')
const inside = ({ query }) => {
  const path = query.get('path')
  if (path === '/root') return ok({ path, exists: true, isReadable: false, folders: [] })
  const folders = TREE[tilde(path)]
  return ok({ path, exists: Boolean(folders), isReadable: Boolean(folders), folders: folders ?? [] })
}
const REPO = /^~\/projects\/(api|web|billing|docs|infra|dominus)(\/|$)/
const known = p => p === '/root' || Object.hasOwn(TREE, p) || REPO.test(p) || Object.entries(TREE).some(([dir, l]) => l.some(f => `${dir}/${f.name}` === p))
const check = (over = {}) => ({ query }) => {
  const path = query.get('path')
  const at = tilde(path).replace(/(?<=.)\/+$/, '')
  return ok({ path, exists: known(at), isGitRepo: REPO.test(at), untrusted: null, ...over })
}
const CHECK = 'GET /v1/folders/check'
const INSIDE = 'GET /v1/folders/inside'
const untrusted = brings => ({ [CHECK]: ({ query }) => ok({ path: query.get('path'), exists: true, isGitRepo: true, untrusted: { folder: `${HOME}/docs`, brings } }) })
const BRINGS = trustRepo().brings
const firstIs = name => w => {
  const all = ['api', 'web', 'billing', 'docs', 'infra']
  w.replies['GET /v1/folders'] = ok({ folders: [name, ...all.filter(x => x !== name)].map(x => ({ path: `${HOME}/${x}`, isGitRepo: true, branch: null })) })
}

const readableBlobs = async t => {
  await t.page.evaluate(() => {
    if (window.__blobs) return
    window.__blobs = new Map()
    const make = URL.createObjectURL.bind(URL)
    URL.createObjectURL = b => { const url = make(b); window.__blobs.set(url, b); return url }
    const real = window.fetch.bind(window)
    window.fetch = (url, o) => { const b = window.__blobs.get(url); return b ? Promise.resolve(new Response(b, { headers: { 'content-type': b.type } })) : real(url, o) }
  })
}
const paste = (kind = 'chart', mime = 'image/png') => async t => {
  await readableBlobs(t)
  await t.page.evaluate(async ([kind, mime]) => {
    const c = document.createElement('canvas')
    c.width = 960
    c.height = 600
    const x = c.getContext('2d')
    const box = (color, ...r) => { x.fillStyle = color; x.fillRect(...r) }
    const say = (text, px, py, size = 20, color = '#2b3a36') => { x.fillStyle = color; x.font = `${size}px "Noto Sans", sans-serif`; x.fillText(text, px, py) }
    box('#f4f6f5', 0, 0, 960, 600)
    box('#1d4d43', 0, 0, 960, 64)
    say('Acme reports', 28, 41, 24, '#ffffff')
    if (kind === 'chart') {
      say('Export time by account size', 40, 112, 22)
      ;[40, 70, 118, 190, 290, 396].forEach((h, i) => { box('#3f9c82', 70 + i * 142, 540 - h, 92, h); say(['1k', '5k', '10k', '20k', '50k', '100k'][i], 98 + i * 142, 568, 18) })
    } else if (kind === 'error') {
      box('#fbe9e7', 180, 200, 600, 180)
      say('Export failed', 220, 254, 28, '#a3342a')
      say('The request took longer than 30 seconds.', 220, 296)
      box('#a3342a', 220, 322, 130, 38)
      say('Try again', 242, 348, 18, '#ffffff')
    } else for (let i = 0; i < 8; i++) { box(i % 2 ? '#e7ecea' : '#ffffff', 28, 92 + i * 58, 904, 58); say(`Account ${1041 + i * 7}`, 52, 128 + i * 58); say(`${(i + 1) * 4120} rows`, 420, 128 + i * 58); say(`${(i + 1) * 5} s`, 800, 128 + i * 58) }
    const blob = await new Promise(r => c.toBlob(r, 'image/png'))
    const dt = new DataTransfer()
    dt.items.add(new File([blob], 'image.png', { type: mime }))
    document.querySelector('#na-task').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, [kind, mime])
  await t.settle(250)
}
const IMAGES = 'UPLOAD /v1/images'
const saved = (time, tail) => ({ status: 201, type: 'application/json', body: { path: `/home/dev/.local/state/dominus/images/agent/image-20261219-${time}-${tail}.png` } })
const named = (time, tail) => async t => { t.reply(IMAGES, saved(time, tail)) }
const oneImage = then(named('150311', 'k3v9qa'), paste('chart'))
const threeImages = then(oneImage, named('150325', 'x81bzd'), paste('error'), named('150340', 'p0w2mc'), paste('table'))

const SESSIONS = 'POST /v1/dictation/sessions'
const AUDIO = 'UPLOAD /v1/dictation/sessions/*/audio'
const FINISH = 'POST /v1/dictation/sessions/*/finish'
const heard = (text, isLoud = false) => ok({ text, isLoud })
const SAID = 'Look at the checkout worktree and find out why the retry runs twice'
const dictationOn = w => {
  w.setting('dictation.on', true)
  w.replies['GET /v1/dictation'] = ok({ isOn: true, model: { state: 'ready', percent: 100, err: '' } })
  w.replies[SESSIONS] = { status: 201, type: 'application/json', body: { id: 'Xk2f9QpLm0aZ' } }
  w.replies['DELETE /v1/dictation/sessions/*'] = { status: 204, type: '', body: '' }
  w.replies[AUDIO] = heard('')
  w.replies[FINISH] = heard(SAID)
}
const fakeMic = gives => async t => {
  await t.page.evaluate(gives => {
    const track = { onended: null, stop() {} }
    window.__track = track
    navigator.mediaDevices.getUserMedia = () => (gives === 'never' ? new Promise(() => {}) : gives ? Promise.reject(new DOMException('', gives)) : Promise.resolve({ getTracks: () => [track] }))
    window.AudioContext = class { state = 'running'; audioWorklet = { addModule: async () => {} }; createMediaStreamSource() { return { connect() {} } } async resume() {} async close() { this.state = 'closed' } }
    window.AudioWorkletNode = class {
      constructor() {
        const port = { onmessage: null, postMessage: () => port.onmessage?.({ data: null }) }
        this.port = port
        setInterval(() => port.onmessage?.({ data: new Int16Array(1600) }), 100)
      }
    }
  }, gives ?? '')
}
const phase = p => async t => { await t.page.locator(`[data-dictation=${p}]`).waitFor() }
const dictate = async t => { await t.button('Dictate').click() }
const listening = then(fakeMic(), dictate, phase('listening'))
const at = secs => async t => { await t.page.clock.setFixedTime(NOW + secs * 1000); await t.settle(400) }
const words = async t => { await t.page.waitForFunction(() => document.querySelector('#na-task').value.length > 5) }
const stopTalking = async t => { await t.button('Stop dictating').click() }
const problem = async t => { await t.page.locator('.prompt-said.bad').waitFor() }
const mic = { crop: '.stack > div:first-child', pad: 14, world: dictationOn }
const live = { [AUDIO]: heard(SAID) }
const micFails = (id, title, when, gives) => ({ id, title, when, ...mic, act: then(task('Fix the retry.'), fakeMic(gives), dictate, problem) })

const still = async t => {
  await t.page.evaluate(() => {
    const el = document.querySelector('[role=dialog]')
    const r = el.getBoundingClientRect()
    Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, transform: 'none' })
    const menu = document.querySelector('.folder-menu')
    if (!menu) return
    const m = menu.getBoundingClientRect()
    Object.assign(menu.style, { inset: 'auto', left: `${m.left}px`, top: `${m.top}px`, margin: '0', positionTryFallbacks: 'none' })
  })
  await t.settle(150)
}
const picker = (id, title, when, act, more = {}) => ({ id, title, when, crop: '.folder-menu', pad: 46, act: then(act, still), ...more })
const withReport = w => {
  const line = (ref, at, pod, text) => ({ ref, at, place: 'staging/shop/checkout', pod, short: pod.split('-').at(-1), container: 'checkout', level: 'error', text, kind: 'line', head: null })
  const report = { id: 'r1', watcherId: 'w1', watcher: 'Checkout errors', kind: 'needs_you', title: 'Checkouts fail when the gateway is slow', why: 'The payment call gives up after 30 seconds and nothing tries it again.', next: 'Retry the call with a short wait between tries.', services: ['staging/shop/checkout'], lines: [line('L1', min(12), 'checkout-7d9f', 'TimeoutError: payment gateway took 30 s'), line('L2', min(9), 'checkout-7d9f', 'checkout 88412 failed, not retried')], sameAs: null, updates: [], state: 'open', isSeen: false, at: min(9) }
  const watcher = { id: 'w1', jobId: 'job-w1', agentId: null, prompt: 'Tell me when checkouts fail', place: 'staging/shop/checkout', name: 'Checkout errors', reads: ['staging/shop/checkout'], wakeSays: ['Wakes on an error'], quietAbout: '', doing: '', until: null, startedAt: min(90), endedAt: null, state: 'running', why: '', mood: 'needs', say: report.title, problems: [], newest: 'r1' }
  w.replies['PUT /v1/logs/chats/*/view'] = { status: 204, type: '', body: '' }
  w.replies['GET /v1/watchers'] = ok({ watchers: [watcher], reports: [report], limit: 10 })
}
const fromReport = async t => {
  await t.button('Start an agent on it').first().click()
  await dialog(t).waitFor()
  await t.page.locator('#na-task').evaluate(el => { el.scrollTop = 0 })
  await t.settle(400)
}
const startedBoard = async t => {
  use(t.w, [...t.w.snapshot.agents, agent({ id: 'a-new', title: 'Slow CSV export on big accounts', repo: 'api', branch: 'worktree-find-out-why-the-csv', jobId: '4bf9ec39', prompt: TASK, state: 'working', cmd: 'Thinking…', since: NOW, stateSince: NOW, ctx: 18_000 })])
  await t.snapshot()
  await t.settle(150)
}

export default {
  id: 'new-agent', name: 'New agent', prefix: 'NewAgent', hash: go({ screen: 'board' }),
  world: w => {
    use(w, busy())
    w.replies[INSIDE] = inside
    w.replies[CHECK] = check()
  },
  sections: [
    {
      id: 'form', title: 'The form', about: 'New agent starts an agent in the background. Open it with the button in the sidebar, with Ctrl+N, or from search.',
      code: ['screens/newagent.tsx', 'dictation/promptbox.tsx'], act: open,
      boards: [
        { id: 'Form', title: 'New agent', when: 'You open the form. It starts with your saved choices, and Start agent waits for a task.' },
        { id: 'Filled', title: 'Ready to start', when: 'You typed a task, so Start agent is on.', act: typed },
        { id: 'From-Search', title: 'Opened from search with a task', when: 'You typed a task in search and picked New agent there.', act: async t => { await t.page.keyboard.press('Escape'); await t.page.keyboard.press('Control+k'); await t.page.keyboard.type('Fix the flaky login test'); await t.page.getByText('New agent: Fix the flaky login test').first().click(); await dialog(t).waitFor(); await t.settle(400) } },
        { id: 'Long-Task', title: 'Long task', when: 'The task is longer than the box can grow, so the box scrolls.', ...form, act: then(task(Array.from({ length: 9 }, (_, i) => `${i + 1}. ${['Read the export code and the query behind it.', 'Measure it with 1,000, 10,000 and 50,000 rows.', 'Write down where the time goes.', 'Stream the rows instead of loading them all.', 'Keep the column order as it is now.', 'Add a test with 50,000 rows.', 'Check the memory use again.', 'Update the page about exports in the docs.', 'Leave the old endpoint in place for a month.'][i]}`).join('\n\n')), async t => { await t.page.locator('#na-task').evaluate(el => { el.scrollTop = 0 }) }) },
        { id: 'Branch-Current', title: 'On the current branch', when: 'You pick Current branch, so the agent works in the folder as it is.', ...form, act: then(typed, radio('Current branch')) },
        { id: 'Model-Open', title: 'Model list open', when: 'You click Model.', act: then(typed, menu('Model')) },
        { id: 'Mode-Open', title: 'Mode list open', when: 'You click Mode.', act: then(typed, menu('Permission mode')) },
        { id: 'Effort-Open', title: 'Effort list open', when: 'You click Effort.', act: then(typed, menu('Effort')) },
        { id: 'Stay-Here', title: 'Jump to session off', when: 'You untick Jump to session, so the agent starts and you stay where you are.', ...form, act: then(typed, noJump) },
        { id: 'Loading', title: 'Settings still loading', when: 'The form opened before your settings arrived, so it shows plain values and cannot start yet.', ...form, replies: { 'GET /v1/settings': PENDING, 'GET /v1/folders': PENDING }, act: typed },
        { id: 'Settings-Failed', title: 'Settings could not be read', when: 'Dominus could not read your settings. The form stays on plain values and cannot start.', replies: { 'GET /v1/settings': fail(500, 'Something went wrong') }, act: typed },
      ],
    },
    {
      id: 'folder', title: 'Where it runs', about: 'Pick a folder, take a recent one, or use the default folder from Settings. The form checks the folder as you go.',
      code: ['screens/newagent.tsx', 'screens/folderfield.tsx'], act: open,
      boards: [
        { id: 'Folder-Recent', title: 'Recent folder picked', when: 'You click a recent folder and it goes into the field.', act: then(typed, async t => { await t.button('billing').click(); await t.settle(400) }) },
        { id: 'Folder-Default', title: 'Default folder', when: 'You pick Default folder. The field is fixed and the branch changes to the current one. This folder is not a git repo, so the sandbox switch is locked.', ...form, act: then(typed, radio('Default folder'), t => t.settle(400)) },
        { id: 'Folder-Default-Home', title: 'No default folder set', when: 'You pick Default folder and Settings names none, so it is your home folder.', ...form, world: w => w.setting('general.folder', ''), act: then(typed, radio('Default folder'), t => t.settle(400)) },
        { id: 'Folder-None', title: 'No recent folders', when: 'Dominus has not seen you work in any folder yet, so you type one.', ...form, replies: { 'GET /v1/folders': ok({ folders: [] }) }, act: typed },
        { id: 'Folder-Recent-Failed', title: 'Recent folders could not be read', when: 'Dominus could not read the recent folders. You can still type one.', replies: { 'GET /v1/folders': fail(500, 'Something went wrong') }, act: typed },
        { id: 'Folder-Check-Failed', title: 'Folder could not be checked', when: 'Dominus could not check the folder. A banner says so and you can still start.', replies: { [CHECK]: fail(500, 'Something went wrong') }, act: typed },
        { id: 'Folder-Missing', title: 'Folder that doesn’t exist', when: 'The folder in the field is not there.', ...form, act: then(typed, type('~/projects/apii'), leave, focusTask) },
        { id: 'Folder-Not-Repo', title: 'Folder outside git', when: 'The folder is not a git repo, so the agent runs outside the sandbox and the switch is off and locked.', ...form, world: w => w.setting('newAgent.task.sandbox', true), act: then(typed, type('~/projects/notes'), leave, focusTask) },
      ],
    },
    {
      id: 'sandbox', title: 'Sandbox switch', about: 'Run in the sandbox keeps the agent’s commands inside its folder. Settings can decide it for every agent, and then the switch is locked.',
      code: ['screens/newagent.tsx', 'ui.tsx'], act: open,
      boards: [
        { id: 'Sandbox-On', title: 'In the sandbox', when: 'You turn the switch on, or Settings turns it on for New agent.', act: then(typed, async t => { await t.page.getByRole('switch', { name: 'Run in the sandbox' }).click() }) },
        { id: 'Sandbox-All', title: 'Settings puts every agent in it', when: 'Run agents in the sandbox is set to all of them, so the switch is on and locked.', ...form, world: w => w.setting('sandbox.agents', 'all'), act: typed },
        { id: 'Sandbox-None', title: 'Settings keeps every agent out', when: 'Run agents in the sandbox is set to none of them, so the switch is off and locked.', ...form, world: w => { w.setting('sandbox.agents', 'none'); w.setting('newAgent.task.sandbox', true) }, act: typed },
      ],
    },
    {
      id: 'trust', title: 'Folder Claude doesn’t trust', about: 'Claude will not start in a folder it has not been told to trust. The form warns you, and starting the agent trusts the folder.',
      code: ['screens/trust.tsx', 'screens/newagent.tsx'], act: open, world: firstIs('docs'),
      boards: [
        { id: 'Trust', title: 'Untrusted folder', when: 'You pick a repo Claude has not seen before. The notice lists what the repo sets up.', replies: untrusted(BRINGS), act: typed },
        { id: 'Trust-Plain', title: 'Untrusted folder that sets nothing up', when: 'The repo has no hooks, servers or other Claude settings.', ...form, replies: untrusted([]), act: typed },
        { id: 'Trust-Everything', title: 'Untrusted folder that sets up a lot', when: 'The repo brings hooks, helpers, variables, allowed actions and MCP servers.', ...form, replies: untrusted([{ what: '3 hooks', file: '.claude/settings.json' }, { what: '1 helper command', file: '.claude/settings.json' }, { what: '4 environment variables', file: '.claude/settings.json' }, { what: '12 allowed actions', file: '.claude/settings.local.json' }, { what: '2 MCP servers', file: '.mcp.json' }]), act: typed },
        { id: 'Trust-Default', title: 'Default folder not trusted', when: 'You pick Default folder and Claude does not trust it yet.', ...form, replies: { [CHECK]: ({ query }) => { const path = query.get('path'); return ok({ path, exists: true, isGitRepo: path !== HOME, untrusted: path === HOME ? { folder: HOME, brings: [] } : null }) } }, act: then(typed, radio('Default folder'), t => t.settle(400)) },
        { id: 'Trust-Failed', title: 'Trust not saved: toast', when: 'You clicked Trust and start, but Claude’s own settings file could not be changed.', replies: { ...untrusted(BRINGS), ...refused(`Couldn't trust ${HOME}/docs: /home/dev/.claude.json isn't in a form Dominus knows`) }, act: tryStart },
      ],
    },
    {
      id: 'picker', title: 'Folder picker', about: 'Click the folder field to walk through your folders, or type a path and let Tab finish it.',
      code: ['screens/folderfield.tsx', 'folderpath.ts'], act: open,
      boards: [
        { id: 'Picker', title: 'Picker open', when: 'You click the folder field. It lists the folders inside the one you have.', act: then(openPicker, still) },
        picker('Picker-Typing', 'Typing a name', 'You type the start of a name. The rest shows in gray and Tab fills it in.', type('~/projects/bi')),
        picker('Picker-Match', 'Match inside a name', 'What you typed is in the middle of some names. Names that start with it come first.', type('~/projects/n')),
        picker('Picker-Repos', 'Git repos and plain folders', 'You go up to the folder that holds your repos.', async t => { await folder(t).click(); await t.settle(300); await t.button('Up one folder').click(); await t.settle(400) }),
        picker('Picker-Arrows', 'Chosen with the arrow keys', 'You press the down arrow. Enter uses the folder and Tab goes into it.', then(type('~/projects/'), async t => { for (let i = 0; i < 3; i++) await t.page.keyboard.press('ArrowDown') })),
        picker('Picker-Home', 'In the home folder', 'You type ~/ to start from your home folder. There is no way up from it here.', type('~/')),
        picker('Picker-Root', 'At the top of the disk', 'You type a slash to start from the top. There is no way up from it.', type('/')),
        picker('Picker-Hover', 'Mouse over a folder', 'The mouse is on a folder. A click uses a repo or a folder with nothing inside, and goes into any other.', then(type('~/projects/'), async t => { await t.page.getByRole('option', { name: 'playground' }).hover() }), { hover: true }),
        picker('Picker-Hidden', 'Hidden folders', 'You type a dot, so folders whose names start with one show too.', type('~/projects/api/.')),
        picker('Picker-Many', 'More than 200 folders', 'The folder holds more than the list shows, and you scrolled to the end.', then(type('~/projects/playground/'), async t => { await t.page.locator('.folder-rows').evaluate(el => { el.scrollTop = el.scrollHeight }) })),
        picker('Picker-Loading', 'Still reading', 'The folder takes a moment to read, so only the way up shows.', async t => { await folder(t).click(); await t.settle(400) }, { replies: { [INSIDE]: PENDING } }),
        picker('Picker-Empty', 'Nothing inside', 'The folder has no folders in it.', type('~/projects/notes/')),
        picker('Picker-No-Match', 'No match', 'No folder here has what you typed in its name.', type('~/projects/kafka')),
        picker('Picker-Missing', 'Folder that doesn’t exist', 'The path you typed is not there.', type('~/projcts/')),
        picker('Picker-Unreadable', 'Folder Dominus can’t read', 'You do not have permission to read the folder.', type('/root/')),
        { id: 'Picker-Failed', title: 'The read failed', when: 'Dominus could not list the folder, and a banner says so behind the form.', replies: { [INSIDE]: fail(500, 'Something went wrong') }, act: then(openPicker, still) },
      ],
    },
    {
      id: 'images', title: 'Pasted images', about: 'Paste screenshots into the task and the agent gets them as files. Click one to see it in full.',
      code: ['ui.tsx', 'screens/newagent.tsx'], act: open,
      boards: [
        { id: 'Images', title: 'Images in the task', when: 'You pasted three screenshots.', act: then(typed, threeImages) },
        { id: 'Image-One', title: 'One image', when: 'You pasted one screenshot.', crop: '.stack > div:first-child', pad: 14, act: then(typed, oneImage) },
        { id: 'Images-Many', title: 'More images than fit on a row', when: 'You pasted nine screenshots, so they wrap.', crop: '.stack > div:first-child', pad: 14, act: then(typed, threeImages, threeImages, threeImages) },
        { id: 'Image-Remove', title: 'Mouse over the remove button', when: 'The mouse is on the cross of an image. A click takes it out.', crop: '.stack > div:first-child', pad: 14, hover: true, act: then(typed, threeImages, async t => { await t.button('Remove Image #2').hover() }) },
        { id: 'Image-Open', title: 'Image open', when: 'You click an image to see it in full. Escape closes it and leaves the form open.', act: then(typed, threeImages, async t => { await t.button('Open Image #1').click(); await t.settle(250) }) },
        { id: 'Image-Wrong-Kind', title: 'Kind of image not accepted: toast', when: 'You pasted an image that is not a PNG, JPEG, GIF or WebP.', replies: { [IMAGES]: fail(415, 'Send a PNG, JPEG, GIF or WebP image.') }, act: then(typed, paste('chart', 'image/bmp'), toast) },
        { id: 'Image-Hover', title: 'Mouse over an image', when: 'The mouse is on an image, so its edge lights up. A click opens it.', crop: '.stack > div:first-child', pad: 14, hover: true, act: then(typed, threeImages, async t => { await t.button('Open Image #2').hover() }) },
        { id: 'Image-Cut-Off', title: 'Image not sent: toast', when: 'dominusd stopped while the image was on its way.', ...TOAST, replies: { [IMAGES]: CUT_OFF }, act: then(typed, paste('chart'), toast) },
        { id: 'Image-Too-Large', title: 'Image too large: toast', when: 'You pasted an image of more than 20 MB.', ...TOAST, replies: { [IMAGES]: fail(413, 'Too large') }, act: then(typed, paste('chart'), toast) },
      ],
    },
    {
      id: 'dictation', title: 'Dictation', about: 'Speak the task instead of typing it. Turn dictation on in Settings and a mic shows in the box. Nothing is sent until you start the agent.',
      code: ['dictation/promptbox.tsx', 'dictation/dictation.ts'], act: open, world: dictationOn,
      boards: [
        { id: 'Listening', title: 'Listening, words arriving', when: 'You clicked the mic or pressed Ctrl+Shift+Space, and you are talking.', replies: live, act: then(listening, words, at(14)) },
        { id: 'Mic-Ready', title: 'Mic ready', when: 'Dictation is on in Settings and nobody is talking.', ...mic, act: task('Fix the retry.') },
        { id: 'Mic-Hover', title: 'Mouse over the mic', when: 'The mouse is on the mic. A click starts dictation.', ...mic, hover: true, act: then(task('Fix the retry.'), async t => { await t.button('Dictate').hover() }) },
        { id: 'Mic-Starting', title: 'Starting the microphone', when: 'You clicked the mic and it has not opened yet.', ...mic, act: then(fakeMic('never'), dictate, phase('starting')) },
        { id: 'Mic-Listening', title: 'Listening, no words yet', when: 'The mic is open and nothing has been heard.', ...mic, act: then(listening, at(1)) },
        { id: 'Mic-Middle', title: 'Words go in at the cursor', when: 'You had typed something already, and the words land where the cursor was.', ...mic, replies: live, act: then(task('In the api repo:  Do not touch the billing code.'), async t => { await t.page.locator('#na-task').evaluate(el => el.setSelectionRange(17, 17)) }, listening, words, t => t.settle(700), at(9)) },
        { id: 'Mic-Loud', title: 'Mic too loud', when: 'The sound is so loud that it clips, which makes words come out wrong.', ...mic, replies: { [AUDIO]: heard(SAID, true) }, act: then(listening, words, t => t.settle(400), at(21)) },
        { id: 'Mic-Finishing', title: 'Transcribing the last words', when: 'You stopped, and the last words are still being written out.', ...mic, replies: { ...live, [FINISH]: PENDING }, act: then(listening, words, stopTalking, phase('finishing')) },
        { id: 'Mic-Done', title: 'Words written', when: 'You stopped and all the words are in the box, ready to edit.', ...mic, replies: live, act: then(listening, words, stopTalking, phase('off')) },
        { ...mic, id: 'Mic-No-Model', title: 'Speech model missing', when: 'Dictation is on, but its speech model has not been downloaded.', replies: { [SESSIONS]: fail(409, 'The speech model isn\'t installed. Get it in Settings › Dictation.') }, act: then(task('Fix the retry.'), fakeMic(), dictate, problem) },
        { ...mic, id: 'Mic-Off', title: 'Dictation just turned off', when: 'Dictation was turned off in Settings at the moment you clicked the mic.', replies: { [SESSIONS]: fail(409, 'Dictation is off in Settings › Dictation.') }, act: then(task('Fix the retry.'), fakeMic(), dictate, problem) },
        { ...mic, id: 'Mic-Cut-Off', title: 'dominusd stopped', when: 'dominusd stopped just as you clicked the mic.', replies: { [SESSIONS]: CUT_OFF }, act: then(task('Fix the retry.'), fakeMic(), dictate, problem) },
        micFails('Mic-Blocked', 'Microphone blocked', 'The computer does not let Dominus use the microphone.', 'NotAllowedError'),
        micFails('Mic-None', 'No microphone', 'No microphone is connected.', 'NotFoundError'),
        micFails('Mic-In-Use', 'Microphone in use', 'The microphone would not open, often because another app has it.', 'NotReadableError'),
        { ...mic, id: 'Mic-Disconnected', title: 'Microphone disconnected', when: 'The microphone was unplugged while you talked. The words so far stay.', replies: live, act: then(listening, words, async t => { await t.page.evaluate(() => window.__track.onended()) }, problem) },
        { ...mic, id: 'Mic-Changed', title: 'You changed its words', when: 'You edited the words while they were still being written.', replies: live, act: then(listening, words, task('Look at the billing worktree'), problem) },
        { ...mic, id: 'Mic-Engine', title: 'Speech engine stopped', when: 'The program that turns speech into words stopped.', act: then(task('Fix the retry.'), async t => { t.reply(AUDIO, fail(502, 'The speech engine stopped.')) }, fakeMic(), dictate, problem) },
        { ...mic, id: 'Mic-Taken', title: 'Dictation started elsewhere', when: 'You started to dictate in another window, which ends this one.', act: then(task('Fix the retry.'), async t => { t.reply(AUDIO, fail(404, 'That dictation ended.')) }, fakeMic(), dictate, problem) },
      ],
    },
    {
      id: 'start', title: 'Starting the agent', about: 'Start agent sends the task. The form closes when the agent runs, and stays open with your text when it does not.',
      code: ['screens/newagent.tsx', 'api.ts'], act: open,
      boards: [
        { id: 'Starting', title: 'Starting', when: 'You clicked Start agent and Claude is starting.', replies: { [START]: PENDING }, act: then(typed, press('Start agent')) },
        { id: 'Starting-Trust', title: 'Starting in a folder it trusts now', when: 'You clicked Trust and start.', ...form, world: firstIs('docs'), replies: { ...untrusted(BRINGS), [START]: PENDING }, act: then(typed, press('Trust and start')) },
        { id: 'Starting-Dictation', title: 'The mic goes away while it starts', when: 'Dictation is on. Starting the agent ends it and hides the mic.', crop: '.stack > div:first-child', pad: 14, world: dictationOn, replies: { [START]: PENDING }, act: then(typed, press('Start agent')) },
        { id: 'Started', title: 'Started: toast', when: 'The agent runs in the background and Jump to session was off, so you stay on the Board.', replies: { [START]: ok({ isOk: true, message: started('find-out-why-the-csv', '4bf9ec39'), name: 'find-out-why-the-csv', jobId: '4bf9ec39' }) }, act: then(typed, noJump, press('Start agent'), toast, startedBoard) },
        { id: 'Started-Opened', title: 'Started and opened: toast', when: 'Jump to session was on, so the new session opens as soon as Dominus lists it.', world: w => { w.replies['GET /v1/agents/*/terminal'] = ok({ argv: ['dominus-attach', '4bf9ec39'], cwd: `${HOME}/api` }); w.pty = `\x1b[1mClaude Code\x1b[0m\n\n\x1b[2m>\x1b[0m ${TASK}\n\n\x1b[36m✻\x1b[0m Thinking…\n` }, replies: { [START]: ok({ isOk: true, message: started('find-out-why-the-csv', '4bf9ec39'), name: 'find-out-why-the-csv', jobId: '4bf9ec39' }) }, act: then(typed, press('Start agent'), toast, startedBoard, async t => { await t.page.locator('.xterm').first().waitFor(); await t.settle(500) }) },
        { id: 'Start-No-Folder', title: 'No such folder: toast', when: 'You started in a folder that is not there.', replies: { [START]: fail(422, 'There\'s no folder ~/projects/apii.', [{ field: 'folder', message: 'There\'s no folder ~/projects/apii.' }]) }, act: then(type('~/projects/apii'), leave, tryStart) },
        { id: 'Start-Failed', title: 'Claude didn’t start: toast', when: 'Claude Code is not installed where Dominus looks for it.', replies: refused('Couldn\'t start claude: spawn claude ENOENT'), act: tryStart },
        { id: 'Start-Timeout', title: 'Claude gave no answer: toast', when: 'Claude Code took more than a minute to start.', ...TOAST, replies: refused('Couldn\'t start claude: claude --bg gave no answer in 60s'), act: tryStart },
        { id: 'Start-Refused', title: 'Claude refused the start: toast', when: 'Claude Code ran and ended with an error.', ...TOAST, replies: refused('claude --bg failed: error: unknown option \'--effort\''), act: tryStart },
        { id: 'Start-Held', title: 'Waits for trust on the Board: toast', when: 'Claude turned the folder down after the form had checked it, so the start waits on the Board.', ...TOAST, world: firstIs('docs'), replies: refused('Claude doesn\'t trust ~/projects/docs yet. Trust it on the Board to start Write the webhook docs'), act: then(task('Write the webhook docs'), press('Start agent'), toast) },
        { id: 'Start-Sandbox-Packages', title: 'Sandbox not installed: toast', when: 'You started in the sandbox and the programs it needs are missing.', ...TOAST, world: w => w.setting('newAgent.task.sandbox', true), replies: refused('A sandboxed agent can\'t start: the sandbox needs bubblewrap and socat, which aren\'t installed. Run ~/.local/share/dominus/current/install.sh in a terminal to install them (sudo), or turn off Run in the sandbox.'), act: tryStart },
        { id: 'Start-Cut-Off', title: 'dominusd stopped: toast', when: 'dominusd stopped while the agent was starting.', ...TOAST, replies: { [START]: CUT_OFF }, act: tryStart },
        { id: 'Start-Sandbox-Socat', title: 'One sandbox program missing: toast', when: 'You started in the sandbox and only socat is missing.', ...TOAST, world: w => w.setting('newAgent.task.sandbox', true), replies: refused('A sandboxed agent can\'t start: the sandbox needs socat, which aren\'t installed. Run ~/.local/share/dominus/current/install.sh in a terminal to install them (sudo), or turn off Run in the sandbox.'), act: tryStart },
        { id: 'Start-Sandbox-AppArmor', title: 'Ubuntu blocks the sandbox: toast', when: 'You started in the sandbox and Ubuntu has no profile for it yet.', ...TOAST, world: w => w.setting('newAgent.task.sandbox', true), replies: refused('A sandboxed agent can\'t start: Ubuntu\'s AppArmor would stop every command it runs. Run ~/.local/share/dominus/current/install.sh in a terminal once (sudo) to give the sandbox its own AppArmor profile, or turn on Settings › General › Allow local sockets.'), act: tryStart },
        { id: 'Start-Sandbox-Home', title: 'Sandbox can’t hold home: toast', when: 'Settings puts every agent in the sandbox and you started one in your home folder.', world: w => { w.setting('sandbox.agents', 'all'); w.setting('general.folder', '') }, replies: refused('A sandboxed agent can\'t start in /home/dev: it holds your home folder, which the sandbox can\'t keep it out of. Pick a project folder, or set Settings › General › Default folder to one.'), act: then(radio('Default folder'), t => t.settle(400), tryStart) },
        { id: 'Start-Sandbox-Dominus', title: 'Sandbox can’t hold Dominus: toast', when: 'You started in the sandbox on the current branch of the Dominus code itself.', ...TOAST, world: w => w.setting('newAgent.task.sandbox', true), replies: refused(`A sandboxed agent can't start in ${HOME}/dominus: it holds Dominus itself, whose code runs outside the sandbox. Start it in a worktree of Dominus, or another folder.`), act: then(type('~/projects/dominus'), leave, radio('Current branch'), tryStart) },
        { id: 'Start-Worktree-Failed', title: 'Worktree not made: toast', when: 'The agent needs its own copy of the Dominus code for the sandbox and git could not make it.', ...TOAST, world: w => w.setting('newAgent.task.sandbox', true), replies: refused(`Couldn't make a worktree for the agent in ${HOME}/dominus: fatal: not a valid object name: 'HEAD'`), act: then(type('~/projects/dominus'), leave, tryStart) },
      ],
    },
    {
      id: 'narrow', title: 'Other windows', about: 'The form opened from a report, in a small window and over a window of its own.',
      code: ['screens/newagent.tsx', 'app.css'],
      boards: [
        { id: 'From-Report', title: 'Opened from a log watcher’s report', when: 'You clicked Start an agent on it in a report, so the task is already written.', hash: go({ screen: 'logs', tab: 'watchers' }), world: withReport, act: fromReport },
        { id: 'Own-Window', title: 'Over Logs in its own window', when: 'You opened the form from a report in a small Logs window, so the form is narrower.', size: [640, 700], hash: 'pop/page/logs', world: withReport, act: then(async t => { await t.page.getByRole('button', { name: /^Watchers/ }).first().click() }, fromReport, async t => { await t.page.locator(`${DIALOG} textarea`).first().evaluate(el => { el.scrollTop = 0 }) }) },
        { id: 'Narrow', title: 'Smallest window', when: 'The window is too low for the whole form, so its middle scrolls.', size: [960, 600], act: then(open, typed) },
        { id: 'Narrow-Scrolled', title: 'Smallest window, scrolled down', when: 'You scrolled to the last options.', size: [960, 600], act: then(open, typed, async t => { await t.page.locator(`${DIALOG} .stack`).evaluate(el => { el.scrollTop = el.scrollHeight }) }) },
        { id: 'Narrow-Picker', title: 'Picker in the smallest window', when: 'There is little room under the field, so the end of the picker runs past the window.', size: [960, 600], act: then(open, openPicker, still) },
      ],
    },
  ],
}
