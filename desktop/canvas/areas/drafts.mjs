import { go, PENDING } from '../world.mjs'
import { DOWN, HOME, SHOT, addAgents, agent, day, fail, hour, min, ok, said, ticketsWorld } from './tickets-data.mjs'

const list = go({ screen: 'tickets', tab: 'drafts' })
const history = go({ screen: 'tickets', tab: 'history' })
const CODE = ['screens/drafts.tsx', 'screens/draft-model.ts']
const CARD = ['screens/draft-card.tsx', 'screens/draft-markdown.tsx']
const DIALOG = '[role=dialog]'
const SKILL = 'dominus:ticket-write'

const V1 = { title: '[web] Download an invoice', body: `As a customer, I want to download an invoice, so that I can send it to my accountant.

## Requirements

- Add a **Download** button to each row of \`/billing/invoices\`
- Make the PDF in the browser

## Acceptance criteria

- A paid invoice downloads as a PDF
- The file is named after the invoice number` }
const V2 = { title: '[web] Let customers download an invoice as a PDF', body: `As a customer, I want to download an invoice as a PDF, so that I can send it to my accountant.

[Image #1]

## Requirements

- Add a **Download** button to each row of \`/billing/invoices\`
- Use \`GET /v1/invoices/{id}/pdf\`, which billing already serves
- Show a message when the PDF can’t be made

## Acceptance criteria

- A paid invoice downloads as a PDF
- The file is named after the invoice number` }
const V3 = { title: V2.title, body: V2.body.replace('- The file is named after the invoice number', '- The file is named after the invoice number, such as `INV-2041.pdf`\n- A draft invoice has no Download button') }
const VERSIONS = { 1: V1, 2: V2, 3: V3 }
const WHY = 'Uses the PDF that billing already makes, so the browser has nothing to build.'
const WHY_MINOR = 'Added the file name and the rule for draft invoices.'
const version = (n, label, time, o = {}) => ({ n, label, by: 'agent', at: time, why: '', from: n - 1, ...o })
const versions = () => [version(1, '1', hour(3), { why: 'First version, from the invoices page in web.' }), version(2, '2', hour(2), { why: WHY }), version(3, '2.1', min(40), { why: WHY_MINOR })]
const notes = () => [
  { id: 'n1', at: min(130), text: 'Billing has an endpoint for the PDF. Use that.', quote: 'Make the PDF in the browser', answered: { at: hour(2), version: 2, reply: 'You’re right, billing serves it. I changed the requirement and added what happens when it fails.' } },
  { id: 'n2', at: min(46), text: 'What is the file called, and what about draft invoices?', replyTo: 'n1', answered: { at: min(40), version: 3, reply: 'It’s named after the invoice, such as INV-2041.pdf. Draft invoices get no button.' } },
]
const draft = (id, o = {}) => ({
  id, provider: 'jira', board: { id: '42', name: 'Payments', project: '' }, ask: 'Let people download their invoices', repo: '~/projects/web', skill: SKILL, images: [], state: 'ready', createdAt: hour(3), updatedAt: min(12), version: 1, label: '1', title: '', body: '',
  versions: [version(1, '1', min(12))], fields: { type: '10001' }, notes: [], writer: { state: 'waiting', agentId: null, name: `draft-${id}` }, refused: null, filed: null, isUnseen: false, ...o,
})
const invoice = (o = {}) => draft('dinvoice01', { version: 3, label: '2.1', ...V3, versions: versions(), notes: notes(), images: ['/home/dev/.cache/dominus/tickets/invoices-page.png', '/home/dev/.cache/dominus/tickets/invoice-row.png'], updatedAt: min(18), fields: { type: '10001', priority: '2', components: ['201'], labels: ['billing'], custom: { customfield_10061: '302' } }, ...o })
const writing = (o = {}) => draft('dstatus001', { ask: 'A public status page that shows which services are down, with the history of the last 90 days', repo: '', state: 'writing', version: 0, label: '', versions: [], fields: {}, updatedAt: min(2), writer: { state: 'working', agentId: 'w-status', name: 'draft-status' }, ...o })
const all = () => [
  writing(),
  draft('dapikeys01', { title: '[api] Email the owner a week before an API key expires', repo: '~/projects/api', isUnseen: true, updatedAt: min(8) }),
  invoice(),
  draft('drounding1', { title: '[billing] Show tax as its own line on the invoice', repo: '~/projects/billing', state: 'revising', version: 2, label: '2', versions: versions().slice(0, 2), updatedAt: min(4), writer: { state: 'working', agentId: null, name: 'draft-tax' }, notes: [{ id: 'nt', at: min(4), text: 'Say which countries need it.' }] }),
  draft('dcoupons01', { title: '[api] Refuse a coupon that has expired, and say why at checkout', repo: '~/projects/api', state: 'refused', updatedAt: min(25), refused: { at: min(25), err: 'HTTP 400 on /ex/jira/4f1c/rest/api/2/issue: Severity is required.', fields: ['customfield_10061'] } }),
  draft('dsearch001', { title: '[web] Keep the search filter when you go back from an order', state: 'filing', updatedAt: min(0) }),
]
const filedDraft = (id, n, title, when, o = {}) => draft(id, { title, state: 'filed', updatedAt: when, versions: [version(1, '1', when - 1_800_000)], filed: { key: `ENG-${n}`, url: `https://acme.atlassian.net/browse/ENG-${n}`, at: when, attached: 0 }, writer: { state: 'ended', agentId: null, name: 'draft' }, ...o })
const filed = () => [
  filedDraft('dfiled0001', 436, '[api] Let admins export the audit log', hour(5), { repo: '~/projects/api', body: 'As an admin, I want to export the audit log, so that I can hand it to an auditor.\n\n## Requirements\n\n- Add `GET /v1/audit/export`, which returns a CSV file\n- Only admins can call it\n\n## Acceptance criteria\n\n- The file has one row for each event in the dates asked for\n- A member who is not an admin gets 403' }),
  filedDraft('dfiled0002', 437, '[api] Webhook retries ignore the Retry-After header', day(1)),
  filedDraft('dfiled0003', 430, '[web] Show the refund reason on the order page', day(3), { skill: 'docify:ticket-write' }),
  filedDraft('dfiled0004', 420, '[api] Rate limit the webhook sender', day(6)),
]
const FIELDS = (() => {
  const option = (id, name) => ({ id, name })
  const f = (id, name, o = {}) => ({ id, name, required: false, multi: false, options: [], ...o })
  const main = [
    f('priority', 'Priority', { options: [option('1', 'Highest'), option('2', 'High'), option('3', 'Medium'), option('4', 'Low')] }),
    f('components', 'Components', { multi: true, required: true, options: [option('201', 'Billing'), option('202', 'Checkout'), option('203', 'Orders')] }),
    f('labels', 'Labels', { multi: true }),
    f('customfield_10001', 'Team', { kind: 'team' }),
    f('customfield_10061', 'Severity', { kind: 'choice', required: true, options: [option('301', 'Critical'), option('302', 'Major'), option('303', 'Minor')] }),
  ]
  const extra = [
    f('customfield_10070', 'Browser', { kind: 'choice', options: [option('401', 'Chrome'), option('402', 'Firefox')] }), f('customfield_10071', 'Customer', { kind: 'text' }), f('customfield_10072', 'Orders hit', { kind: 'number' }), f('duedate', 'Due date', { kind: 'date' }),
    f('customfield_10073', 'Goes live', { kind: 'datetime' }), f('customfield_10074', 'Markets', { kind: 'words', multi: true }), f('assignee', 'Assignee', { kind: 'person' }), f('customfield_10075', 'Watchers', { kind: 'person', multi: true }), f('parent', 'Parent', { kind: 'issue' }),
  ].map(x => ({ ...x, isExtra: true }))
  const fields = [...main, ...extra]
  return {
    project: 'ENG', types: [{ id: '10001', name: 'Story', fields }, { id: '10002', name: 'Bug', fields: [...fields, f('customfield_10080', 'Root cause', { required: true, multi: true })] }, { id: '10003', name: 'Task', fields }],
    sprints: [{ id: '42', name: 'Sprint 42', state: 'active' }, { id: '43', name: 'Sprint 43', state: 'future' }, { id: '44', name: 'Sprint 44', state: 'future' }], defaults: { customfield_10001: 't-pay' }, teams: [{ id: 't-pay', name: 'Payments' }, { id: 't-web', name: 'Web platform' }, { id: 't-ops', name: 'Operations' }],
  }
})()
const NONE = { status: 204, type: '', body: null }
const newest = drafts => [...drafts].sort((a, b) => b.updatedAt - a.updatedAt)
const put = (w, drafts) => { w.replies['GET /v1/tickets/drafts'] = ok({ drafts: newest(drafts), unseen: drafts.filter(d => d.isUnseen).length }) }
const swap = d => [...all().map(x => (x.id === d.id ? d : x)), ...filed()]
const reread = (t, drafts) => { t.reply('GET /v1/tickets/drafts', ok({ drafts: newest(drafts), unseen: drafts.filter(d => d.isUnseen).length })) }

