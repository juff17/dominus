import assert from 'node:assert/strict'
import { test } from 'node:test'

import { JIRA_SCOPES, JIRA_TOKEN_PAGE } from '../../backend/settings/scopes.ts'
import type { JiraLogin, LoginCheck } from '../../backend/services/tickets/jira.ts'
import { type JiraAsk, type JiraNow, askJira } from './jira.ts'
import { jiraLines } from './plan.ts'
import { ACCOUNT_EMAIL, SITE_URL } from '../../tests/fixtures/names.ts'

const blank: JiraNow = { site: '', email: '', kind: 'scoped', isTokenSet: false, fromEnv: [] }
const TOKEN = 'secret-token-value'

function fake(o: { setUp?: boolean; change?: boolean; site?: string; kind?: 'scoped' | 'classic'; results?: LoginCheck[]; after?: 'again' | 'skip' }) {
  const seen = { notes: [] as string[], said: [] as string[], asked: [] as string[], checked: [] as JiraLogin[] }
  const results = [...(o.results ?? [{ ok: true, name: 'Jane Doe' }])]
  const ask: JiraAsk = {
    confirm: async c => {
      seen.asked.push(c.message)
      return /Change it/.test(c.message) ? (o.change ?? false) : (o.setUp ?? true)
    },
    input: async c => {
      seen.asked.push(c.message)
      return /site/.test(c.message) ? (o.site ?? 'acme.atlassian.net') : ACCOUNT_EMAIL
    },
    select: async c => {
      seen.asked.push(c.message)
      return (/Token kind/.test(c.message) ? (o.kind ?? 'scoped') : (o.after ?? 'skip')) as never
    },
    password: async c => {
      seen.asked.push(c.message)
      return TOKEN
    },
  }
  const screen = { page: (_n: number, _of: number, notes: string[] = []) => void seen.notes.push(...notes), say: (l: string) => void seen.said.push(l) }
  const check = async (l: JiraLogin) => {
    seen.checked.push(l)
    return results.shift() ?? { ok: false as const, why: 'failed' as const, err: 'no more' }
  }
  return { ask, screen, check, seen }
}

test('the Jira page can be skipped, and then nothing is asked or checked', async () => {
  const f = fake({ setUp: false })
  assert.equal(await askJira(f.ask, f.screen, blank, f.check, 6, 6), null)
  assert.deepEqual(f.seen.asked, ['Set up Jira for Tickets now?'])
  assert.equal(f.seen.checked.length, 0)
})

test('before the token it links the token page and lists every scope, then checks the values with Jira', async () => {
  const f = fake({})
  const got = await askJira(f.ask, f.screen, blank, f.check, 6, 6)
  assert.deepEqual(got, { site: SITE_URL, email: ACCOUNT_EMAIL, token: TOKEN, kind: 'scoped' })
  const notes = f.seen.notes.join('\n')
  assert.ok(notes.includes(JIRA_TOKEN_PAGE))
  for (const s of JIRA_SCOPES) assert.ok(notes.includes(s.scope), `${s.scope} listed`)
  assert.match(notes, /classic/)
  assert.ok(f.seen.asked.indexOf('API token') > f.seen.asked.indexOf('Token kind'), 'the token is asked last, masked')
  assert.deepEqual(f.seen.checked, [got])
  assert.ok(f.seen.said.some(l => l.includes('Jane Doe')))
  assert.ok(!f.seen.said.concat(f.seen.notes).some(l => l.includes(TOKEN)), 'the token is never shown')
})

test("Jira's reason is shown when it refuses, and the user can try again or skip", async () => {
  const refused: LoginCheck = { ok: false, why: 'auth', err: 'HTTP 401 on /rest/api/3/myself: bad token' }
  const skipped = fake({ results: [refused], after: 'skip' })
  assert.equal(await askJira(skipped.ask, skipped.screen, blank, skipped.check, 6, 6), null)
  assert.ok(skipped.seen.said.some(l => l.includes('bad token')))

  const again = fake({ results: [refused, { ok: true, name: 'Jane' }], after: 'again', kind: 'classic' })
  const got = await askJira(again.ask, again.screen, blank, again.check, 6, 6)
  assert.equal(again.seen.checked.length, 2)
  assert.equal(got?.kind, 'classic')
})

test('with Jira already set, the page says so and keeps it unless the user changes it', async () => {
  const now: JiraNow = { site: SITE_URL, email: ACCOUNT_EMAIL, kind: 'scoped', isTokenSet: true, fromEnv: ['JIRA_SITE'] }
  const f = fake({ change: false })
  assert.equal(await askJira(f.ask, f.screen, now, f.check, 6, 6), null)
  assert.equal(f.seen.asked.length, 1)
  assert.match(f.seen.asked[0], /me@acme\.test on https:\/\/acme\.atlassian\.net/)
  assert.ok(f.seen.notes.some(n => n.includes('environment') && n.includes('JIRA_SITE')))
})

test('the review shows the site and email and says the token is set, never its value', () => {
  const login = { site: SITE_URL, email: ACCOUNT_EMAIL, kind: 'scoped' as const, token: TOKEN }
  const text = jiraLines(login, '/x/.env')
    .map(l => `${l.text} ${l.dim ?? ''}`)
    .join('\n')
  assert.match(text, /acme\.atlassian\.net/)
  assert.match(text, /me@acme\.test/)
  assert.match(text, /token\s+set, scoped \(not shown\)$/m)
  assert.ok(!text.includes(TOKEN))
})
