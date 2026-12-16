import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Event, REST, type Rule, type View, asks, canAdd, changed, fill, firstDraft, fits, goesOut, isTaken, newer, ruleFrom, rulesOf, shownRules, suggestions, whichChoices, whichLabel, withNew } from './automation-model.ts'

const GATES: Event['gates'] = [
  { value: 'ask', label: 'Ask me' },
  { value: 'agent', label: 'Agent decides' },
  { value: 'auto', label: 'Automatically' },
]
const event = (o: Partial<Event> & { id: string }): Event => ({ name: o.id, hint: '', pick: 'fixed', which: [], rest: null, isFirst: false, acts: [], sendsFor: null, gates: GATES, ...o })
const act = (value: string, sends = false, opts: string[] = []) => ({ value, label: value, sends, opts: opts.map(v => ({ value: v, label: v })) })

const comment = event({ id: 'comment', pick: 'people', isFirst: true, rest: { alone: 'by anyone', others: 'by anyone else' }, acts: [act('fix', true), act('ignore')] })
const opened = event({ id: 'opened', pick: 'people', which: [{ value: 'me', label: 'by me' }, { value: 'anyone', label: 'by anyone' }], acts: [act('monitor', false, ['7', '1']), act('review', false, ['7', '1'])] })
const asked = event({ id: 'asked', which: [{ value: 'me', label: 'from me' }], acts: [act('review'), act('test')] })
const merged = event({ id: 'merged', which: [{ value: 'session', label: 'with a session', act: 'close' }, { value: 'monitor', label: 'with a monitor', act: 'clean' }], acts: [act('close'), act('clean')] })
const column = event({ id: 'column', pick: 'columns', acts: [act('work'), act('review', false, ['report', 'fix'])] })
const byhand = event({ id: 'byhand', pick: 'repos', isFirst: true, rest: { alone: 'in any repo', others: 'in any other repo' }, acts: [act('push', true)] })
const ends = event({ id: 'ends', which: [{ value: 'saved', label: 'saved' }, { value: 'unsaved', label: 'unsaved' }], acts: [act('remove', true)], sendsFor: 'unsaved', gates: [GATES[0], GATES[2]] })

const rule = (o: Partial<Rule> & { event: string; which: string; act: string }): Rule => ({ id: `${o.event}-${o.which}-${o.act}`, app: 'github', isOn: true, ...o })
const view = (rules: Rule[], o: Partial<View> = {}): View => ({ apps: [], rules, savedAt: 1, board: { id: '42', name: 'B', columns: [{ id: '1', name: 'To Do' }, { id: '2', name: 'Review' }] }, people: { github: [], gitlab: [] }, repos: { github: ['github.com/a/web', 'github.com/a/api'], gitlab: [] }, ...o })
const rest = rule({ event: 'comment', which: REST, act: 'fix', gate: 'ask' })

test('the filter: what asks, what goes out on its own or by the agent, and nothing that is off', () => {
  const on = (gate?: Rule['gate'], isOn = true) => rule({ event: 'x', which: 'y', act: 'z', gate, isOn })
  assert.deepEqual([on('ask'), on('agent'), on('auto'), on(), on('ask', false)].map(asks), [true, false, false, false, false])
  assert.deepEqual([on('ask'), on('agent'), on('auto'), on(), on('auto', false)].map(goesOut), [false, true, true, false, false])
  assert.equal(fits(on(undefined, false), 'all'), true)
})

test('a save’s answer holds until a read at least as new arrives', () => {
  const old = view([])
  const put = view([rest], { savedAt: 2 })
  assert.equal(newer(old, null), old)
  assert.equal(newer(old, put), put)
  const read = view([], { savedAt: 3 })
  assert.equal(newer(read, put), read)
})

test('only this board’s column rules show', () => {
  const here = rule({ app: 'jira', event: 'column', which: '1', act: 'work', board: '42' })
  const v = view([here, { ...here, id: 'there', board: '7' }, rest])
  assert.deepEqual(shownRules(v).map(r => r.id), [here.id, rest.id])
  assert.deepEqual(rulesOf(v, 'jira', column), [here])
  assert.deepEqual(rulesOf({ ...v, board: null }, 'jira', column), [])
})

test('changing an action brings its options and approval, and drops the old ones', () => {
  const r = rule({ event: 'comment', which: '@a', act: 'fix', gate: 'auto' })
  assert.deepEqual(changed(comment, r, { act: 'ignore' }), { id: r.id, app: 'github', event: 'comment', which: '@a', act: 'ignore', isOn: true })
  assert.equal(changed(comment, { ...r, act: 'ignore', gate: undefined }, { act: 'fix' }).gate, 'ask')
  const w = rule({ app: 'jira', event: 'column', which: '1', act: 'work', board: '42', isOn: false })
  assert.deepEqual(changed(column, w, { act: 'review' }), { ...w, act: 'review', opt: 'report' })
  assert.equal(changed(column, { ...w, act: 'review', opt: 'fix' }, { which: '2' }).opt, 'fix')
})

