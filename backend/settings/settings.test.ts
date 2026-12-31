import assert from 'node:assert/strict'
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { defaultFolder, defaultFolderSetting, load, parseHosts, parseList, resetAll, set, setMany, valid } from './settings.ts'
import { ROWS, SECTIONS, type SettingKey, row } from './catalog.ts'
import { isSetting } from './rows.ts'
import { PROD, TEAM_PROJECT } from '../../tests/fixtures/names.ts'

const fresh = () => join(mkdtempSync(join(tmpdir(), 'settings-')), 'settings.json')

const isPanel = (s: (typeof SECTIONS)[number]): boolean => s.rows.length === 1 && 'picker' in s.rows[0]

test('keys are unique and every default is a valid value', () => {
  assert.equal(new Set(ROWS.map(r => r.key)).size, ROWS.length)
  for (const r of ROWS) assert.ok(valid(r, r.default), r.key)
  for (const s of SECTIONS) assert.ok(s.rows.some(isSetting) || isPanel(s), s.name)
})

test('test proof goes to Jira until the user picks the PR or both, beside the reviewer’s other settings', () => {
  const file = fresh()
  assert.equal(load(file)['tickets.review.proof'], 'jira')
  for (const place of ['pr', 'both', 'jira'] as const) {
    set('tickets.review.proof', place, file)
    assert.equal(load(file)['tickets.review.proof'], place)
  }
  const rows = SECTIONS.find(s => s.id === 'tickets')?.rows ?? []
  const headOf = (key: string) => rows.slice(0, rows.findIndex(r => 'key' in r && r.key === key)).findLast(r => 'head' in r)
  assert.deepEqual(headOf('tickets.review.proof'), headOf('tickets.review.scope'))
})

test('no file reads as every default', () => {
  const values = load(fresh())
  for (const r of ROWS) assert.deepEqual(values[r.key], r.default)
})

test('a bad or unknown value reads as the default', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'newAgent.task.model': 'gpt', 'todo.keepDone': 99, 'hub.askStopAgent': 'yes', 'monitors.watch': ['pipeline', 'boom'] }))
  const v = load(file)
  assert.equal(v['newAgent.task.model'], 'opus')
  assert.equal(v['todo.keepDone'], 7)
  assert.equal(v['hub.askStopAgent'], true)
  assert.deepEqual(v['monitors.watch'], row('monitors.watch').default)
})

test('a broken file reads as every default', () => {
  const file = fresh()
  writeFileSync(file, '{ not json')
  assert.equal(load(file)['prBabysit.interval'], 60)
})

test('set refuses a file that is there but no JSON object, and leaves it as it is', () => {
  for (const body of ['{ "todo.keepDone": 4, }', '[1, 2]', 'null']) {
    const file = fresh()
    writeFileSync(file, body)
    assert.throws(() => set('prBabysit.interval', 120, file), /settings\.json is broken/)
    assert.equal(readFileSync(file, 'utf8'), body)
  }
  const file = fresh()
  set('prBabysit.interval', 120, file)
  assert.equal(load(file)['prBabysit.interval'], 120)
})

test('a file replaced within one clock tick is read again', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'todo.keepDone': 3 }))
  utimesSync(file, 1000, 1000)
  assert.equal(load(file)['todo.keepDone'], 3)
  const tmp = `${file}.other.tmp`
  writeFileSync(tmp, JSON.stringify({ 'todo.keepDone': 4 }))
  utimesSync(tmp, 1000, 1000)
  renameSync(tmp, file)
  assert.equal(load(file)['todo.keepDone'], 4)
})

test('set saves only changed values, and keeps keys it does not know', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'some.future.key': 1 }))
  set('prBabysit.interval', 120, file)
  assert.equal(load(file)['prBabysit.interval'], 120)
  set('newAgent.task.model', 'sonnet', file)
  set('prBabysit.interval', row('prBabysit.interval').default, file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'some.future.key': 1, 'newAgent.task.model': 'sonnet' })
  assert.throws(() => set('prBabysit.interval', 5, file))
  assert.throws(() => set('no.such.key' as SettingKey, 1, file))
})

