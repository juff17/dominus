// The jira kind: a tester's or worker's comment is posted by dominusd
// itself, exactly as approved, with its screenshots. Jira is a fake fetch
// that records every request; nothing reaches a real site. Ported from the
// Jira cases of the dominus plugin's test_skill_approvals.py.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { clock } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { config, jira, names, wiki } from './jira.ts'
import type { Exec, Fetch, ProposeCx, Stored } from './types.ts'
import { ProposeError } from './types.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-jira-'))

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('0'.repeat(32))])
const TOKEN = 'not-a-real-token'
const CLASSIC = `JIRA_SITE=https://acme.atlassian.net\nJIRA_EMAIL=me@example.com\nJIRA_API_TOKEN='${TOKEN}'  # fake\nJIRA_TOKEN_KIND=classic\n`

const noExec: Exec = async () => ({ ok: false, out: '', err: 'nothing here runs programs', exit: 127 })

type Req = { method: string; url: string; headers: Record<string, string>; body?: Uint8Array | string; redirect: string }

// Jira, answering by path: a number fails with that status.
function fakeJira(answers: Record<string, unknown> = {}) {
  const calls: Req[] = []
  const all: Record<string, unknown> = { '/rest/api/2/issue/ENG-412/comment': { id: '10001' }, ...answers }
  const fetch: Fetch = async (url, init) => {
    calls.push({ method: init.method ?? 'GET', url, headers: init.headers, body: init.body, redirect: init.redirect ?? '' })
    const answer = all[new URL(url).pathname] ?? {}
    if (typeof answer === 'number') return { status: answer, ok: answer >= 200 && answer < 300, text: async () => '' }
    return { status: 200, ok: true, text: async () => JSON.stringify(answer) }
  }
  return { calls, fetch, paths: () => calls.map(c => [c.method, new URL(c.url).pathname]) }
}

