import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SITE_URL } from '../../../tests/fixtures/names.ts'
import { iconPath, ticketIcons } from './icons.ts'

const quiet = { debug: () => {}, warn: () => {} }
const STORY = '/rest/api/2/universal_avatar/view/type/issuetype/avatar/10315?size=medium'
const HIGH = '/images/icons/priorities/high_new.svg'

type Answer = { status?: number; type?: string; body?: string; length?: string }
function icons(answer: Answer = {}) {
  const calls: { url: string; headers: Record<string, string>; redirect: string }[] = []
  let at = 0
  const read = ticketIcons({
    log: quiet,
    now: () => at,
    fetch: async (url, init) => {
      calls.push({ url, headers: init.headers, redirect: init.redirect })
      const { status = 200, type = 'image/svg+xml;charset=UTF-8', body = '<svg/>', length = null } = answer
      return { ok: status === 200, status, headers: { get: name => (name === 'content-type' ? type : length) }, arrayBuffer: async () => new TextEncoder().encode(body).buffer }
    },
  })
  return { read, calls, answer, wait: (ms: number) => void (at += ms) }
}

test('an icon keeps its place on the tracker’s own site, also when the cloud API names it', () => {
  assert.equal(iconPath(`${SITE_URL}${STORY}`, SITE_URL), STORY)
  assert.equal(iconPath(`https://api.atlassian.com/ex/jira/8d3a-01${STORY}`, SITE_URL), STORY)
  assert.equal(iconPath(HIGH, SITE_URL), HIGH)
})

test('an address outside the site’s icon folders is refused', () => {
  for (const url of ['', 'https://elsewhere.example.com/images/icons/high.svg', '//elsewhere.example.com/images/icons/high.svg', '/rest/api/3/myself', '/images/icons/../../rest/api/3/myself', '/images/icons/%2e%2e/%2e%2e/rest/api/3/myself', '/images/icons/..%2f..%2Frest/api/3/myself', 'file:///images/icons/high.svg', 'https://api.atlassian.com/ex/jira/8d3a-01/rest/api/3/myself'])
    assert.equal(iconPath(url, SITE_URL), undefined, url)
})

test('an icon is read once, without the login, and not through a redirect', async () => {
  const w = icons()
  const [a, b] = await Promise.all([w.read(SITE_URL, STORY), w.read(SITE_URL, STORY)])
  assert.ok(a.ok && b.ok)
  assert.equal(a.value.type, 'image/svg+xml')
  assert.equal(String(b.value.bytes), '<svg/>')
  await w.read(SITE_URL, STORY)
  assert.deepEqual(w.calls, [{ url: `${SITE_URL}${STORY}`, headers: { Accept: 'image/*' }, redirect: 'manual' }])
})

test('nothing is asked for an address that is refused, or with no site', async () => {
  const w = icons()
  assert.equal((await w.read(SITE_URL, '/rest/api/3/myself')).ok, false)
  assert.equal((await w.read('', STORY)).ok, false)
  assert.deepEqual(w.calls, [])
})

test('an answer that isn’t a small image is no icon', async () => {
  const answers = [{ status: 404 }, { status: 302 }, { type: 'text/html' }, { length: '900000' }, { body: 'x'.repeat(200_001) }]
  const errs = await Promise.all(
    answers.map(async answer => {
      const r = await icons(answer).read(SITE_URL, HIGH)
      return r.ok ? '' : r.err
    }),
  )
  assert.deepEqual(errs, ['HTTP 404', 'HTTP 302', 'not an image: text/html', 'too big', 'too big'])
})

test('an icon that failed is asked for again after a minute', async () => {
  const w = icons({ status: 503 })
  assert.equal((await w.read(SITE_URL, HIGH)).ok, false)
  w.answer.status = 200
  assert.equal((await w.read(SITE_URL, HIGH)).ok, false)
  w.wait(60_001)
  assert.equal((await w.read(SITE_URL, HIGH)).ok, true)
  assert.equal(w.calls.length, 2)
})

test('with the clock set back an hour, an icon that failed is still asked for again after a minute', async () => {
  const w = icons({ status: 503 })
  await w.read(SITE_URL, HIGH)
  w.answer.status = 200
  w.wait(-3_600_000)
  await w.read(SITE_URL, HIGH)
  w.wait(60_001)
  assert.equal((await w.read(SITE_URL, HIGH)).ok, true)
})
