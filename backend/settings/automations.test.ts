import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { APPS, EVENTS, REST, type Rule, SEEDS, byPerson, byRepo, eventOf, groupsOf, isRules, placeOf, putEvent, ruleName, ruleOf, rulesOf } from './automations.ts'
import { aRule, rulesWith } from './rule-fixtures.test.ts'
import { row } from './catalog.ts'
import { load, resetAll, set } from './settings.ts'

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
    'red main tell ',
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
    'github-after-monitored-follow',
    'github-merged-session-close',
    'github-merged-monitor-clean',
    'github-ends-saved-remove',
    'github-ends-unsaved-remove',
    'gitlab-opened-me-monitor',
    'gitlab-asked-me-review',
    'gitlab-after-monitored-follow',
    'gitlab-merged-session-close',
    'gitlab-merged-monitor-clean',
    'gitlab-ends-saved-remove',
    'gitlab-ends-unsaved-remove',
  ])
})

test('the starting rules are valid, each id once, and survive a save and a read', () => {
  assert.ok(isRules(SEEDS))
  assert.equal(new Set(SEEDS.map(r => r.id)).size, SEEDS.length)
  assert.deepEqual(rulesOf(JSON.parse(JSON.stringify(SEEDS))), SEEDS)
})

test('a rule added since the settings were saved starts on, and stays off once turned off', () => {
  const red = SEEDS.find(r => r.id === 'github-red-main-tell')!
  assert.deepEqual(rulesOf(SEEDS.filter(r => r.event !== 'red')), SEEDS)
  const off = SEEDS.map(r => (r === red ? { ...r, isOn: false } : r))
  assert.deepEqual(rulesOf(off), off)
})

test('every event is in a group, and each of its rules has its words', () => {
  for (const app of APPS) {
    const groups = groupsOf(app)
    const topics = groups.flatMap(g => g.topics)
    assert.deepEqual([...new Set(topics.map(o => o.event))].sort(), EVENTS.filter(e => e.app === app).map(e => e.id).sort())
    assert.equal(new Set(topics.map(o => o.id)).size, topics.length)
    for (const o of topics) {
      const said = [o.name, o.about, ...groups.map(g => g.name), ...o.fields.flatMap(f => [f.name, ...f.options.map(x => x.label)]), ...o.answers.flatMap(a => [a.label, a.about]), ...[o.first, o.last].flatMap(x => Object.values(x ?? {}))]
      for (const s of said) assert.ok(s && !/automations\.|[{}]/.test(s), `${app}/${o.id}: ${s}`)
    }
  }
})

test('a rule’s answers: off and all three, never off for a push, only ask for a deployment, none when it only starts something', () => {
  const answers = (id: string) => groupsOf('github').flatMap(g => g.topics).find(o => o.id === id)?.answers.map(a => a.value)
  assert.deepEqual(['comment', 'open', 'deploy', 'opened-monitor'].map(answers), [['off', 'ask', 'agent', 'auto'], ['ask', 'agent', 'auto'], ['ask'], []])
  assert.deepEqual(['ends-saved', 'ends-unsaved'].map(answers), [[], ['off', 'ask', 'auto']])
})