// A sandbox: the .env, the state folder with a test run's screenshot, and
// proposing and approving as dominusd does.
function box(t: TestContext, envText = CLASSIC) {
  const root = mkdtempSync(join(tmpdir(), 'jira-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const envFile = join(root, '.env')
  writeFileSync(envFile, envText)
  const env: Record<string, string | undefined> = { HOME: root, DOMINUS_ENV_FILE: envFile, XDG_STATE_HOME: join(root, 'state') }
  // Screenshots come from a test run's folder.
  const runs = join(root, 'state', 'agent-hub', 'runs', 'ENG-412', 'test-1')
  mkdirSync(runs, { recursive: true })
  const shot = join(runs, '01-upload.png')
  writeFileSync(shot, PNG)
  let jiraFake = fakeJira()
  const cx = (): ProposeCx => ({ exec: noExec, fetch: jiraFake.fetch, settings: {}, history: () => [], env })
  const propose = async (req: Record<string, unknown>, session = 'test-ENG-412'): Promise<Stored> =>
    ({ ...(await jira.build({ kind: 'jira', ticket: 'ENG-412', ...req }, { session, pane: '', tmux: '' }, cx())), id: 'p1', status: 'pending', at: 1, session }) as Stored
  const approve = (p: Stored) => jira.run(p, { exec: noExec, fetch: jiraFake.fetch, clock: clock(), env })
  return {
    root,
    env,
    envFile,
    runs,
    shot,
    propose,
    approve,
    jira: (answers?: Record<string, unknown>) => (jiraFake = fakeJira(answers)),
    get calls() {
      return jiraFake.calls
    },
  }
}

const refused = (type: string, message: RegExp) => (e: unknown) => {
  assert.ok(e instanceof ProposeError, String(e))
  assert.equal(e.type, type, e.message)
  assert.match(e.message, message)
  return true
}

test('approving posts the approved text and its screenshots, from dominusd’s own copy', async t => {
  const b = box(t)
  const fake = b.jira()
  const p = await b.propose({ body: 'Tested on 3f9a1c2: 12/12 pass.', images: [b.shot] })
  assert.deepEqual([p.kind, p.title, p.key, p.where, p.body], ['jira', 'ENG-412 · Jira comment: 1 screenshot', 'jira:test-ENG-412', 'ENG-412', 'Tested on 3f9a1c2: 12/12 pass.'])
  assert.deepEqual(p.pr, { key: 'jira:ENG-412', url: 'https://acme.atlassian.net/browse/ENG-412', number: 'ENG-412', forge: 'jira', repo: 'ENG-412', ref: '' })
  const [copy] = p.images as string[]
  assert.ok(copy.startsWith(join(b.root, 'state', 'agent-hub', 'images', 'proposals')), copy)
  assert.equal(basename(copy), '01-upload.png', 'kept under its own name, which it is attached under')
  assert.deepEqual(readFileSync(copy), PNG)
  assert.deepEqual(p.image_sources, [realpathSync(b.shot)])
  assert.equal(fake.calls.length, 0, 'nothing goes to Jira until it’s approved')
  // The agent may delete its own once it's proposed.
  unlinkSync(b.shot)
  const edited = 'Tested on **3f9a1c2**: all 12 cases pass.\n\n![The upload page](01-upload.png)'
  assert.deepEqual(await b.approve({ ...p, body: edited }), { message: 'Posted to ENG-412', extra: { url: 'https://acme.atlassian.net/browse/ENG-412?focusedCommentId=10001' } })
  assert.deepEqual(fake.paths(), [
    ['GET', '/rest/api/2/issue/ENG-412'],
    ['POST', '/rest/api/2/issue/ENG-412/attachments'],
    ['POST', '/rest/api/2/issue/ENG-412/comment'],
  ])
  const [, upload, posted] = fake.calls
  assert.equal(upload.headers['X-Atlassian-Token'], 'no-check')
  const sent = Buffer.from(upload.body as Uint8Array)
  assert.ok(sent.includes(Buffer.from('filename="01-upload.png"')))
  assert.ok(sent.includes(Buffer.from('Content-Type: image/png')))
  assert.ok(sent.includes(PNG))
  assert.deepEqual(JSON.parse(String(posted.body)), { body: 'Tested on *3f9a1c2*: all 12 cases pass.\n\n!01-upload.png|thumbnail! _The upload page_' })
  assert.ok(posted.headers.Authorization.startsWith('Basic '))
  assert.ok(fake.calls.every(c => c.redirect === 'manual'), 'a redirect is never followed')
})

test('a comment the text names a screenshot in by the path the agent gave still places it', async t => {
  const b = box(t)
  const fake = b.jira()
  const p = await b.propose({ body: `See ![shot](${b.shot}) above.`, images: [b.shot] })
  await b.approve(p)
  assert.deepEqual(JSON.parse(String(fake.calls.at(-1)?.body)), { body: 'See !01-upload.png|thumbnail! _shot_ above.' })
})

test('a redirect fails rather than carry the token elsewhere', async t => {
  const b = box(t)
  b.jira({ '/rest/api/2/issue/ENG-412/comment': 302 })
  const p = await b.propose({ body: 'Tested.' })
  await assert.rejects(b.approve(p), /^Error: HTTP 302 on \/rest\/api\/2\/issue\/ENG-412\/comment$/)
})

test('the environment wins over .env, as Tickets has it', t => {
  const b = box(t)
  assert.equal(config({ ...b.env, JIRA_SITE: 'https://other.atlassian.net' }).site, 'https://other.atlassian.net')
  rmSync(b.envFile)
  const c = config({ ...b.env, JIRA_SITE: 'x.atlassian.net', JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: 'fake' })
  assert.deepEqual([c.site, c.email, c.kind], ['https://x.atlassian.net', 'me@example.com', 'scoped'], 'no .env needed; the site gets its https')
  assert.throws(() => config(b.env), /^Error: No Jira login: .* can't be read \(ENOENT\)$/)
  writeFileSync(b.envFile, 'JIRA_SITE=https://acme.atlassian.net\n')
  assert.throws(() => config(b.env), /No Jira login: JIRA_EMAIL, JIRA_API_TOKEN not set in /)
})

test('without a login nothing is proposed', async t => {
  const b = box(t, 'JIRA_SITE=https://acme.atlassian.net\n')
  await assert.rejects(b.propose({ body: 'x' }), refused('forge-failed', /No Jira login/))
})

test('two sessions’ comments on one ticket both wait', async t => {
  const b = box(t)
  const tester = await b.propose({ body: 'Evidence.' })
  const worker = await b.propose({ body: 'Blocked.' }, 'work-ENG-412')
  assert.notEqual(tester.key, worker.key)
  assert.equal(tester.pr.key, worker.pr.key)
})

test('a scoped token goes through the gateway, and tenant_info is asked without it', async t => {
  const b = box(t, 'JIRA_SITE=acme.atlassian.net\nJIRA_EMAIL=me@example.com\nJIRA_API_TOKEN=fake\n')
  const fake = b.jira({ '/_edge/tenant_info': { cloudId: 'c-123' }, '/ex/jira/c-123/rest/api/2/issue/ENG-412/comment': { id: '7' } })
  const p = await b.propose({ body: 'Tested.' })
  assert.equal(p.pr.url, 'https://acme.atlassian.net/browse/ENG-412')
  assert.deepEqual(await b.approve(p), { message: 'Posted to ENG-412', extra: { url: 'https://acme.atlassian.net/browse/ENG-412?focusedCommentId=7' } })
  assert.deepEqual(
    fake.calls.map(c => c.url),
    ['https://acme.atlassian.net/_edge/tenant_info', 'https://api.atlassian.com/ex/jira/c-123/rest/api/2/issue/ENG-412/comment'],
  )
  assert.equal('Authorization' in fake.calls[0].headers, false)
  b.jira({ '/_edge/tenant_info': { cloudId: '../evil' } })
  await assert.rejects(b.approve(p), /No cloud id from/)
})

test('a refused token says which scopes it needs, and never shows the token', async t => {
  const b = box(t)
  b.jira({ '/rest/api/2/issue/ENG-412/comment': 403 })
  const p = await b.propose({ body: 'Tested.' })
  await assert.rejects(b.approve(p), (e: unknown) => {
    assert.ok(e instanceof Error)
    assert.match(e.message, /write:comment:jira/)
    assert.ok(!e.message.includes(TOKEN))
    assert.ok(!JSON.stringify(p).includes(TOKEN))
    return true
  })
  const logs = process.env.AGENT_HUB_LOG_DIR as string
  for (const f of ['approvals.log', 'settings.log']) if (existsSync(join(logs, f))) assert.ok(!readFileSync(join(logs, f), 'utf8').includes(TOKEN), f)
})

test('a screenshot already attached by a failed try is not sent again; one the text doesn’t place goes at the end', async t => {
  const b = box(t)
  const fake = b.jira({ '/rest/api/2/issue/ENG-412': { fields: { attachment: [{ filename: '01-upload.png', size: PNG.length }] } } })
  const p = await b.propose({ body: 'Done.', images: [b.shot] })
  await b.approve(p)
  assert.ok(!fake.paths().some(([m, path]) => m === 'POST' && path.endsWith('/attachments')))
  assert.deepEqual(JSON.parse(String(fake.calls.at(-1)?.body)), { body: 'Done.\n\n!01-upload.png|thumbnail!' })
})

test('only pictures go up, only from a test run’s folder or the images store, and only to the hub’s own site', async t => {
  const b = box(t)
  const elsewhere = join(b.root, 'passport.png')
  writeFileSync(elsewhere, PNG)
  await assert.rejects(b.propose({ body: 'x', images: [elsewhere] }), refused('invalid', /Not in a test run's folder/))
  const key = join(b.runs, 'id_ed25519')
  writeFileSync(key, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5 a key of yours, as text')
  await assert.rejects(b.propose({ body: 'x', images: [key] }), refused('invalid', /Not a picture/))
  await assert.rejects(b.propose({ body: 'x', images: [join(b.runs, 'gone.png')] }), refused('invalid', /No such screenshot/))
  await assert.rejects(b.propose({ body: 'x', images: ['relative.png'] }), refused('invalid', /absolute path/))
  const fake = b.jira()
  const p = await b.propose({ body: 'x', images: [b.shot] })
  // The file is the agent's to write: what it names after proposing is
  // checked again.
  await assert.rejects(b.approve({ ...p, images: [key] }), /Not a picture/)
  await assert.rejects(b.approve({ ...p, images: [elsewhere] }), /Not in a test run's folder/)
  await assert.rejects(b.approve({ ...p, images: [], pr: { ...p.pr, url: 'https://evil.example/browse/ENG-412' } }), /isn't on the hub's Jira site/)
  assert.deepEqual(fake.calls, [])
})

test('it needs a ticket key and a body', async t => {
  const b = box(t)
  await assert.rejects(b.propose({ ticket: 'https://acme.atlassian.net/browse/ENG-412', body: 'x' }), refused('invalid', /Jira key/))
  await assert.rejects(b.propose({ ticket: 'eng-412', body: 'x' }), refused('invalid', /Jira key/))
  await assert.rejects(b.propose({}), refused('invalid', /needs body/))
  await assert.rejects(b.propose({ body: 'x', images: 'a.png' }), refused('invalid', /list of screenshot paths/))
})

test('screenshots that share a name are told apart, copies and all', async t => {
  const b = box(t)
  assert.deepEqual([...names(['/a/screens/01.png', '/a/terminal/01.png']).values()], ['01.png', '01-2.png'])
  const second = join(b.runs, 'terminal')
  mkdirSync(second)
  writeFileSync(join(second, '01-upload.png'), PNG)
  const fake = b.jira()
  const p = await b.propose({ body: 'Both.', images: [b.shot, join(second, '01-upload.png')] })
  assert.equal(p.title, 'ENG-412 · Jira comment: 2 screenshots')
  assert.deepEqual((p.images as string[]).map(i => basename(i)), ['01-upload.png', '01-upload.png'])
  await b.approve(p)
  const uploads = fake.calls.filter(c => c.url.endsWith('/attachments')).map(c => Buffer.from(c.body as Uint8Array).toString('latin1'))
  assert.ok(uploads[0].includes('filename="01-upload.png"'))
  assert.ok(uploads[1].includes('filename="01-upload-2.png"'))
  assert.deepEqual(JSON.parse(String(fake.calls.at(-1)?.body)), { body: 'Both.\n\n!01-upload.png|thumbnail!\n!01-upload-2.png|thumbnail!' })
})

// ------------------------------------------------------------ Markdown to wiki markup

test('Markdown becomes wiki markup', () => {
  const md =
    '## Result\nTested **all** of it on `main`, see [the run](https://ci.example/1).\n' +
    '- one\n  - nested *note*\n1. first\n```python\nx = **1**\n```\n' +
    '![Login](shots/02-login.png)'
  assert.deepEqual(wiki(md, { 'shots/02-login.png': '02-login.png', '/tmp/03-more.png': '03-more.png' }).split('\n'), [
    'h2. Result',
    'Tested *all* of it on {{main}}, see [the run|https://ci.example/1].',
    '* one',
    '** nested _note_',
    '# first',
    '{code:python}',
    'x = **1**',
    '{code}',
    '!02-login.png|thumbnail! _Login_',
    '',
    '!03-more.png|thumbnail!',
  ])
})

test('plain text is not read as markup', () => {
  assert.equal(wiki('returned {"ok": true} - [x] done, ***both***, a|b, [run](https://x/1)', {}), 'returned \\{"ok": true\\} - \\[x\\] done, *_both_*, a\\|b, [run|https://x/1]')
})

test('tables, links in bold and Markdown’s escapes come out as Jira has them', () => {
  const md = '| Case | Result |\n|---|:---:|\n| login | **pass** |\n**Fixed in [PR 12](https://x/12)**\na \\| b, \\[not a link\\], \\*not bold\\*\n![gone](elsewhere.png)'
  assert.deepEqual(wiki(md, {}).split('\n'), ['||Case||Result||', '|login|*pass*|', '*Fixed in [PR 12|https://x/12]*', 'a \\| b, \\[not a link\\], \\*not bold\\*', '!\\[gone\\](elsewhere.png)'])
})

test('report-shaped Markdown comes out whole', () => {
  const md = '- **`npm test`**: 42 passed\n[test\\_login\\_flow](https://ci/run/42)\n| a |  | c |\n|-|-|-|\n| 1 |  | 3 |\n\\# 12 fixed'
  assert.deepEqual(wiki(md, {}).split('\n'), ['* *{{npm test}}*: 42 passed', '[test\\_login\\_flow|https://ci/run/42]', '||a|| ||c||', '|1| |3|', '\\# 12 fixed'])
})

test('a row of dashes further down a table is a row', () => {
  assert.deepEqual(wiki('| case | result |\n|---|---|\n| a | pass |\n| - | - |', {}).split('\n'), ['||case||result||', '|a|pass|', '|-|-|'])
})

test('an unclosed fence is closed, tabs nest bullets two columns a level, and edge newlines go', () => {
  assert.equal(wiki('\n\n```\ncode', {}), '{code}\ncode\n{code}')
  assert.equal(wiki('\t- deep\n \t- deeper', {}), '** deep\n** deeper')
  assert.equal(wiki('~~~js\nx\n~~~', {}), '{code:js}\nx\n{code}')
})
