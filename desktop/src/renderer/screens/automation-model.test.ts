import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APPS, type Rule as Saved, SEEDS, appName, groupsOf, ruleOf, rulesOf } from '../../../../backend/settings/automations.ts'
import { type App, type Change, type Rule, type Topic, type View, addedRules, changedRules, isListed, matches, newer, onCount, rowsOf, summaryOf, withoutRow } from './automation-model.ts'

const QA = { id: 'a1b2c3d4e5f6', name: 'QA' }
const apps: View['apps'] = APPS.map(id => ({ id, name: appName(id), where: [], groups: groupsOf(id, [QA]) }))
const view = (rules: readonly Saved[] = SEEDS, o: Partial<View> = {}): View => ({
  apps,
  rules: [...rules],
  savedAt: 1,
  board: { id: '42', name: 'B', columns: [{ id: '1', name: 'To Do' }, { id: '2', name: 'Review' }] },
  people: { github: ['alice', 'Alina', 'renovate[bot]'].map(name => ({ name, isBot: name.endsWith('[bot]') })), gitlab: [] },
  repos: { github: ['github.com/a/web', 'github.com/a/api'], gitlab: [] },
  ...o,
})
const topic = (app: App, id: string): Topic => {
  const o = apps.find(a => a.id === app)?.groups.flatMap(g => g.topics).find(x => x.id === id)
  if (!o) throw new Error(`no topic ${app}/${id}`)
  return o
}
const apply = (v: View, app: App, o: Topic, rules: Rule[]): View => {
  for (const r of rules) assert.deepEqual(ruleOf(r), r, JSON.stringify(r))
  return view(rulesOf([...v.rules.filter(r => r.app !== app || r.event !== o.event), ...rules]))
}
const change = (v: View, app: App, o: Topic, which: string, c: Change, id = 'new'): View => {
  const row = rowsOf(v, app, o).find(r => r.which === which)
  if (!row) throw new Error(`no row ${which}`)
  return apply(v, app, o, changedRules(v, app, o, row, c, id))
}
const shown = (v: View, app: App, o: Topic) => rowsOf(v, app, o).map(r => [r.name, r.answer, ...r.values].join(' '))

test('a save’s answer holds until a read at least as new arrives', () => {
  const old = view([])
  const put = { ...view(), savedAt: 2 }
  assert.equal(newer(old, null), old)
  assert.equal(newer(old, put), put)
  const read = { ...view([]), savedAt: 3 }
  assert.equal(newer(read, put), read)
})

test('every column of the board has a row; turning one on makes a rule on this board, and off keeps its setting', () => {
  const review = topic('jira', 'column-review')
  assert.deepEqual(shown(view(), 'jira', review), ['To Do off both report ', 'Review off both report '])
  const on = change(view(), 'jira', review, '2', { answer: 'on' })
  assert.deepEqual(on.rules.find(r => r.id === 'new'), { id: 'new', app: 'jira', event: 'column', which: '2', act: 'review', opt: 'report', scope: 'both', isOn: true, board: '42' })
  const may = review.fields.find(f => f.of === 'opt')
  assert.ok(may)
  const fixes = change(on, 'jira', review, '2', { field: may, value: 'fix' })
  const off = change(fixes, 'jira', review, '2', { answer: 'off' })
  assert.deepEqual(shown(off, 'jira', review), ['To Do off both report ', 'Review off both fix '])
  assert.deepEqual(shown(off, 'jira', topic('jira', 'column-work')), ['To Do off ', 'Review off '])
})

test('another board’s rules stay out; a column that left this board stays listed and can be removed', () => {
  const work = topic('jira', 'column-work')
  const rule = (id: string, which: string, board: string): Saved => ({ id, app: 'jira', event: 'column', which, act: 'work', isOn: true, board })
  const v = view([rule('gone', '9', '42'), rule('there', '1', '7')])
  const rows = rowsOf(v, 'jira', work)
  assert.deepEqual(rows.map(r => [r.which, r.answer, r.isAdded]), [['1', 'off', false], ['2', 'off', false], ['9', 'on', true]])
  assert.match(rows[2].name, /no longer on the board \(9\)/)
  assert.deepEqual(withoutRow(v, 'jira', work, rows[2]), [])
})