test('an action tied to what it’s for follows it, and so does an approval only one of them needs', () => {
  assert.equal(fill(merged, { which: 'monitor', act: 'close' }).act, 'clean')
  assert.equal('gate' in fill(ends, { which: 'saved', act: 'remove', gate: 'auto' }), false)
  assert.equal(fill(ends, { which: 'unsaved', act: 'remove' }).gate, 'ask')
})

test('taken: one per person where the first match counts, else one per person and action; never itself', () => {
  const a = rule({ event: 'comment', which: '@Alice', act: 'fix' })
  assert.equal(isTaken(comment, [a], { which: '@alice', act: 'ignore' }), true)
  assert.equal(isTaken(comment, [a], { which: '@alice', act: 'ignore' }, a.id), false)
  const m = rule({ event: 'opened', which: 'me', act: 'monitor' })
  assert.deepEqual([isTaken(opened, [m], { which: 'me', act: 'review' }), isTaken(opened, [m], { which: 'me', act: 'monitor' })], [false, true])
})

test('names: people, repos without their host unless there are two, columns, and one that left the board', () => {
  const v = view([])
  assert.equal(whichLabel(v, 'github', comment, '@renovate[bot]'), 'by renovate[bot]')
  assert.deepEqual([false, true].map(o => whichLabel(v, 'github', comment, REST, o)), ['by anyone', 'by anyone else'])
  assert.equal(whichLabel(v, 'github', byhand, 'github.com/a/web'), 'in a/web')
  assert.equal(whichLabel(v, 'github', byhand, 'ghe.corp/a/web'), 'in ghe.corp/a/web')
  assert.equal(whichLabel(v, 'jira', column, '2'), 'Review')
  assert.match(whichLabel(v, 'jira', column, '9'), /no longer on the board \(9\)/)
})

test('the list of people: me and anyone where they fit, then everyone in a rule on that app, once each', () => {
  const v = view([rule({ event: 'comment', which: '@alice', act: 'fix' }), rule({ event: 'answer', which: '@Alice', act: 'reply' }), rule({ app: 'gitlab', event: 'comment', which: '@zed', act: 'fix' }), rest])
  assert.deepEqual(whichChoices(v, 'github', opened).map(c => c.value), ['me', 'anyone', '@alice'])
  assert.deepEqual(whichChoices(v, 'github', comment).map(c => c.value), ['@alice'])
})

test('Add: always for people, else while something is left to add', () => {
  const both = view([rule({ event: 'merged', which: 'session', act: 'close' }), rule({ event: 'merged', which: 'monitor', act: 'clean' })])
  assert.deepEqual([canAdd(both, 'github', comment), canAdd(both, 'github', merged), canAdd(view([]), 'github', merged)], [true, false, true])
  assert.equal(canAdd(view([], { repos: { github: [], gitlab: [] } }), 'github', byhand), false)
})

test('a new rule starts empty, unless only one is left to add', () => {
  assert.deepEqual(firstDraft(view([]), 'github', merged), { which: '', act: 'close' })
  assert.deepEqual(firstDraft(view([rule({ event: 'merged', which: 'session', act: 'close' })]), 'github', merged), { which: 'monitor', act: 'clean' })
  assert.deepEqual(firstDraft(view([]), 'github', comment), { which: '', act: 'fix', gate: 'ask' })
})

test('a review request: Add offers the one not used yet, and is gone once both are there', () => {
  const review = rule({ event: 'asked', which: 'me', act: 'review' })
  const tester = rule({ event: 'asked', which: 'me', act: 'test' })
  assert.deepEqual(firstDraft(view([]), 'github', asked), { which: 'me', act: 'review' })
  assert.deepEqual(firstDraft(view([review]), 'github', asked), { which: 'me', act: 'test' })
  assert.deepEqual([canAdd(view([review]), 'github', asked), canAdd(view([review, tester]), 'github', asked)], [true, false])
})

test('a new rule is on, goes before the last row, and a column rule names its board', () => {
  const r = ruleFrom(view([]), 'github', comment, { which: '@a', act: 'ignore' }, 'new')
  assert.deepEqual(withNew([rest], r).map(x => x.id), ['new', rest.id])
  assert.deepEqual(ruleFrom(view([]), 'jira', column, { which: '1', act: 'work' }, 'c'), { id: 'c', app: 'jira', event: 'column', which: '1', act: 'work', isOn: true, board: '42' })
})

test('suggestions: known people who match, not the ones already listed', () => {
  const people = ['alice', 'renovate[bot]', 'Alina'].map(name => ({ name, isBot: name.endsWith('[bot]') }))
  const listed = [{ value: '@alice', label: 'by alice' }]
  assert.deepEqual(suggestions(people, '@AL', listed).map(p => p.name), ['Alina'])
  assert.deepEqual(suggestions(people, ' ', listed), [])
  assert.equal(suggestions(people, 'a', [], 2).length, 2)
})
