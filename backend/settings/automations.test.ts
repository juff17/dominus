import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { EVENTS, REST, type Rule, SEEDS, byPerson, byRepo, eventOf, eventView, isRules, placeOf, putEvent, ruleOf, rulesOf } from './automations.ts'
import { aRule, rulesWith } from './rule-fixtures.test.ts'
import { load, reset, resetAll, set } from './settings.ts'

let n = 0
const dir = mkdtempSync(join(tmpdir(), 'automations-'))
const fresh = (saved?: unknown): string => {
  const file = join(dir, `s${n++}.json`)
  if (saved !== undefined) writeFileSync(file, JSON.stringify(saved))
  return file
}
const ofEvent = (rules: readonly Rule[], app: string, event: string): string[] => rules.filter(r => r.app === app && r.event === event).map(r => r.which)

test('the starting rules are the old settings’ defaults', () => {
  const on = SEEDS.filter(r => r.app === 'github' && r.isOn).map(r => [r.event, r.which, r.act, r.gate ?? ''].join(' '))
  assert.deepEqual(on, [
    'comment rest fix ask',
    'answer rest reply ask',
    'behind clean rebase ask',
    'behind conflict rebase ask',
    'pushed local move ask',
    'run me watch ',
    'fails monitored fix ask',
    'flaky pr retry ask',
    'flaky pipeline retry auto',
    'deploy rest approve ask',
    'open rest open ask',
    'byhand rest push ask',
  ])
  const off = SEEDS.filter(r => !r.isOn).map(r => r.id)
  assert.deepEqual(off, [
    'jira-filed-draft-close',
    'github-opened-me-monitor',
    'github-asked-me-review',
    'github-merged-session-close',
    'github-merged-monitor-clean',
    'gitlab-opened-me-monitor',
    'gitlab-asked-me-review',
    'gitlab-merged-session-close',
    'gitlab-merged-monitor-clean',
    'sessions-ends-saved-remove',
    'sessions-ends-unsaved-remove',
  ])
})

test('the starting rules are valid, each id once, and survive a save and a read', () => {
  assert.ok(isRules(SEEDS))
  assert.equal(new Set(SEEDS.map(r => r.id)).size, SEEDS.length)
  assert.deepEqual(rulesOf(JSON.parse(JSON.stringify(SEEDS))), SEEDS)
})

test('every event has its words', () => {
  for (const e of EVENTS) {
    const v = eventView(e)
    const said = [v.name, v.hint, ...v.which.map(w => w.label), ...v.acts.flatMap(a => [a.label, ...a.opts.map(o => o.label)]), ...v.gates.map(g => g.label), ...(v.rest ? [v.rest.alone, v.rest.others] : [])]
    for (const s of said) assert.ok(!/automations\.|[{}]/.test(s), `${e.app}/${e.id}: ${s}`)
    assert.ok(v.name && v.acts.length, `${e.app}/${e.id}`)
  }
  assert.equal(placeOf({ app: 'gitlab', event: 'merged' }), 'Automations › GitLab › PR merged')
})

test('a rule must fit its event: who, what, options and approval', () => {
  const good = aRule('github', 'comment', '@alice', 'fix')
  assert.deepEqual(ruleOf(good), good)
  const bad: [string, unknown][] = [
    ['no such app', { ...good, app: 'bitbucket' }],
    ['no such event', { ...good, event: 'starred' }],
    ['no such action', { ...good, act: 'merge' }],
    ['not a username', { ...good, which: '@al ice' }],
    ['a name without its @', { ...good, which: 'alice' }],
    ['anyone, where only names and the last row go', { ...good, which: 'anyone' }],
    ['an unknown approval', { ...good, gate: 'always' }],
    ['no approval where one is needed', { ...good, gate: undefined }],
    ['an approval where nothing goes out', { ...good, act: 'ignore' }],
    ['an option it has none of', { ...good, opt: 'fix' }],
    ['a board on a forge rule', { ...good, board: '42' }],
    ['no switch', { ...good, isOn: undefined }],
    ['a bad id', { ...good, id: 'a b' }],
    ['not an object', 'fix'],
  ]
  for (const [why, r] of bad) assert.equal(ruleOf(r), null, why)
})

test('a deployment can never be set to anything but ask', () => {
  const deploy = SEEDS.find(r => r.id === 'github-deploy-rest-approve')!
  for (const gate of ['auto', 'agent']) assert.equal(ruleOf({ ...deploy, gate }), null, gate)
  assert.equal(ruleOf({ ...deploy, isOn: false }), null)
})

test('deleting unsaved work can be automatic but never the agent’s call', () => {
  const unsaved = SEEDS.find(r => r.id === 'sessions-ends-unsaved-remove')!
  assert.ok(ruleOf({ ...unsaved, gate: 'auto' }))
  assert.equal(ruleOf({ ...unsaved, gate: 'agent' }), null)
})

test('a merged PR’s two actions each go with their own target', () => {
  const close = aRule('github', 'merged', 'session', 'close')
  assert.ok(ruleOf(close))
  assert.equal(ruleOf({ ...close, act: 'clean' }), null)
})

test('a Jira rule needs its board', () => {
  const r = aRule('jira', 'column', '10', 'review', { board: '42' })
  assert.deepEqual([ruleOf(r)?.opt, ruleOf({ ...r, board: undefined }), ruleOf({ ...r, board: 'x' })], ['report', null, null])
})