test('set holds a lock from its read to its write, and takes over one a writer that died left', t => {
  const file = fresh()
  const lock = `${file}.lock`
  mkdirSync(lock)
  const then = (Date.now() - 10_000) / 1000
  utimesSync(lock, then, then)
  set('prBabysit.interval', 120, file)
  assert.equal(load(file)['prBabysit.interval'], 120)
  assert.equal(existsSync(lock), false, 'released once written')
  const { renameSync: rename } = fs
  const held: boolean[] = []
  t.after(() => {
    fs.renameSync = rename
    syncBuiltinESMExports()
  })
  fs.renameSync = (from, to) => {
    if (to === file) held.push(existsSync(lock))
    rename(from, to)
  }
  syncBuiltinESMExports()
  set('prBabysit.interval', 180, file)
  assert.deepEqual(held, [true], 'the file is replaced while the lock is held')
})

test('every section starts with a heading, but the one that is a panel of its own', () => {
  assert.deepEqual(SECTIONS.filter(isPanel).map(s => s.id), ['environments'])
  for (const s of SECTIONS.filter(x => !isPanel(x))) {
    const first = s.rows[0]
    assert.ok('head' in first && first.head, s.name)
  }
})

test('a choice under 5 options is radio buttons; model, mode, effort and 5 or more are a dropdown', () => {
  const look = (key: string) => (row(key as never) as { look?: string }).look
  assert.deepEqual(['hub.doneUntil', 'newAgent.task.branch'].map(look), ['radio', 'radio'])
  assert.deepEqual(['newAgent.task.model', 'todo.handoff.mode', 'todo.filing.effort', 'general.codeColors', 'general.coder'].map(look), ['menu', 'menu', 'menu', 'menu', 'menu'])
  assert.deepEqual(['newAgent.recent', 'locate.depth', 'todo.keepDone'].map(look), ['menu', 'menu', undefined], 'a short range of numbers is a dropdown, a long one a box')
})

test('hosts: names typed comma or space apart, a scheme or path dropped; anything else isn’t a host', () => {
  assert.deepEqual(parseHosts('github.com, https://GHE.corp.example/x  ghe.corp.example'), ['github.com', 'ghe.corp.example'])
  assert.deepEqual(parseHosts('gitlab.example.com:8443'), ['gitlab.example.com:8443'])
  assert.deepEqual(parseHosts(''), [])
  assert.equal(parseHosts('not a/host'), null)
  assert.equal(parseHosts('bad_host.com'), null)
  const r = row('monitors.gitlabHosts')
  assert.equal(valid(r, ['a.example', 'a.example']), false, 'each once')
  assert.equal(valid(r, Array.from({ length: 9 }, (_, i) => `h${i}.example`)), false, 'no more than eight')
})

test('forges: GitHub on with github.com, and GitLab off with gitlab.com listed, by default and after a reset', () => {
  const file = fresh()
  let v = load(file)
  assert.equal(v['monitors.github'], true)
  assert.deepEqual(v['monitors.githubHosts'], ['github.com'])
  assert.equal(v['monitors.gitlab'], false)
  assert.deepEqual(v['monitors.gitlabHosts'], ['gitlab.com'])
  set('monitors.gitlab', true, file)
  set('monitors.gitlabHosts', ['gl.example'], file)
  set('monitors.github', false, file)
  v = resetAll(file)
  assert.equal(v['monitors.github'], true)
  assert.equal(v['monitors.gitlab'], false)
  assert.deepEqual(v['monitors.gitlabHosts'], ['gitlab.com'])
})

test('forges: switching one off keeps its hosts, and back on restores them', () => {
  const file = fresh()
  set('monitors.gitlab', true, file)
  set('monitors.gitlabHosts', ['gl.example'], file)
  set('monitors.gitlab', false, file)
  assert.equal(load(file)['monitors.gitlab'], false, 'off stays off though its hosts are listed')
  assert.deepEqual(load(file)['monitors.gitlabHosts'], ['gl.example'])
  set('monitors.gitlab', true, file)
  assert.equal(load(file)['monitors.gitlab'], true)
  assert.deepEqual(load(file)['monitors.gitlabHosts'], ['gl.example'])
})

