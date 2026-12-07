import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { changeMarkers, fragment, fullLink, isoUtc, markers, pyEscape, rison, shortLink, timeRange } from './logs.ts'

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { env: GIT_ENV, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}

test('fragments: the longest fixed text around placeholders', () => {
  const cases: Record<string, string> = {
    'logger.info(f"order {order_id} synced to ledger")': 'synced to ledger',
    'log.Printf("cache miss for %s, falling back to the database", k)': 'falling back to the database',
    'console.error(`upload ${id} rejected by storage backend`)': 'rejected by storage backend',
    'Rails.logger.info("user #{id} signed in via sso")': 'signed in via sso',
    'warn!("disk usage above {} percent", pct)': 'disk usage above',
    "logger.warning('retrying $host\\nnow please wait')": 'now please wait',
  }
  for (const [line, want] of Object.entries(cases)) assert.equal(fragment(line), want, line)
  assert.equal(fragment('logger.info("done")'), null)
  assert.equal(fragment('logger.info(msg)'), null)
})

test('markers: a call wrapped over lines is joined, a repeat or a docs file is skipped, and the regex is escaped as Python would', () => {
  const found = markers([
    ['app.py', 3, 'logger.info('],
    ['app.py', 4, '    "payment (retry) took too long"'],
    ['app.py', 5, ')'],
    ['b.py', 1, 'logger.info("payment (retry) took too long")'],
    ['README.md', 1, 'logger.info("documented, not logged")'],
  ])
  assert.deepEqual(found, [{ where: 'app.py:3', text: 'payment (retry) took too long', regex: 'payment\\ \\(retry\\)\\ took\\ too\\ long' }])
  assert.equal(pyEscape('a.b-c_d'), 'a\\.b\\-c_d')
})

test('Kibana links: Rison, and UTC to the second', () => {
  assert.equal(rison({ a: [true, null, "it's!"], n: 0 }), "(a:!(!t,!n,'it!'s!!'),n:0)")
  assert.equal(isoUtc('2026-10-08T14:02:00Z'), '2026-10-08T14:02:00.000Z')
  assert.equal(isoUtc('2026-10-08T16:02:30.5+02:00'), '2026-10-08T14:02:30.000Z')
  assert.equal(isoUtc('2026-10-08T14:02:00'), '2026-10-08T14:02:00.000Z')
  assert.throws(() => timeRange({ kibana: 'kibana.local', from: 'x', to: 'y', esql: 'FROM logs' }), /http/)
  assert.throws(() => timeRange({ kibana: 'https://k', from: '2026-10-08T15:00:00Z', to: '2026-10-08T14:00:00Z', esql: 'q' }), /before/)
  assert.throws(() => timeRange({ kibana: 'https://k', from: '2026-10-08T14:00:00Z', to: '2026-10-08T15:00:00Z', kql: 'q' }), /dataView/)
})

// The link discover_link.py printed for this, kept as it was.
test('a KQL link is the one the old script made, byte for byte', () => {
  const ask = { kibana: 'http://k:5601', from: '2026-10-08T14:02:00', to: '2026-10-08T14:03:00Z', kql: 'service.name : "api" and not level : debug', dataView: 'dv-1', columns: ['message', 'level'] }
  assert.equal(
    fullLink(ask, timeRange(ask)),
    "http://k:5601/app/discover#/?_g=(filters:!(),refreshInterval:(pause:!t,value:0),time:(from:'2026-10-08T14:02:00.000Z',to:'2026-10-08T14:03:00.000Z'))&_a=(columns:!('message','level'),dataSource:(dataViewId:'dv-1',type:'dataView'),filters:!(),interval:'auto',query:(language:'kuery',query:'service.name%20:%20%22api%22%20and%20not%20level%20:%20debug'),sort:!(!('@timestamp','desc')))",
  )
})

test('a short link sends the key only to an https Kibana, never follows a redirect, and never says the key', async () => {
  const ask = { kibana: 'https://kibana.example.com', space: 'ops', from: '2026-10-08T14:00:00Z', to: '2026-10-08T15:00:00Z', esql: 'FROM logs' }
  const range = timeRange(ask)
  let sent: { url: string; redirect: string; auth: string } | null = null
  const ok = await shortLink(ask, range, 'sekrit', async (url, init) => {
    sent = { url, redirect: init.redirect, auth: init.headers.authorization }
    return { ok: true, status: 200, json: async () => ({ slug: 'abc' }) }
  })
  assert.deepEqual(ok, { link: 'https://kibana.example.com/s/ops/r/s/abc' })
  assert.deepEqual(sent, { url: 'https://kibana.example.com/s/ops/api/short_url', redirect: 'manual', auth: 'ApiKey sekrit' })
  assert.deepEqual(await shortLink(ask, range, undefined), { err: 'KIBANA_API_KEY is not set' })
  assert.deepEqual(await shortLink({ ...ask, kibana: 'http://k' }, range, 'sekrit', async () => assert.fail('sent to http')), { err: 'short link failed: the API key only goes to an https:// Kibana' })
  const moved = await shortLink(ask, range, 'sekrit', async () => ({ ok: false, status: 302, json: async () => ({}) }))
  assert.ok('err' in moved && !moved.err.includes('sekrit'))
})

test('change markers: committed, uncommitted and untracked log calls; a repo filter never runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'markers-'))
  try {
    git(dir, 'init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'app.py'), 'def pay(order):\n    return charge(order)\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-qm', 'base')
    git(dir, 'checkout', '-qb', 'feature')
    writeFileSync(join(dir, 'app.py'), 'def pay(order):\n    logger.info(f"starting payment for order {order.id}")\n    return charge(order)\n')
    git(dir, 'commit', '-qam', 'log it')
    writeFileSync(join(dir, 'app.py'), 'def pay(order):\n    logger.info(f"starting payment for order {order.id}")\n    log.warn("charge is taking longer than usual")\n    return charge(order)\n')
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a JavaScript source line, written as it is
    writeFileSync(join(dir, 'new.js'), 'console.error(`upload ${id} rejected by storage backend`)\n')
    // A filter the repo's own config names, which `git diff` would run on
    // app.py: outside the sandbox it must not.
    writeFileSync(join(dir, '.gitattributes'), '*.py filter=evil\n')
    const ran = join(dir, 'filter-ran')
    git(dir, 'config', 'filter.evil.clean', `sh -c 'touch ${ran}; cat'`)

    const got = await changeMarkers(dir, 'main')
    assert.ok(!existsSync(ran), 'the repo filter ran')
    assert.deepEqual(
      got.map(m => m.text),
      ['starting payment for order', 'charge is taking longer than usual', 'rejected by storage backend'],
    )
    rmSync(join(dir, '.gitattributes'))
    git(dir, 'config', '--unset', 'filter.evil.clean')
    const want = [
      { where: 'app.py:2', text: 'starting payment for order', regex: 'starting\\ payment\\ for\\ order' },
      { where: 'app.py:3', text: 'charge is taking longer than usual', regex: 'charge\\ is\\ taking\\ longer\\ than\\ usual' },
      { where: 'new.js:1', text: 'rejected by storage backend', regex: 'rejected\\ by\\ storage\\ backend' },
    ]
    assert.deepEqual(await changeMarkers(dir, 'main'), want)
    // A base git could read as an option is passed over for main.
    assert.deepEqual(await changeMarkers(dir, '--output=x'), want)
    await assert.rejects(changeMarkers(tmpdir()), /not in a git work tree/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