const pictures = t => t.page.evaluate(() => {
  const real = window.getComputedStyle.bind(window)
  window.getComputedStyle = (el, part) => {
    const style = real(el, part)
    return el.localName === 'option' ? new Proxy(style, { get: (x, key) => (key === 'getPropertyValue' ? name => x.getPropertyValue(name).replaceAll('"', "'") : typeof x[key] === 'function' ? x[key].bind(x) : x[key]) }) : style
  }
  window.fetch = async src => {
    const img = [...document.images].find(i => i.src === src)
    const canvas = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight })
    canvas.getContext('2d').drawImage(img, 0, 0)
    return new Response(await new Promise(done => canvas.toBlob(done, 'image/png')))
  }
})
const opened = (id, then) => async t => {
  await pictures(t)
  await t.page.locator(`[data-draft=${id}]`).click()
  await t.settle(350)
  await then?.(t)
}
const create = async t => { await pictures(t); await t.button('Create ticket').click() }
const ASK = 'Customers want their invoices as a PDF. Add a download button to each row of the invoices page, like in this picture.'
const writeTask = async (t, text = ASK) => { await create(t); await t.page.getByLabel('Describe the ticket').fill(text) }
const paste = async (t, n = 1) => {
  await t.page.getByLabel('Describe the ticket').evaluate((el, { bytes, n }) => {
    const data = new DataTransfer()
    for (let i = 0; i < n; i++) data.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], `paste-${i + 1}.png`, { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, { bytes: SHOT.bytes, n })
  await t.settle(300)
}
const TOAST = { crop: '[data-testid=toast]', pad: 14, size: [2200, 900] }
const NOTES = { crop: 'section[aria-label="Notes to the agent"]', pad: 12, size: [1440, 1300] }
const ASIDE = 'aside[aria-label=Details]'
const blur = t => t.page.evaluate(() => document.activeElement?.blur())
const markdown = t => t.page.getByRole('radio', { name: 'Markdown' }).click()
const openVersion = (t, label) => t.page.locator('aside[aria-label=Details]').getByRole('button', { name: new RegExp(`^v${label} `) }).click()
const ME = 'dinvoice01'
const only = o => w => put(w, [...all().map(d => (d.id === ME ? invoice(o) : d)), ...filed()])
const edited = () => ({ version: 4, label: '3', body: V3.body.replace('Show a message when', 'Show an error message when'), versions: [...versions(), version(4, '3', min(6), { by: 'you' })], updatedAt: min(6) })
const open2 = n => n.map((x, i) => (i === 1 ? { id: x.id, at: x.at, text: x.text, replyTo: x.replyTo } : x))
const toastOf = (id, title, when, key, reply, act) => ({ id, title, when, ...TOAST, replies: { [key]: reply }, act: opened(ME, act) })
const changeText = async t => { await markdown(t); await t.page.getByLabel('Ticket markdown').fill(V3.body.replace('Show a message when', 'Show an error message when')) }
const save = async t => { await changeText(t); await t.button('Save').click() }
const sendNote = async t => { await t.page.getByLabel('Note to the agent').fill('Add a limit of ten downloads a minute.'); await t.button('Send', { exact: true }).click() }
const submit = t => t.button(/^Submit/).click()
const mic = { 'POST /v1/dictation/sessions': { status: 201, type: 'application/json', body: { id: 's1' } }, 'UPLOAD /v1/dictation/sessions/s1/audio': ok({ text: 'Customers want their invoices as a PDF', isLoud: false }), 'DELETE /v1/dictation/sessions/s1': NONE }
const sound = t => t.page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(); const to = c.createMediaStreamDestination(); const o = c.createOscillator(); o.connect(to); o.start(); return to.stream } })
const dictate = async t => { await sound(t); await create(t); await t.button('Dictate').click() }
const speech = (id, title, when, replies, act) => ({ id, title, when, crop: DIALOG, world: w => w.setting('dictation.on', true), replies: { ...mic, ...replies }, act })
const writerCard = async t => { const card = t.page.locator(ASIDE).getByText('Writer', { exact: true }).locator('..'); await card.evaluate(el => el.setAttribute('id', 'writer-card')) }
const writer = (id, title, when, state, agentId = null) => ({ id, title, when, crop: '#writer-card', pad: 10, world: only({ writer: { state, agentId, name: 'draft-invoice' } }), act: opened(ME, writerCard) })
const RICH = `Refunds in euros are off by a cent for some customers.

## Steps

1. Order for €10.05
2. Refund it
   - Support does this in the back office
   - The customer can't
3. Look at the bank statement

> The customer was told €10.05 and got €10.04. *Support, December 12*

| Amount | Expected | Got |
| --- | --- | --- |
| €10.05 | €10.05 | €10.04 |
| €7.35 | €7.35 | €7.34 |

\`\`\`ts
const cents = Math.floor(amount * 100)
\`\`\`

See [the rounding rules](https://docs.acme.dev/rounding).`