test('forges: a file from before the switches with GitLab hosts reads GitLab on, and keeps it on another write', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'monitors.gitlabHosts': ['gl.example'] }))
  let v = load(file)
  assert.equal(v['monitors.gitlab'], true)
  assert.equal(v['monitors.github'], true, 'GitHub stays as it was asked before')
  set('hub.askStopAgent', false, file)
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['monitors.gitlab'], true)
  writeFileSync(file, JSON.stringify({ 'monitors.gitlabHosts': [] }))
  v = load(file)
  assert.equal(v['monitors.gitlab'], false, 'no GitLab hosts: off')
})

test('forges: each hosts row names the switch that shows it', () => {
  assert.equal(row('monitors.githubHosts').when, 'monitors.github')
  assert.equal(row('monitors.gitlabHosts').when, 'monitors.gitlab')
  for (const k of ['monitors.github', 'monitors.gitlab'] as const) assert.equal(row(k).type, 'bool')
})

test('Settings › Monitors, PRs, Pipelines, Logs: each monitor type keeps its own settings', () => {
  const sec = SECTIONS.find(s => s.id === 'monitors')!
  assert.deepEqual(
    sec.rows.filter(r => 'head' in r).map(r => ('head' in r ? r.head : '')),
    ['Running'],
  )
  const expected: Record<string, string[]> = {
    prs: ['newAgent.pr.model', 'newAgent.pr.effort', 'newAgent.pr.mode'],
    pipelines: ['monitors.pipelines.model', 'monitors.pipelines.effort'],
    logs: ['newAgent.logs.model', 'newAgent.logs.effort'],
  }
  for (const [id, list] of Object.entries(expected)) {
    const keys = SECTIONS.find(s => s.id === id)!.rows.filter(isSetting).map(r => r.key)
    for (const k of list) {
      assert.ok(keys.includes(k as never), `${k} in ${id}`)
      const elsewhere = SECTIONS.filter(x => x.id !== id && x.rows.some(r => isSetting(r) && r.key === k))
      assert.deepEqual(elsewhere.map(x => x.id), [], `${k} shows only in ${id}`)
    }
  }
  assert.equal(row('newAgent.logs.model').default, 'haiku')
  assert.equal(row('newAgent.logs.effort').default, 'low')
  assert.equal(row('monitors.pipelines.model').default, 'haiku')
  assert.deepEqual(row('monitors.pipelines.show').default, ['mine', 'review', 'started'])
})

test('a list: words comma apart, each once and matching its row; too many or a bad one isn’t taken', () => {
  const projects = row('monitors.pipelines.projects')
  assert.deepEqual(parseList(projects, ' gitlab.example.com/platform/api, github.com/jd/dot-demo ,, gitlab.example.com/platform/api'), ['gitlab.example.com/platform/api', 'github.com/jd/dot-demo'])
  assert.deepEqual(parseList(projects, ''), [])
  assert.equal(parseList(projects, TEAM_PROJECT), null, 'a project names its host')
  const refs = row('monitors.pipelines.refs')
  assert.deepEqual(parseList(refs, 'default branch, v*, release/*'), ['default branch', 'v*', 'release/*'])
  assert.equal(parseList(refs, 'two words'), null)
  assert.equal(valid(refs, Array.from({ length: 13 }, (_, i) => `c${i}`)), false, 'no more than twelve')
  assert.equal(valid(refs, ['v1', 'v1']), false, 'each once')
})