test('a rule still saved by its column’s place says to pick the column again', () => {
  const work = topic('jira', 'column-work')
  const rule = (id: string, which: string): Saved => ({ id, app: 'jira', event: 'column', which, act: 'work', isOn: true, board: '42' })
  const names = rowsOf(view([rule('old', '7'), rule('gone', 's77')]), 'jira', work).filter(r => r.isAdded).map(r => r.name)
  assert.match(names[0] ?? '', /pick its column again/)
  assert.doesNotMatch(names[1] ?? '', /pick its column again/)
})

test('new PRs: me, then people, then everyone else, each with an age of their own', () => {
  const review = topic('github', 'opened-review')
  assert.deepEqual(shown(view(), 'github', review), ['Me off review 7 ', 'Everyone else off review 7 '])
  const age = review.fields.find(f => f.id === 'age')
  assert.ok(age)
  const alice = apply(view(), 'github', review, addedRules(view(), 'github', review, '@alice', 'a'))
  const young = change(alice, 'github', review, '@alice', { field: age, value: '1' })
  const all = change(young, 'github', review, 'anyone', { answer: 'on' })
  assert.deepEqual(shown(all, 'github', review), ['Me off review 7 ', 'alice on review 1 ', 'Everyone else on review 7 '])
  assert.deepEqual(shown(all, 'github', topic('github', 'opened-monitor')), ['Me off 7', 'Everyone else off 7'])
})

test('comments: off is ignoring them, and a person’s settings start as everyone else’s', () => {
  const comment = topic('github', 'comment')
  assert.deepEqual(shown(view(), 'github', comment), ['Everyone ask fix'])
  const auto = change(view(), 'github', comment, 'rest', { answer: 'auto' })
  const alice = apply(auto, 'github', comment, addedRules(auto, 'github', comment, '@alice', 'a'))
  assert.deepEqual(shown(alice, 'github', comment), ['alice auto fix', 'Everyone else auto fix'])
  const off = change(alice, 'github', comment, '@alice', { answer: 'off' })
  assert.deepEqual(off.rules.find(r => r.id === 'a'), { id: 'a', app: 'github', event: 'comment', which: '@alice', act: 'ignore', isOn: true })
  assert.equal(shown(change(off, 'github', comment, '@alice', { answer: 'ask' }), 'github', comment)[0], 'alice ask fix')
  const reply = change(alice, 'github', comment, '@alice', { field: comment.fields[0], value: 'reply' })
  assert.deepEqual(shown(reply, 'github', comment), ['alice auto reply', 'Everyone else auto fix'])
})

test('a rule with nothing to list is one row, made the first time it’s turned on', () => {
  const asked = topic('github', 'asked')
  assert.deepEqual(shown(view(), 'github', asked), [' off review '])
  const on = change(view(), 'github', asked, 'me', { answer: 'on' })
  assert.deepEqual(shown(on, 'github', asked), [' on review '])
  const scope = asked.fields.find(f => f.of === 'scope')
  assert.ok(scope)
  assert.deepEqual(shown(change(on, 'github', asked, 'me', { field: scope, value: 'both' }), 'github', asked), [' on both '])
  const clean = topic('github', 'behind-clean')
  const off = change(view(), 'github', clean, 'clean', { answer: 'off' })
  assert.deepEqual([shown(off, 'github', clean), shown(off, 'github', topic('github', 'behind-conflict'))], [[' off'], [' ask']])
  assert.deepEqual(shown(change(off, 'github', clean, 'clean', { answer: 'agent' }), 'github', clean), [' agent'])
})

test('every answer and setting on every rule saves as one the backend takes', () => {
  for (const a of apps)
    for (const o of a.groups.flatMap(g => g.topics))
      for (const row of rowsOf(view(), a.id, o)) {
        const now = (v: View) => rowsOf(v, a.id, o).find(r => r.which === row.which)
        const answers = o.answers.length ? o.answers.map(x => x.value) : (['on', 'off'] as const)
        for (const answer of answers) {
          const v = change(view(), a.id, o, row.which, { answer })
          assert.equal(now(v)?.answer, answer, `${a.id}/${o.id} ${answer}`)
          if (answer === 'off') continue
          for (const [i, f] of o.fields.entries())
            for (const x of f.options) assert.equal(now(change(v, a.id, o, row.which, { field: f, value: x.value }, 'again'))?.values[i], x.value, `${a.id}/${o.id} ${f.id} ${x.value}`)
        }
      }
})