test('the last row is always there, last, and on', () => {
  const none = rulesOf([])
  for (const e of EVENTS.filter(x => x.rest)) assert.deepEqual(ofEvent(none, e.app, e.id), [REST], e.id)
  const rest = SEEDS.find(r => r.id === 'github-comment-rest-fix')!
  const mixed = rulesOf([{ ...rest, act: 'reply' }, aRule('github', 'comment', '@alice', 'fix')])
  assert.deepEqual(ofEvent(mixed, 'github', 'comment'), ['@alice', REST])
  assert.equal(mixed.find(r => r.id === rest.id)?.act, 'reply')
})

test('one rule per person where the first match counts; where all run, one per person and action', () => {
  const twice = rulesOf([aRule('github', 'comment', '@alice', 'fix'), { ...aRule('github', 'comment', '@Alice', 'ignore'), id: 'other' }])
  assert.deepEqual(ofEvent(twice, 'github', 'comment'), ['@alice', REST])
  const both = rulesOf([aRule('github', 'opened', '@alice', 'monitor'), aRule('github', 'opened', '@alice', 'review'), { ...aRule('github', 'opened', '@alice', 'review'), id: 'again' }])
  assert.deepEqual(ofEvent(both, 'github', 'opened'), ['@alice', '@alice'])
})

test('the first person who matches counts, then everyone else', () => {
  const rules = rulesWith({}, [aRule('github', 'comment', '@alice', 'askFirst'), aRule('github', 'comment', '@renovate[bot]', 'ignore')])
  assert.deepEqual(['ALICE', 'renovate', 'zoe'].map(x => byPerson(rules, 'github', 'comment', x)?.act), ['askFirst', 'ignore', 'fix'])
  assert.equal(byPerson(rules, 'gitlab', 'comment', 'alice')?.act, 'fix')
})

test('a repo matches whole, whatever its case', () => {
  const rules = rulesWith({}, [aRule('github', 'byhand', 'github.com/acme/web', 'push', { gate: 'auto' })])
  assert.deepEqual(['github.com/Acme/Web', 'github.com/acme/web-old', 'ghe.corp/acme/web'].map(x => byRepo(rules, 'github', 'byhand', x)?.gate), ['auto', 'ask', 'ask'])
})

test('changing one event leaves the others, and another board’s rules, as they were', () => {
  const column = eventOf('jira', 'column')!
  const here = aRule('jira', 'column', '1', 'work', { board: '42' })
  const there = aRule('jira', 'column', '1', 'test', { board: '7' })
  const start = rulesWith({}, [here, there])
  const next = putEvent(start, column, [], '42')
  assert.deepEqual(next, rulesWith({}, [there]))
})

test('rules save, read back and reset; nothing is written while they are the starting ones', () => {
  const file = fresh()
  assert.deepEqual(load(file).automations, SEEDS)
  const mine = rulesWith({ 'github-flaky-pr-retry': { gate: 'auto' } }, [aRule('github', 'comment', '@alice', 'ignore')])
  set('automations', mine, file)
  assert.deepEqual(load(file).automations, mine)
  reset('automations', file)
  assert.deepEqual([load(file).automations, JSON.parse(readFileSync(file, 'utf8'))], [SEEDS, {}])
  assert.throws(() => set('automations', [{ ...mine[0], act: 'merge' }] as unknown as Rule[], file), /Not a value/)
})

test('a removed starting rule stays removed', () => {
  const file = fresh()
  set('automations', rulesOf(SEEDS.filter(r => r.id !== 'github-run-me-watch')), file)
  assert.deepEqual(ofEvent(load(file).automations, 'github', 'run'), [])
  assert.deepEqual(ofEvent(load(file).automations, 'gitlab', 'run'), ['me'])
})

test('a saved rule this version can’t read is skipped and the rest kept; a broken list starts over', () => {
  const alice = aRule('github', 'comment', '@alice', 'ignore')
  const got = load(fresh({ automations: [{ ...alice, act: 'translate' }, aRule('github', 'comment', '@bob', 'reply'), null, 7] })).automations
  assert.deepEqual(ofEvent(got, 'github', 'comment'), ['@bob', REST])
  assert.deepEqual(load(fresh({ automations: 'all of them' })).automations, SEEDS)
})

test('a settings file from before has no say: its old keys are ignored', () => {
  const old = { 'approvals.push': 'auto', 'approvals.reply': 'post', 'monitors.autoStart': true, 'prBabysit.commentRules': [{ match: { authors: ['alice'] }, action: 'ignore' }] }
  assert.deepEqual(load(fresh(old)).automations, SEEDS)
})

test('resetting every setting keeps the rules and the people', () => {
  const file = fresh()
  const mine = rulesWith({ 'github-flaky-pr-retry': { gate: 'auto' } })
  const people = [{ app: 'github' as const, name: 'alice', isBot: false }]
  set('automations', mine, file)
  set('automations.people', people, file)
  set('hub.askStopAgent', false, file)
  const v = resetAll(file)
  assert.deepEqual([v.automations, v['automations.people'], v['hub.askStopAgent']], [mine, people, true])
})

test('a review request can start the reviewer and the tester, each its own rule', () => {
  const both = (['github', 'gitlab'] as const).flatMap(app => ['review', 'test'].map(act => aRule(app, 'asked', 'me', act)))
  assert.deepEqual(both.map(ruleOf), both)
  assert.deepEqual(rulesOf(both).filter(r => r.event === 'asked'), both)
})