test('a rule is named as the screen names it, or by its group when several fit', () => {
  assert.equal(placeOf({ app: 'gitlab', event: 'merged' }), 'Automations › GitLab › Cleanup')
  assert.equal(placeOf({ app: 'gitlab', event: 'merged', which: 'session' }), 'Automations › GitLab › Close merged sessions')
  assert.equal(placeOf({ app: 'gitlab', event: 'run' }), 'Automations › GitLab › Watch my pipelines')
  assert.equal(ruleName(aRule('github', 'comment', '@alice', 'fix')), 'Automations › GitHub › Fix review comments (alice)')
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
    ['switched off where off is an action', { ...good, isOn: false }],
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

test('posting a Jira comment asks at first, can be the agent’s call or automatic, and is never off', () => {
  const post = SEEDS.find(r => r.id === 'jira-comment-rest-post')!
  assert.equal(post.gate, 'ask')
  for (const gate of ['agent', 'auto']) assert.ok(ruleOf({ ...post, gate }), gate)
  assert.equal(ruleOf({ ...post, isOn: false }), null)
  assert.deepEqual(rulesOf(SEEDS.filter(r => r !== post)), SEEDS)
})

test('deleting unsaved work can be automatic but never the agent’s call', () => {
  for (const app of ['github', 'gitlab']) {
    const unsaved = SEEDS.find(r => r.id === `${app}-ends-unsaved-remove`)!
    assert.ok(ruleOf({ ...unsaved, gate: 'auto' }))
    assert.equal(ruleOf({ ...unsaved, gate: 'agent' }), null)
  }
})

test('the rules from the old Sessions tab carry over to GitHub and GitLab, and a newer choice wins', () => {
  const old = [
    { id: 'made-by-hand', app: 'sessions', event: 'ends', which: 'saved', act: 'remove', isOn: true },
    { id: 'sessions-ends-unsaved-remove', app: 'sessions', event: 'ends', which: 'unsaved', act: 'remove', gate: 'auto', isOn: true },
  ]
  const before = SEEDS.filter(r => r.event !== 'ends')
  const now = load(fresh({ automations: [...before, ...old] })).automations
  const ends = now.filter(r => r.event === 'ends').map(r => [r.id, r.isOn, r.gate])
  assert.deepEqual(ends, ['github', 'gitlab'].flatMap(app => [[`${app}-ends-saved-remove`, true, undefined], [`${app}-ends-unsaved-remove`, true, 'auto']]))
  assert.ok(isRules(now))
  const off = SEEDS.find(r => r.id === 'github-ends-saved-remove')!
  assert.deepEqual(rulesOf([off, ...old]).filter(r => r.which === 'saved').map(r => [r.app, r.isOn]), [['github', false], ['gitlab', true]])
})

test('watching on after a merge can ask or be automatic, with when to stop, and is never the agent’s call', () => {
  const after = aRule('github', 'after', 'monitored', 'follow')
  assert.deepEqual([after.gate, after.opt], ['ask', 'finishes'])
  for (const opt of ['finishes', 'passes', 'fails']) assert.ok(ruleOf({ ...after, gate: 'auto', opt }), opt)
  assert.equal(ruleOf({ ...after, opt: 'merged' }), null)
  assert.equal(ruleOf({ ...after, gate: 'agent' }), null)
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
  const there = aRule('jira', 'column', '1', 'review', { board: '7' })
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
  set('automations', row('automations').default, file)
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

test('a review request starts one reviewer, on review only unless its rule says to test', () => {
  const asked = (['github', 'gitlab'] as const).map(app => aRule(app, 'asked', 'me', 'review'))
  assert.deepEqual(asked.map(ruleOf), asked)
  assert.deepEqual(asked.map(r => r.scope), ['review', 'review'])
  assert.equal(aRule('jira', 'column', '2', 'review', { board: '42' }).scope, 'both', 'a column’s reviewer reviews and tests')
  assert.equal(aRule('github', 'opened', 'anyone', 'review').scope, 'review', 'a new PR’s reviewer reviews only')
  assert.equal(aRule('github', 'opened', 'anyone', 'monitor').scope, undefined)
  const gone = [aRule('github', 'asked', 'me', 'review'), { id: 'github-asked-me-test', app: 'github', event: 'asked', which: 'me', act: 'test', isOn: true }]
  assert.deepEqual(gone.map(ruleOf), [gone[0], null], 'a tester rule from before is skipped')
  for (const bad of [{ ...asked[0], scope: 'all' }, { ...aRule('jira', 'column', '2', 'work', { board: '42' }), scope: 'both' }]) assert.equal(ruleOf(bad), null, JSON.stringify(bad))
})

test('a reviewer or a column’s worker takes a test environment, by its id, and it survives a save and a read', () => {
  const env = 'a1b2c3d4e5f6'
  const column = aRule('jira', 'column', '2', 'review', { board: '42', scope: 'test', env })
  const asked = aRule('gitlab', 'asked', 'me', 'review', { scope: 'both', env })
  const worker = { ...aRule('jira', 'column', '2', 'work', { board: '42' }), env }
  for (const r of [column, asked, worker]) assert.deepEqual(ruleOf(r), r)
  assert.equal(isRules(rulesOf([...SEEDS, column, asked])), true)
  const bad: [string, unknown][] = [
    ['on a monitor', { ...aRule('github', 'opened', 'me', 'monitor'), env }],
    ['not an id', { ...column, env: 'QA' }],
    ['empty', { ...column, env: '' }],
  ]
  for (const [why, r] of bad) assert.equal(ruleOf(r), null, why)
})