test('the list says On or Off, or the answer for everyone else, and counts the rest', () => {
  const said = (v: View, app: App, id: string) => {
    const s = summaryOf(topic(app, id), rowsOf(v, app, topic(app, id)))
    return `${s.label}${s.more ? ` +${s.more}` : ''}`
  }
  const work = topic('jira', 'column-work')
  const one = change(view(), 'jira', work, '1', { answer: 'on' }, 'one')
  const two = change(one, 'jira', work, '2', { answer: 'on' }, 'two')
  assert.deepEqual([view(), one, two].map(v => said(v, 'jira', 'column-work')), ['Off', 'On', 'On +1'])
  const comment = topic('github', 'comment')
  const alice = apply(view(), 'github', comment, addedRules(view(), 'github', comment, '@alice', 'a'))
  assert.deepEqual([said(view(), 'github', 'comment'), said(alice, 'github', 'comment'), said(view(), 'github', 'deploy')], ['Ask me', 'Ask me +1', 'Always asks'])
  assert.equal(said(change(alice, 'github', comment, 'rest', { answer: 'off' }), 'github', 'comment'), 'Ask me +1')
  assert.equal(said(change(view(), 'github', comment, 'rest', { answer: 'off' }), 'github', 'comment'), 'Off')
})

test('a reviewer or a worker can take a test environment, and picking none takes it off the rule', () => {
  const review = topic('jira', 'column-review')
  const env = review.fields.find(f => f.of === 'env')
  assert.deepEqual(env?.options, [{ value: '', label: 'No environment' }, { value: QA.id, label: 'QA' }])
  assert.deepEqual(topic('jira', 'column-work').fields.map(f => f.of), ['env'])
  const on = change(view(), 'jira', review, '2', { answer: 'on' })
  const picked = change(on, 'jira', review, '2', { field: env!, value: QA.id })
  assert.equal(picked.rules.find(r => r.id === 'new')?.env, QA.id)
  assert.deepEqual(shown(picked, 'jira', review)[1], `Review on both report ${QA.id}`)
  const none = change(picked, 'jira', review, '2', { field: env!, value: '' })
  assert.equal('env' in (none.rules.find(r => r.id === 'new') ?? {}), false)
  const gh = topic('github', 'asked')
  const ghEnv = gh.fields.find(f => f.of === 'env')
  assert.ok(ghEnv)
  const ghOn = change(change(view(), 'github', gh, 'me', { answer: 'on' }), 'github', gh, 'me', { field: ghEnv, value: QA.id })
  assert.equal(ghOn.rules.find(r => r.app === 'github' && r.event === 'asked')?.env, QA.id)
})

test('a tab counts the rules that are on', () => {
  const jira = apps[0]
  assert.equal(onCount(view(), jira), 1)
  assert.equal(onCount(change(view(), 'jira', topic('jira', 'column-work'), '1', { answer: 'on' }), jira), 2)
})

test('the search offers known people and repos that aren’t listed yet, and names a host only when there are two', () => {
  const comment = topic('github', 'comment')
  const v = apply(view(), 'github', comment, addedRules(view(), 'github', comment, '@alice', 'a'))
  const rows = rowsOf(v, 'github', comment)
  assert.equal(isListed(rows, '@ALICE'), true)
  assert.deepEqual(matches(v, 'github', comment, rows, '@al').map(x => x.name), ['Alina'])
  assert.deepEqual(matches(v, 'github', comment, rows, '').map(x => [x.which, x.note]), [['@Alina', ''], ['@renovate[bot]', 'Bot']])
  const push = topic('github', 'byhand')
  assert.deepEqual(matches(v, 'github', push, rowsOf(v, 'github', push), 'a/').map(x => x.name), ['a/web', 'a/api'])
  const two = view(SEEDS, { repos: { github: ['github.com/a/web', 'ghe.corp/a/web'], gitlab: [] } })
  assert.deepEqual(matches(two, 'github', push, [], '').map(x => x.name), ['github.com/a/web', 'ghe.corp/a/web'])
})