test('Contexts: kubectl’s names, dots, colons and slashes included, and nothing that reads as an option', () => {
  const contexts = row('logs.contexts')
  assert.deepEqual(parseList(contexts, 'prod-1, arn:aws:eks:us-east-1:1:cluster/prod'), [PROD, 'arn:aws:eks:us-east-1:1:cluster/prod'])
  assert.equal(parseList(contexts, '--kubeconfig=x'), null)
  assert.equal(valid(row('logs.maxWatchers'), 50), true)
  assert.equal(valid(row('logs.maxWatchers'), 51), false)
  assert.equal(valid(row('logs.maxWatchers'), 0), false)
})

test('a folder setting takes ~ itself, and a program setting does not', () => {
  assert.equal(valid(row('general.folder'), '~'), true)
  assert.equal(valid(row('general.folder'), '~/work'), true)
  assert.equal(valid(row('general.folder'), 'work'), false)
  assert.equal(valid(row('terminal.path'), '~'), false)
})

test('Reset to defaults clears every setting and keeps a key that is not one; a broken file is replaced', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'general.folder': '~/work', 'todo.keepDone': 3, 'todo.handoff.defaultRepo': '~/a', 'future.key': 1 }))
  resetAll(file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'future.key': 1 })
  assert.equal(load(file)['general.folder'], '')
  writeFileSync(file, '{ broken')
  resetAll(file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {})
})

test('Keep finished is minutes now: an old 24h, 7d or always carries over, and none set is 5', () => {
  const file = fresh()
  const kept = (old?: string) => (writeFileSync(file, JSON.stringify(old ? { 'monitors.pipelines.keepFinished': old } : {})), load(file)['monitors.pipelines.keepMins'])
  assert.deepEqual([kept('24h'), kept('7d'), kept('always'), kept()], [1440, 10080, 0, 5])
})

test('Pipelines shows yours and those you review, and keeps what an older version was set to list', () => {
  const file = fresh()
  const show = (old: Record<string, unknown>) => (writeFileSync(file, JSON.stringify(old)), load(file)['monitors.pipelines.show'])
  assert.deepEqual(show({}), ['mine', 'review', 'started'])
  assert.deepEqual(show({ 'monitors.pipelines.fromPrs': false }), ['mine', 'review', 'started'])
  assert.deepEqual(show({ 'monitors.pipelines.fromPrs': true }), ['mine', 'review', 'started', 'watched'])
  assert.deepEqual(show({ 'monitors.pipelines.projects': ['gitlab.com/acme/api'] }), ['mine', 'review', 'started', 'branches'])
  assert.deepEqual(show({ 'monitors.pipelines.projects': [] }), ['mine', 'review', 'started'])
  assert.deepEqual(show({ 'monitors.pipelines.fromPrs': true, 'monitors.pipelines.show': ['review'] }), ['review'])
})

test('adding or removing a project, a branch or a host changes no other setting', () => {
  const file = fresh()
  const shown = () => load(file)['monitors.pipelines.show']
  set('monitors.pipelines.projects', [`gitlab.com/${TEAM_PROJECT}`], file)
  assert.deepEqual(shown(), ['mine', 'review', 'started'])
  set('monitors.pipelines.refs', ['main'], file)
  assert.deepEqual(shown(), ['mine', 'review', 'started'])
  set('monitors.gitlabHosts', ['gl.example'], file)
  assert.equal(load(file)['monitors.gitlab'], false)
  writeFileSync(file, JSON.stringify({ 'monitors.pipelines.projects': [`gitlab.com/${TEAM_PROJECT}`] }))
  set('monitors.pipelines.projects', [], file)
  assert.deepEqual(shown(), ['mine', 'review', 'started', 'branches'], 'what an older version listed stays listed')
})

test('Reset to defaults also clears what an older version saved under a key since replaced', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'monitors.pipelines.keepFinished': '7d', 'monitors.pipelines.fromPrs': true, 'tray.noteHours': 3, 'jira.sprintTeam': 'customfield_10050=7', 'sandbox.agents': 'all', 'tickets.sandbox': true }))
  const v = resetAll(file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {})
  for (const key of ['monitors.pipelines.keepMins', 'monitors.pipelines.show', 'tray.noteMins', 'jira.fieldDefaults'] as const) assert.deepEqual(v[key], row(key).default, key)
})