export default {
  id: 'drafts', name: 'Tickets: drafts', prefix: 'Draft', hash: list,
  world: w => {
    ticketsWorld(w)
    addAgents(w, agent({ id: 'w-status', title: 'draft-status', repo: 'web', role: 'writer', draftWriter: true, state: 'working', stateSince: min(1), since: min(2), prompt: '/dominus:ticket-write write draft dstatus001' }))
    put(w, [...all(), ...filed()])
    for (const s of w.settings.sections) for (const row of s.rows) if (row.key === 'tickets.write.skill') row.choices = [{ value: SKILL, label: 'ticket-write (Dominus)' }, { value: 'docify:ticket-write', label: 'ticket-write (docify)' }]
    w.replies['GET /v1/tickets/fields'] = ok(FIELDS)
    w.replies['POST /v1/tickets/drafts/*/seen'] = NONE
    w.replies['GET /v1/tickets/drafts/*/images/*'] = SHOT
    w.replies['GET /v1/tickets/drafts/*/versions/*'] = ({ path }) => { const n = Number(path.split('/').pop()); return ok({ n, by: 'agent', at: versions()[n - 1].at, why: versions()[n - 1].why, ...VERSIONS[n] }) }
  },
  sections: [
    {
      id: 'list', title: 'Your drafts', about: 'The Drafts tab of Tickets holds the tickets an agent wrote for you. Nothing reaches Jira until you submit one.', code: CODE,
      boards: [
        { id: 'Cards', title: 'Drafts as cards', when: 'You have drafts in every state. One you have not seen yet has a green border and the word new.' },
        { id: 'List', title: 'Drafts as a list', when: 'You switched the layout to List. Dominus remembers it.', world: w => { w.storage.local['dominus.drafts.layout'] = 'list' } },
        { id: 'Card-Hover', title: 'Pointer on a draft', when: 'The draft under the pointer gets a green border.', crop: '[data-draft=dstatus001]', pad: 12, hover: true, act: async t => { await t.page.locator('[data-draft=dstatus001]').hover(); await t.settle(250) } },
        { id: 'History', title: 'Submitted tickets', when: 'You switched from Drafts to History.', hash: history },
        { id: 'Empty', title: 'No drafts', when: 'Nothing is waiting for you.', world: w => put(w, []) },
        { id: 'History-Empty', title: 'Nothing submitted yet', when: 'You opened History before submitting a first draft.', hash: history, crop: 'main', world: w => put(w, []) },
        { id: 'Loading', title: 'Reading the drafts', when: 'The drafts are still being read.', replies: { 'GET /v1/tickets/drafts': PENDING } },
        { id: 'Down', title: 'The drafts could not be read', when: 'The background service does not answer.', replies: { 'GET /v1/tickets/drafts': DOWN } },
      ],
    },
    {
      id: 'create', title: 'Create a ticket', about: 'Create ticket at the top of Tickets asks what the ticket should do. An agent reads the code and writes the draft.', code: ['screens/drafts.tsx', 'dictation/promptbox.tsx'],
      boards: [
        { id: 'Form', title: 'The form', when: 'You pressed Create ticket.', act: create },
        { id: 'Form-Skill', title: 'Pick a skill', when: 'You opened Written with. It lists the ticket skills you have installed.', crop: DIALOG, act: async t => { await create(t); await t.page.getByLabel('Skill').click() } },
        { id: 'Form-Repo', title: 'Pick a repo', when: 'You opened Repo it reads.', act: async t => { await create(t); await t.page.getByLabel('Repo', { exact: true }).click() } },
        { id: 'Form-Filled', title: 'Described, with pictures', when: 'You wrote what you want, pasted two pictures and picked another skill and a repo.', crop: DIALOG, act: async t => { await writeTask(t); await paste(t, 2); await t.page.getByLabel('Skill').selectOption('docify:ticket-write'); await t.page.getByLabel('Repo', { exact: true }).selectOption(`${HOME}/web`); await blur(t) } },
        { id: 'Form-Image', title: 'A pasted picture, opened', when: 'You clicked the small picture in the form.', act: async t => { await writeTask(t); await paste(t); await t.button('Open Image #1').click(); await blur(t) } },
        { id: 'Form-Starting', title: 'Starting the writer', when: 'You pressed Write draft and Claude has not started yet.', crop: DIALOG, replies: { 'POST /v1/tickets/drafts': PENDING }, act: async t => { await writeTask(t); await t.page.locator('[role=dialog]').getByRole('button', { name: 'Write draft' }).click() } },
        speech('Form-Mic', 'Dictation available', 'Dictation is on in Settings, so the box has a microphone.', {}, create),
        speech('Form-Mic-Starting', 'Starting the microphone', 'You pressed the microphone and it is not ready yet.', { 'POST /v1/dictation/sessions': PENDING }, dictate),
        speech('Form-Dictating', 'Dictating', 'You pressed the microphone and are talking. The words appear as you speak.', {}, async t => { await dictate(t); await t.page.getByText('Recording').waitFor(); await t.settle(900) }),
        speech('Form-Mic-Loud', 'Microphone too loud', 'The sound is so loud that words come out wrong.', { 'UPLOAD /v1/dictation/sessions/s1/audio': ok({ text: 'Customers want their invoices as a PDF', isLoud: true }) }, async t => { await dictate(t); await t.page.getByText('too loud').waitFor() }),
        speech('Form-Mic-Finishing', 'Writing out the last words', 'You stopped the microphone and the last words are still being written out.', { 'POST /v1/dictation/sessions/*/finish': PENDING }, async t => { await dictate(t); await t.page.getByText('Recording').waitFor(); await t.settle(700); await t.button('Stop dictating').click(); await t.page.getByText('Transcribing…').waitFor() }),
        speech('Form-Mic-Blocked', 'Microphone blocked', 'The system does not let Dominus use the microphone.', {}, async t => { await t.page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) }); await create(t); await t.button('Dictate').click(); await t.page.getByRole('alert').waitFor() }),
        speech('Form-Mic-Missing', 'No microphone', 'No microphone is connected.', {}, async t => { await t.page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Requested device not found', 'NotFoundError')) }); await create(t); await t.button('Dictate').click(); await t.page.getByRole('alert').waitFor() }),
        speech('Form-Mic-Busy', 'Microphone in use', 'Another app holds the microphone.', {}, async t => { await t.page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Could not start audio source', 'NotReadableError')) }); await create(t); await t.button('Dictate').click(); await t.page.getByRole('alert').waitFor() }),
        speech('Form-Mic-No-Model', 'No speech model', 'Dictation is on, and its speech model was never downloaded.', { 'POST /v1/dictation/sessions': fail(409, "The speech model isn’t installed. Get it in Settings › Dictation.") }, async t => { await dictate(t); await t.page.getByRole('alert').waitFor() }),
        speech('Form-Mic-Failed', 'Speech engine stopped', 'The speech engine crashed while you were talking.', { 'UPLOAD /v1/dictation/sessions/s1/audio': fail(502, 'The speech engine stopped.') }, async t => { await dictate(t); await t.page.getByRole('alert').waitFor() }),
        { id: 'Form-Refused', title: 'Not started: toast', when: 'The skill you picked was removed. What you wrote stays in the form.', replies: { 'POST /v1/tickets/drafts': fail(409, "the skill docify:ticket-write isn’t installed") }, act: async t => { await writeTask(t); await t.page.getByLabel('Skill').selectOption('docify:ticket-write'); await t.page.locator('[role=dialog]').getByRole('button', { name: 'Write draft' }).click() } },
        { id: 'Form-No-Board', title: 'Not started, no board', when: 'The board was removed in another window.', ...TOAST, replies: { 'POST /v1/tickets/drafts': fail(409, 'choose a board in Tickets first') }, act: async t => { await writeTask(t); await t.page.locator('[role=dialog]').getByRole('button', { name: 'Write draft' }).click() } },
        { id: 'Form-No-Folder', title: 'Not started, the repo is gone', when: 'The folder of the repo was moved or deleted.', ...TOAST, replies: { 'POST /v1/tickets/drafts': fail(409, "~/projects/web isn’t a folder") }, act: async t => { await writeTask(t); await t.page.locator('[role=dialog]').getByRole('button', { name: 'Write draft' }).click() } },
        { id: 'Form-No-Claude', title: 'Not started, Claude is not there', when: 'The claude command could not be run.', ...TOAST, replies: { 'POST /v1/tickets/drafts': fail(409, 'spawn claude ENOENT') }, act: async t => { await writeTask(t); await t.page.locator('[role=dialog]').getByRole('button', { name: 'Write draft' }).click() } },
        { id: 'Form-Untrusted', title: 'Held, the repo is not trusted', when: 'Claude has not been told to trust the folder yet.', ...TOAST, replies: { 'POST /v1/tickets/drafts': fail(409, "Claude doesn’t trust ~/projects/web yet. Trust it on the Board to start Customers want their invoices as a PDF.") }, act: async t => { await writeTask(t); await t.page.locator('[role=dialog]').getByRole('button', { name: 'Write draft' }).click() } },
        { id: 'Form-Image-Refused', title: 'Picture not added: toast', when: 'The pasted picture could not be saved.', replies: { 'UPLOAD /v1/images?for=ticket': fail(500, 'Couldn’t save the image: ENOSPC: no space left on device, write') }, act: async t => { await writeTask(t); await paste(t) } },
        { id: 'Form-Not-Image', title: 'Picture of a kind we cannot take', when: 'You pasted an SVG or another kind of picture.', ...TOAST, replies: { 'UPLOAD /v1/images?for=ticket': fail(415, 'Send a PNG, JPEG, GIF or WebP image.') }, act: async t => { await writeTask(t); await paste(t) } },
      ],
    },
    {
      id: 'read', title: 'Read a draft', about: 'Click a draft to open it. The left and right arrow keys go to the draft before and after it.', code: CARD,
      boards: [
        { id: 'Writing', title: 'Being written', when: 'The agent is reading the code and has not saved a first version.', act: opened('dstatus001') },
        writer('Writer-Starting', 'Writer starting', 'The agent was started a moment ago.', 'starting'),
        writer('Writer-Needs-You', 'Writer needs you', 'The agent has a question. Open goes to its session.', 'needs', 'w-status'),
        writer('Writer-Ended', 'Writer ended', 'The agent’s session is closed. Your next note starts a new one.', 'ended'),
        { id: 'Ready', title: 'Ready to review', when: 'The agent wrote the ticket and waits for your notes. The arrows show there are drafts on both sides.', act: opened(ME) },
        { id: 'Ready-Rich', title: 'A draft with a table and code', when: 'The agent used steps, a quote, a table, code and a link.', world: only({ title: '[billing] Refunds in euros are off by a cent', body: RICH, images: [], notes: [], version: 1, label: '1', versions: [version(1, '1', min(18))] }), act: opened(ME) },
        { id: 'Image', title: 'A picture opened', when: 'You clicked the first of the two pictures.', act: opened(ME, async t => { await t.button(/^Open screenshot 1/).click(); await blur(t) }) },
        { id: 'Image-Gone', title: 'A picture that is gone', when: 'The file was deleted, so the draft shows its name and the small picture shows a cross.', replies: { 'GET /v1/tickets/drafts/*/images/*': fail(404, 'image 0 of draft dinvoice01 can\'t be read') }, act: opened(ME, async t => { await t.button(/^Open screenshot 1/).click(); await blur(t) }) },
      ],
    },
    {
      id: 'edit', title: 'Change it yourself', about: 'The Markdown view lets you edit the title and the text. Saving makes a new version.', code: CARD,
      boards: [
        { id: 'Markdown', title: 'The Markdown view', when: 'You switched to Markdown and changed nothing yet.', act: opened(ME, markdown) },
        { id: 'Edit', title: 'An edit not saved yet', when: 'You changed the text in the Markdown view. Submit waits until you save or revert.', act: opened(ME, async t => { await markdown(t); await t.page.getByLabel('Ticket markdown').fill(V3.body.replace('Show a message when', 'Show an error message when')); await blur(t); await t.page.getByRole('button', { name: 'Save' }).scrollIntoViewIfNeeded() }) },
        { id: 'Edited', title: 'Your edit, saved as a version', when: 'You saved your change. It shows as your edit in the history, and the threads of version 2 are closed.', world: only(edited()), act: opened(ME, async t => { await t.page.getByLabel('Note to the agent').scrollIntoViewIfNeeded() }) },
        { id: 'Edit-Refused', title: 'Edit refused: toast', when: 'You cleared the title and pressed Save.', replies: { 'PUT /v1/tickets/drafts/*': fail(422, 'title is empty') }, act: opened(ME, async t => { await markdown(t); await t.page.getByLabel('Title', { exact: true }).fill(''); await t.button('Save').click() }) },
        toastOf('Edit-Stale', 'Edit refused, newer version', 'The agent saved a new version at the same moment.', 'PUT /v1/tickets/drafts/*', fail(409, 'the draft changed to v3 while you edited it'), save),
        toastOf('Edit-Long-Title', 'Edit refused, title too long', 'Jira takes at most 255 characters in a title.', 'PUT /v1/tickets/drafts/*', fail(422, 'title is over 255 characters'), save),
        toastOf('Edit-Long-Body', 'Edit refused, text too long', 'You pasted a very long text.', 'PUT /v1/tickets/drafts/*', fail(422, 'body is over 32000 characters'), save),
        toastOf('Edit-Filing', 'Edit refused, being filed', 'The draft was submitted from another window.', 'PUT /v1/tickets/drafts/*', fail(409, 'This draft is being submitted'), save),
      ],
    },
    {
      id: 'notes', title: 'Ask for a change', about: 'A note tells the agent what to change, in the whole draft or in the part you selected. Each note makes a new version.', code: ['screens/draft-notes.tsx', 'screens/draft-threads.ts', 'screens/draft-card.tsx'],
      boards: [
        { id: 'Note-Part', title: 'A note on one part', when: 'You selected a line of the draft, so the note is about that line.', act: opened(ME, async t => {
          await t.page.getByText("Show a message when the PDF can’t be made").click({ clickCount: 3 })
          const box = t.page.getByLabel('Note to the agent'); await box.fill('Say what the message is.'); await box.scrollIntoViewIfNeeded()
        }) },
        { id: 'Note-Part-Markdown', title: 'A note on part of the Markdown', when: 'You selected words in the Markdown view, so the note is about them.', act: opened(ME, async t => {
          await markdown(t)
          await t.page.getByLabel('Ticket markdown').evaluate(el => { const at = el.value.indexOf('A draft invoice'); el.focus(); el.setSelectionRange(at, el.value.length); el.dispatchEvent(new Event('select', { bubbles: true })) })
          const box = t.page.getByLabel('Note to the agent'); await box.fill('What does the row show then?'); await box.scrollIntoViewIfNeeded()
        }) },
        { id: 'Note-Sent', title: 'Note sent: toast', when: 'You sent a note on the whole draft. The agent works on it and the draft says so.', act: opened(ME, async t => {
          t.reply('POST /v1/tickets/drafts/*/notes', () => { reread(t, swap(invoice({ state: 'revising', updatedAt: min(0), writer: { state: 'working', agentId: 'w-status', name: 'draft-invoice' }, notes: [...notes(), { id: 'n3', at: min(0), text: 'Add a limit of ten downloads a minute.' }] }))); return said(true, 'Sent to the writer') })
          const box = t.page.getByLabel('Note to the agent'); await box.fill('Add a limit of ten downloads a minute.'); await t.button('Send', { exact: true }).click(); await t.settle(300); await blur(t); await box.scrollIntoViewIfNeeded()
        }) },
        { id: 'Reply', title: 'Reply in a thread', when: 'You pressed Reply under the agent’s answer.', ...NOTES, act: opened(ME, async t => { await t.page.locator('.draft-thread > .quiet-link').last().click(); await t.page.getByLabel('Reply to the agent').fill('Does that cover invoices in other languages?') }) },
        { id: 'No-Notes', title: 'No notes yet', when: 'The agent gave no reason for its first version and you have not written a note.', ...NOTES, act: opened('dapikeys01') },
        { id: 'Note-Unchanged', title: 'Answered without a change', when: 'The agent answered your note and left the draft as it was.', ...NOTES, world: only({ notes: [{ id: 'nu', at: min(30), text: 'Does the PDF show tax?', answered: { at: min(26), version: 3, reply: '' } }] }), act: opened(ME) },
        toastOf('Note-Refused', 'Note kept, writer not started', 'Your note is saved, and the agent that should answer it could not start.', 'POST /v1/tickets/drafts/*/notes', said(false, 'spawn claude ENOENT'), sendNote),
        toastOf('Note-Filing', 'Note refused, being filed', 'The draft was submitted from another window.', 'POST /v1/tickets/drafts/*/notes', said(false, `${ME} is being filed`), sendNote),
      ],
    },
    {
      id: 'versions', title: 'Compare versions', about: 'Every note and every edit makes a version. Open an old one from the history, or show what changed.', code: ['screens/draft-card.tsx', 'markdowndiff.ts'],
      boards: [
        { id: 'Version-Old', title: 'An older version', when: 'You opened version 1 from the history. You can restore it or ask for changes from there.', act: opened(ME, t => openVersion(t, '1')) },
        { id: 'Version-Later', title: 'Older notes, answered later', when: 'You opened version 2. Two notes were open then, and the agent answered them after it.', ...NOTES, world: only({ notes: [{ id: 'na', at: min(125), text: 'What is the file called?', answered: { at: min(40), version: 3, reply: 'It’s named after the invoice.' } }, { id: 'nb', at: min(122), text: 'Is there a size limit?', answered: { at: min(35), version: 3, reply: 'No.' } }] }), act: opened(ME, t => openVersion(t, '2')) },
        { id: 'Version-No-Notes', title: 'Older version without notes', when: 'You opened a version nobody had written a note on.', ...NOTES, world: only({ notes: [], versions: versions().map(v => ({ ...v, why: v.n === 1 ? '' : v.why })) }), act: opened(ME, t => openVersion(t, '1')) },
        { id: 'Version-Loading', title: 'Opening an older version', when: 'You clicked version 1 and its text has not arrived yet.', replies: { 'GET /v1/tickets/drafts/*/versions/*': PENDING }, act: opened(ME, t => openVersion(t, '1')) },
        { id: 'Version-Unread', title: 'An older version that cannot be read', when: 'The service could not send version 1. The draft keeps saying it is loading, and the reason is in the banner behind it.', replies: { 'GET /v1/tickets/drafts/*/versions/*': fail(404, `no v1 of draft ${ME}`) }, act: opened(ME, t => openVersion(t, '1')) },
        { id: 'Version-Waiting', title: 'Older version, agent still answering', when: 'You opened version 1 while your last note waits for an answer, so you cannot write another from here.', world: only({ state: 'revising', notes: open2(notes()), versions: versions(), writer: { state: 'working', agentId: 'w-status', name: 'draft-invoice' } }), act: opened(ME, t => openVersion(t, '1')) },
        { id: 'Version-Unsaved', title: 'Older version, your edit not saved', when: 'You opened version 1 with an unsaved edit. Save or revert it before you go on from here.', act: opened(ME, async t => { await changeText(t); await openVersion(t, '1') }) },
        { id: 'Diff', title: 'What changed', when: 'You opened version 2 and pressed Show diff to compare it with version 1.', act: opened(ME, async t => { await openVersion(t, '2'); await t.button('Show diff').click() }) },
        { id: 'Diff-Same', title: 'Nothing changed', when: 'The agent saved the same title and text again.', replies: { 'GET /v1/tickets/drafts/*/versions/*': ok({ n: 2, by: 'agent', at: hour(2), why: WHY, ...V3 }) }, act: opened(ME, t => t.button('Show diff').click()) },
        { id: 'Diff-Loading', title: 'Reading the version to compare with', when: 'You pressed Show diff and version 2 has not arrived yet.', replies: { 'GET /v1/tickets/drafts/*/versions/*': PENDING }, act: opened(ME, t => t.button('Show diff').click()) },
        { id: 'Diff-Failed', title: 'The older version cannot be read', when: 'The service lost the version to compare with.', replies: { 'GET /v1/tickets/drafts/*/versions/*': fail(404, `no v2 of draft ${ME}`) }, act: opened(ME, t => t.button('Show diff').click()) },
      ],
    },
    {
      id: 'fields', title: 'Set its fields', about: 'The right side holds the Jira fields for the ticket’s type. A required field with no value has a red border.', code: ['screens/choicepick.tsx', 'screens/draft-card.tsx'],
      boards: [
        { id: 'Fields', title: 'Every field, two still missing', when: 'You pressed Show more fields on a draft with no component or severity.', size: [1440, 1320], crop: 'aside[aria-label=Details]', act: opened('dapikeys01', t => t.button(/^Show \d+ more field/).click()) },
        { id: 'Fields-Unset', title: 'A field Dominus cannot set', when: 'The Bug type requires a field of a kind that Dominus does not know, so you have to set it in Jira.', crop: '.draft-fields', pad: 14, world: w => put(w, all().map(d => (d.id === 'dapikeys01' ? { ...d, fields: { ...d.fields, type: '10002', components: ['202'], custom: { customfield_10061: '303' } } } : d))), act: opened('dapikeys01') },
        { id: 'Fields-Filled', title: 'All fields, filled in', when: 'A field with a value stays in view, even when the others are hidden. One value is no longer in Jira’s list.', crop: '.draft-fields', pad: 14, world: only({ fields: { ...invoice().fields, sprint: '43', custom: { customfield_10001: 't-old-9f31', customfield_10061: '302', customfield_10071: 'Northwind', customfield_10072: '14', duedate: '2027-01-15', customfield_10074: 'de fr', assignee: 'amy', parent: 'ENG-374' } } }), act: opened(ME) },
        { id: 'Fields-Saving', title: 'Saving a field', when: 'You changed the priority. The fields wait until it is saved.', crop: ASIDE, replies: { 'PUT /v1/tickets/drafts/*': PENDING }, act: opened(ME, t => t.page.getByLabel('Priority').selectOption('1')) },
        { id: 'Fields-Refused', title: 'Field not saved', when: 'The agent saved a new version at the same moment.', ...TOAST, replies: { 'PUT /v1/tickets/drafts/*': fail(409, 'the draft changed to v3 while you edited it') }, act: opened(ME, t => t.page.getByLabel('Priority').selectOption('1')) },
        { id: 'Fields-Pick', title: 'Pick a team', when: 'You opened the Team field. The first choice comes from Settings.', act: opened(ME, t => t.page.getByLabel('Team', { exact: true }).click()) },
        { id: 'Fields-Pick-Type', title: 'Pick a type', when: 'You opened the Type field. Each type can have other fields.', crop: ASIDE, act: opened(ME, t => t.page.getByLabel('Type', { exact: true }).click()) },
        { id: 'Fields-Pick-Sprint', title: 'Pick a sprint', when: 'You opened the Sprint field. Backlog puts the ticket outside a sprint.', crop: ASIDE, act: opened(ME, t => t.page.getByLabel('Sprint', { exact: true }).click()) },
        { id: 'Fields-Pick-Priority', title: 'Pick a priority', when: 'You opened the Priority field.', crop: ASIDE, act: opened(ME, t => t.page.getByLabel('Priority', { exact: true }).click()) },
        { id: 'Fields-Loading', title: 'Reading Jira’s fields', when: 'Jira has not said yet which fields the project has.', crop: ASIDE, replies: { 'GET /v1/tickets/fields': PENDING }, act: opened(ME) },
        { id: 'Fields-Unread', title: 'Jira’s fields could not be read', when: 'Jira did not say which fields the project has, so you cannot change them here.', replies: { 'GET /v1/tickets/fields': fail(409, 'HTTP 403 on /ex/jira/4f1c/rest/api/3/issue/createmeta/ENG/issuetypes') }, act: opened(ME) },
      ],
    },
    {
      id: 'file', title: 'Submit it to Jira', about: 'Submit puts the ticket on your board, in the sprint you picked, with its pictures.', code: CARD,
      boards: [
        { id: 'Filing', title: 'Submitting', when: 'Jira is making the ticket.', world: w => put(w, swap(invoice({ id: 'dsearch001', state: 'filing' }))), act: opened('dsearch001') },
        { id: 'Refused', title: 'Jira refused it', when: 'Severity is required and has no value. The draft stays as it was.', world: w => put(w, swap(invoice({ id: 'dcoupons01', title: '[api] Refuse a coupon that has expired, and say why at checkout', body: 'As a shopper, I want to know why my coupon doesn’t work, so that I can pick another.\n\n## Requirements\n\n- Refuse a coupon after its last day\n- Say that it expired, and on which day', images: [], notes: [], version: 1, label: '1', versions: [version(1, '1', min(50))], state: 'refused', refused: { at: min(25), err: 'HTTP 400 on /ex/jira/4f1c/rest/api/2/issue: Severity is required.', fields: ['customfield_10061'] }, fields: { type: '10001', components: ['202'] } }))), act: opened('dcoupons01') },
        { id: 'Refused-Toast', title: 'Jira just refused it: toast', when: 'You pressed Submit and Jira said no.', act: opened(ME, async t => { t.reply('POST /v1/tickets/drafts/*/file', () => { reread(t, swap(invoice({ state: 'refused', refused: { at: min(0), err: "HTTP 400 on /ex/jira/4f1c/rest/api/2/issue: Field 'labels' cannot be set. It is not on the appropriate screen, or unknown.", fields: ['labels'] } }))); return said(false, "HTTP 400 on /ex/jira/4f1c/rest/api/2/issue: Field 'labels' cannot be set. It is not on the appropriate screen, or unknown.") }); await submit(t) }) },
        { id: 'Refused-Missing', title: 'Refused, a field is empty', when: 'Dominus checked the required fields before it asked Jira.', crop: '[data-refused]', pad: 12, world: only({ state: 'refused', refused: { at: min(3), err: 'set Severity first' } }), act: opened(ME) },
        { id: 'Refused-Type', title: 'Refused, no type', when: 'The ticket has no type yet.', crop: '[data-refused]', pad: 12, world: only({ state: 'refused', refused: { at: min(3), err: 'pick a type' } }), act: opened(ME) },
        { id: 'Refused-Person', title: 'Refused, the person is not known', when: 'You typed a name that several people have.', crop: '[data-refused]', pad: 12, world: only({ state: 'refused', refused: { at: min(3), err: 'Assignee: 2 people match sam: use their email' } }), act: opened(ME) },
        { id: 'Refused-Offline', title: 'Refused, Jira did not answer', when: 'The call to Jira timed out.', crop: '[data-refused]', pad: 12, world: only({ state: 'refused', refused: { at: min(3), err: "Jira didn’t answer on /ex/jira/4f1c/rest/api/2/issue: timed out after 20 s" } }), act: opened(ME) },
        { id: 'Refused-Stopped', title: 'Refused, Dominus stopped', when: 'Dominus was closed while it submitted the ticket, so it may exist in Jira.', crop: '[data-refused]', pad: 12, world: only({ state: 'refused', refused: { at: min(3), err: 'Dominus stopped while it was filing. Check the tracker before you submit it again.' } }), act: opened(ME) },
        toastOf('File-Stale', 'Not filed, newer version', 'The agent saved a new version after you looked.', 'POST /v1/tickets/drafts/*/file', said(false, 'the draft changed to v3 since you looked'), submit),
        toastOf('File-Twice', 'Not filed, already on its way', 'You submitted the same draft from another window.', 'POST /v1/tickets/drafts/*/file', said(false, `${ME} is already being filed`), submit),
        toastOf('File-No-Login', 'Not filed, no login', 'The Jira login was cleared in Settings.', 'POST /v1/tickets/drafts/*/file', said(false, 'set up the Jira login and board in Tickets first'), submit),
        { id: 'Filed-Toast', title: 'Filed: toast', when: 'Jira made the ticket. The draft closes and moves to History.', act: opened(ME, async t => {
          t.reply('POST /v1/tickets/drafts/*/file', () => { reread(t, swap(invoice({ state: 'filed', updatedAt: min(0), filed: { key: 'ENG-440', url: 'https://acme.atlassian.net/browse/ENG-440', at: min(0), attached: 2 } }))); return said(true, 'Submitted as ENG-440') })
          await t.button('Submit to Jira').click()
        }) },
        { id: 'Filed', title: 'A submitted draft, opened', when: 'You opened a ticket from History. It can only be read here.', hash: history, act: opened('dfiled0001') },
        { id: 'Filed-Version', title: 'An older version of a submitted draft', when: 'You opened version 1 of a submitted draft. It cannot be restored, and its notes are closed.', hash: history, world: w => put(w, [...all().filter(d => d.id !== ME), ...filed(), invoice({ state: 'filed', updatedAt: hour(1), filed: { key: 'ENG-440', url: 'https://acme.atlassian.net/browse/ENG-440', at: hour(1), attached: 2 }, writer: { state: 'ended', agentId: null, name: 'draft-invoice' }, versions: versions().map(v => ({ ...v, at: v.at - 7_200_000 })), notes: [] })]), act: opened(ME, t => openVersion(t, '1')) },
        { id: 'Filed-Link-Refused', title: 'Jira did not open', when: 'You pressed Open in Jira and the system could not open a browser.', ...TOAST, hash: history, world: w => { w.open.url = 'Failed to open path' }, act: opened('dfiled0001', t => t.button(/^Open in Jira/).click()) },
      ],
    },
    {
      id: 'discard', title: 'Discard a draft', about: 'Discard draft at the bottom of the right side deletes the draft at once. There is no question first and no message after.', code: CARD,
      boards: [
        { id: 'Discarded', title: 'Draft discarded', when: 'You discarded the invoice draft. It closed and left the list.', act: opened(ME, async t => { t.reply('DELETE /v1/tickets/drafts/*', () => { reread(t, [...all().filter(d => d.id !== ME), ...filed()]); return NONE }); await t.button('Discard draft').click(); await t.button('Discard', { exact: true }).click() }) },
        { id: 'Discard-Ask', title: 'Asked first', when: 'You pressed Discard draft.', act: opened(ME, t => t.button('Discard draft').click()) },
        toastOf('Discard-Refused', 'Not discarded', 'The draft was already deleted in another window.', 'DELETE /v1/tickets/drafts/*', fail(404, `no draft ${ME}`), async t => { await t.button('Discard draft').click(); await t.button('Discard', { exact: true }).click() }),
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows', about: 'The main window goes down to 960 pixels wide. Tickets in its own window can be narrower.', code: [...CODE, ...CARD],
      boards: [
        { id: 'Narrow', title: 'Smallest main window', when: 'You opened a draft in a small main window.', size: [960, 600], act: opened(ME) },
        { id: 'Pop-Cards', title: 'Own window, cards', when: 'You opened the drafts in the narrowest Tickets window.', size: [420, 640], hash: 'pop/page/tickets', act: async t => { await t.page.getByRole('tab', { name: /Drafts/ }).click(); await blur(t) } },
        { id: 'Pop-List', title: 'Own window, list', when: 'The list keeps the width of its columns, so the titles lose their room.', size: [600, 640], hash: 'pop/page/tickets', world: w => { w.storage.local['dominus.drafts.layout'] = 'list' }, act: async t => { await t.page.getByRole('tab', { name: /Drafts/ }).click(); await blur(t) } },
        { id: 'Pop-Narrow', title: 'Own window, narrow', when: 'You opened a draft in a narrow Tickets window. The fields keep their width and the text gets what is left.', size: [600, 720], hash: 'pop/page/tickets', act: async t => { await t.page.getByRole('tab', { name: /Drafts/ }).click(); await t.settle(150); await opened(ME, blur)(t) } },
      ],
    },
  ],
}
