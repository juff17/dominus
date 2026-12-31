import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CallFailed } from '../../core/forge.ts'
import type { Person } from '../../settings/automations.ts'
import { aRule } from '../../settings/rule-fixtures.test.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import { type Host, type PeopleWorld, lookUp, seenPeople, unknownNames } from './people.ts'

const GH: Host = { forge: 'gh', host: 'github.com' }
const GL: Host = { forge: 'gl', host: 'gitlab.com' }
const notFound = () => new CallFailed('gh: Not Found (HTTP 404)', 'failed', ['gh', 'api'], 1, '{"message":"Not Found","status":"404"}')
const down = () => new CallFailed('error connecting to github.com', 'failed', ['gh', 'api'], 1, '')

function world(answers: Record<string, unknown> = {}, over: Partial<PeopleWorld> = {}) {
  const asked: string[] = []
  let people: readonly Person[] = over.saved?.() ?? []
  const w: PeopleWorld = {
    hosts: () => [GH, GL],
    seen: () => [],
    save: next => {
      people = next
    },
    call: async (_forge, host, path) => {
      asked.push(`${host}/${path}`)
      const a = answers[`${host}/${path}`]
      if (a instanceof Error) throw a
      if (a === undefined) {
        if (host === 'gitlab.com') return []
        throw notFound()
      }
      return a
    },
    log: { info: () => {}, warn: () => {} },
    ...over,
    saved: () => people,
  }
  return { w, asked, people: () => people }
}

const host = (forge: 'gh' | 'gl', prs: Partial<Pr>[], me = 'jo'): HostResult =>
  ({ forge, host: forge === 'gh' ? 'github.com' : 'gitlab.com', me, at: 1, ms: 1, ok: true, prs: prs.map(p => ({ author: 'jo', createdAt: 1, reviews: { approvedBy: [], reviewers: [] }, ...p })) }) as unknown as HostResult

test('a real user is looked up once, saved as the app spells it, and never asked about again', async () => {
  const x = world({ 'github.com/users/ALICE': { login: 'alice', type: 'User' } })
  assert.deepEqual(await lookUp(x.w, 'github', ' @ALICE '), { status: 'found', person: { app: 'github', name: 'alice', isBot: false } })
  for (const typed of ['alice', 'Alice', '@alice']) assert.equal((await lookUp(x.w, 'github', typed)).status, 'found')
  assert.deepEqual(x.asked, ['github.com/users/ALICE'])
  assert.deepEqual(x.people(), [{ app: 'github', name: 'alice', isBot: false }])
})

test('a made-up name is refused, and nothing is saved', async () => {
  const x = world()
  assert.deepEqual(await lookUp(x.w, 'github', 'no-such-person'), { status: 'missing', bot: '' })
  assert.deepEqual(await lookUp(x.w, 'gitlab', 'no-such-person'), { status: 'missing', bot: '' })
  assert.deepEqual(x.people(), [])
})

test('a bot typed without its ending is offered, not added', async () => {
  const x = world({ 'github.com/users/renovate%5Bbot%5D': { login: 'renovate[bot]', type: 'Bot' } })
  assert.deepEqual(await lookUp(x.w, 'github', 'renovate'), { status: 'missing', bot: 'renovate[bot]' })
  assert.deepEqual(x.people(), [])
  assert.deepEqual(await lookUp(x.w, 'github', 'renovate[bot]'), { status: 'found', person: { app: 'github', name: 'renovate[bot]', isBot: true } })
})

test('a GitHub organization isn’t someone who can comment', async () => {
  const x = world({ 'github.com/users/acme': { login: 'acme', type: 'Organization' } })
  assert.equal((await lookUp(x.w, 'github', 'acme')).status, 'missing')
})

test('GitLab’s list answer counts only an exact name', async () => {
  const x = world({ 'gitlab.com/users?username=sam': [{ username: 'sammy' }, { username: 'Sam', bot: false }], 'gitlab.com/users?username=pat': [{ username: 'patty' }] })
  assert.deepEqual(await lookUp(x.w, 'gitlab', 'sam'), { status: 'found', person: { app: 'gitlab', name: 'Sam', isBot: false } })
  assert.equal((await lookUp(x.w, 'gitlab', 'pat')).status, 'missing')
})

test('an app that can’t be reached adds nothing and isn’t taken for a fake name', async () => {
  const x = world({ 'github.com/users/alice': down() })
  assert.deepEqual(await lookUp(x.w, 'github', 'alice'), { status: 'unchecked' })
  assert.deepEqual(x.people(), [])
})

test('with two hosts, one that knows the name is enough; one down and one without it is unchecked', async () => {
  const hosts = (): Host[] => [GH, { forge: 'gh', host: 'ghe.corp' }]
  const found = world({ 'github.com/users/alice': down(), 'ghe.corp/users/alice': { login: 'alice', type: 'User' } }, { hosts })
  assert.equal((await lookUp(found.w, 'github', 'alice')).status, 'found')
  const unsure = world({ 'github.com/users/alice': down() }, { hosts })
  assert.equal((await lookUp(unsure.w, 'github', 'alice')).status, 'unchecked')
})

test('a forge switched off, or a name it couldn’t have, asks nothing', async () => {
  const x = world({}, { hosts: () => [GL] })
  assert.deepEqual(await lookUp(x.w, 'github', 'alice'), { status: 'off' })
  for (const bad of ['', 'al ice', '../user', 'a/b', '-x']) assert.deepEqual(await lookUp(x.w, 'github', bad), { status: 'invalid' }, bad)
  assert.deepEqual(x.asked, [])
})

test('someone already seen on your PRs needs no lookup, and the same name on the other app does', async () => {
  const x = world({}, { seen: () => [host('gh', [{ author: 'amy' }])] })
  assert.equal((await lookUp(x.w, 'github', 'Amy')).status, 'found')
  assert.deepEqual(x.asked, [])
  assert.equal((await lookUp(x.w, 'gitlab', 'amy')).status, 'missing')
  assert.equal(x.asked.length, 1)
})

test('seen: authors and approvers, newest first, a bot with its ending, never you', () => {
  const seen = seenPeople([host('gh', [{ author: 'old', createdAt: 1 }, { author: 'renovate', isBot: true, createdAt: 9, reviews: { approvedBy: ['kim', 'JO'] } as Pr['reviews'] }, { author: 'jo', createdAt: 5 }])])
  assert.deepEqual(seen, [
    { app: 'github', name: 'renovate[bot]', isBot: true },
    { app: 'github', name: 'kim', isBot: false },
    { app: 'github', name: 'old', isBot: false },
  ])
})

test('names in rules that were never checked are told apart, per app', () => {
  const rules = [aRule('github', 'comment', '@alice', 'fix'), aRule('github', 'comment', '@Bob', 'fix'), aRule('github', 'opened', 'me', 'monitor')]
  const known: Person[] = [{ app: 'github', name: 'bob', isBot: false }, { app: 'gitlab', name: 'alice', isBot: false }]
  assert.deepEqual(unknownNames('github', rules, known), ['alice'])
})