test('a code color saved under its old British key carries over, and the old key goes on the next save', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'general.codeColours': 'nord' }))
  assert.equal(load(file)['general.codeColors'], 'nord')
  set('hub.askStopAgent', false, file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'general.codeColors': 'nord', 'hub.askStopAgent': false })
})

test('the terminal the installer had found carries over, and the choice after it sticks', () => {
  const file = fresh()
  const saved = { 'terminal.app': 'installer', 'terminal.installer': '/opt/own/konsole', 'general.tray': false }
  writeFileSync(file, JSON.stringify(saved))
  const before = load(file)
  assert.deepEqual([before['terminal.app'], before['terminal.path'], before['terminal.args']], ['other', '/opt/own/konsole', '-e'])
  set('general.tray', true, file)
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['terminal.app'], 'other')
  set('terminal.app', 'auto', file)
  assert.equal(load(file)['terminal.app'], 'auto')
  resetAll(file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {})
})

test('the worker’s own skill carries over as the Work skill, and the old name of Dominus’s means the new one', () => {
  const file = fresh()
  assert.equal(load(file)['agents.skill'], 'dominus:work')
  writeFileSync(file, JSON.stringify({ 'tickets.handoff.skill': 'acme:build' }))
  assert.equal(load(file)['agents.skill'], 'acme:build')
  set('hub.askStopAgent', false, file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'agents.skill': 'acme:build', 'hub.askStopAgent': false })
  writeFileSync(file, JSON.stringify({ 'agents.skill': 'dominus:ticket-work' }))
  assert.equal(load(file)['agents.skill'], 'dominus:work')
})

test('Default folder is General’s, first; Todo’s old Default repo carries over until it’s saved', () => {
  assert.equal(SECTIONS[0].id, 'general')
  const file = fresh()
  assert.equal(defaultFolderSetting(load(file)), '~', 'none set')
  writeFileSync(file, JSON.stringify({ 'todo.handoff.defaultRepo': '~/projects/personal' }))
  assert.equal(load(file)['general.folder'], '~/projects/personal')
  set('general.folder', '~/work', file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'general.folder': '~/work' }, 'the old key goes')
  writeFileSync(file, JSON.stringify({ 'todo.handoff.defaultRepo': '~/a' }))
  set('general.folder', row('general.folder').default, file)
  assert.equal(load(file)['general.folder'], '', 'reset stays reset')
})

test('an agent with no folder starts in the Default folder, or home when it isn’t on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'folder-'))
  const v = { ...load(fresh()), 'general.folder': dir }
  assert.equal(defaultFolder(v), dir)
  assert.equal(defaultFolder({ ...v, 'general.folder': join(dir, 'gone') }), homedir())
})

test('the approvals name order takes each of PR, ticket and branch once, in any order', () => {
  const r = row('approvals.groupBy')
  assert.deepEqual(r.default, ['mr', 'ticket', 'branch'])
  assert.equal(valid(r, ['branch', 'mr', 'ticket']), true)
  assert.equal(valid(r, ['mr', 'ticket']), false, 'all three')
  assert.equal(valid(r, ['mr', 'mr', 'ticket']), false, 'each once')
  assert.equal(valid(r, ['mr', 'ticket', 'agent']), false, 'only the three names')
})

test('a saved Sprint team becomes a field default, and clearing it stays cleared', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'settings-')), 'settings.json')
  writeFileSync(file, JSON.stringify({ 'jira.sprintTeam': 'customfield_10050=7' }))
  assert.deepEqual(load(file)['jira.fieldDefaults'], ['customfield_10050=7'])
  assert.deepEqual(setMany({ 'jira.fieldDefaults': ['customfield_10050=7', 'versions=3'] }, file)['jira.fieldDefaults'], ['customfield_10050=7', 'versions=3'])
  assert.deepEqual(setMany({ 'jira.fieldDefaults': [] }, file)['jira.fieldDefaults'], [])
})
