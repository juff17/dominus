import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { defaultFolder, defaultFolderSetting, load, parseHosts, parseList, reset, resetAll, set, valid } from './settings.ts'
import { ROWS, SECTIONS, type SettingKey, row } from './catalog.ts'
import { type FixedLine, isSetting } from './rows.ts'

const fresh = () => join(mkdtempSync(join(tmpdir(), 'settings-')), 'settings.json')

const isPanel = (s: (typeof SECTIONS)[number]): boolean => s.rows.length === 1 && 'picker' in s.rows[0]

test('keys are unique and every default is a valid value', () => {
  assert.equal(new Set(ROWS.map(r => r.key)).size, ROWS.length)
  for (const r of ROWS) assert.ok(valid(r, r.default), r.key)
  for (const s of SECTIONS) assert.ok(s.rows.some(isSetting) || isPanel(s), s.name)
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
  reset('prBabysit.interval', file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'some.future.key': 1, 'newAgent.task.model': 'sonnet' })
  assert.throws(() => set('prBabysit.interval', 5, file))
  assert.throws(() => set('no.such.key' as SettingKey, 1, file))
})

test('set holds a lock from its read to its write, and takes over one a writer that died left', () => {
  const file = fresh()
  const lock = `${file}.lock`
  mkdirSync(lock)
  const then = (Date.now() - 10_000) / 1000
  utimesSync(lock, then, then)
  set('prBabysit.interval', 120, file)
  assert.equal(load(file)['prBabysit.interval'], 120)
  assert.equal(existsSync(lock), false, 'released once written')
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
  assert.deepEqual(['approvals.retry', 'sandbox.agents'].map(look), ['radio', 'radio'])
  assert.deepEqual(['newAgent.task.model', 'todo.handoff.mode', 'todo.filing.effort', 'general.codeColors'].map(look), ['menu', 'menu', 'menu', 'menu'])
  assert.deepEqual(['newAgent.recent', 'locate.depth', 'todo.keepDone'].map(look), ['menu', 'menu', undefined], 'a short range of numbers is a dropdown, a long one a box')
})

test('fixed rows show a value but are not settings', () => {
  const fixed = SECTIONS.flatMap(s => s.rows).filter((r): r is FixedLine => 'fixed' in r && Boolean(r.fixed))
  assert.ok(fixed.some(r => r.label === 'Approve a deployment' && r.fixed === 'always asks you'))
  for (const r of fixed) assert.equal((r as { key?: string }).key, undefined)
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

test('review agents: off by default, a switch under Settings › PRs', () => {
  assert.equal(load(fresh())['monitors.reviewAgents'], false)
  assert.equal(row('monitors.reviewAgents').type, 'bool')
  assert.ok(SECTIONS.find(s => s.id === 'prs')!.rows.some(r => 'key' in r && r.key === 'monitors.reviewAgents'))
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
    logs: ['newAgent.logs.model', 'newAgent.logs.effort', 'newAgent.logs.mode'],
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
})

test('a list: words comma apart, each once and matching its row; too many or a bad one isn’t taken', () => {
  const projects = row('monitors.pipelines.projects')
  assert.deepEqual(parseList(projects, ' gitlab.example.com/platform/api, github.com/jl/dotfiles ,, gitlab.example.com/platform/api'), ['gitlab.example.com/platform/api', 'github.com/jl/dotfiles'])
  assert.deepEqual(parseList(projects, ''), [])
  assert.equal(parseList(projects, 'platform/api'), null, 'a project names its host')
  const refs = row('monitors.pipelines.refs')
  assert.deepEqual(parseList(refs, 'default branch, v*, release/*'), ['default branch', 'v*', 'release/*'])
  assert.equal(parseList(refs, 'two words'), null)
  assert.equal(valid(refs, Array.from({ length: 13 }, (_, i) => `c${i}`)), false, 'no more than twelve')
  assert.equal(valid(refs, ['v1', 'v1']), false, 'each once')
})

test('Environments always has local: typed without it, it goes first; a saved list without it isn’t taken', () => {
  const envs = row('monitors.logs.envs')
  assert.deepEqual(parseList(envs, 'qa, eu'), ['local', 'qa', 'eu'])
  assert.deepEqual(parseList(envs, 'eu, local'), ['eu', 'local'], 'where you put it')
  assert.deepEqual(parseList(envs, ''), ['local'])
  assert.equal(parseList(envs, 'qa-*'), null, 'a name, not a pattern')
  assert.equal(valid(envs, ['qa']), false)
  assert.equal(valid(envs, ['local']), true)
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

test('the old Retry flaky jobs switch, turned off, carries over to Approvals as ask me', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'monitors.pipelines.autoRetry': false }))
  assert.equal(load(file)['approvals.pipelineRetry'], 'ask')
  writeFileSync(file, JSON.stringify({ 'monitors.pipelines.autoRetry': true }))
  assert.equal(load(file)['approvals.pipelineRetry'], 'auto')
})

test('a code color saved under its old British key carries over, and the old key goes on the next save', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'general.codeColours': 'nord' }))
  assert.equal(load(file)['general.codeColors'], 'nord')
  set('hub.askStopAgent', false, file)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'general.codeColors': 'nord', 'hub.askStopAgent': false })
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
  reset('general.folder', file)
  assert.equal(load(file)['general.folder'], '', 'reset stays reset')
})

test('an agent with no folder starts in the Default folder, or home when it isn’t on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'folder-'))
  const v = { ...load(fresh()), 'general.folder': dir }
  assert.equal(defaultFolder(v), dir)
  assert.equal(defaultFolder({ ...v, 'general.folder': join(dir, 'gone') }), homedir())
})

test('auto-start: off by default, with 7 days, at most 30 so an attach record outlives every PR it covers', () => {
  const v = load(fresh())
  assert.equal(v['monitors.autoStart'], false)
  assert.equal(v['monitors.autoStartDays'], 7)
  const days = row('monitors.autoStartDays')
  assert.deepEqual([days.type, days.min, days.max], ['number', 1, 30])
})

test('comment rules take usernames and a known action, and round-trip', () => {
  const r = row('prBabysit.commentRules')
  const alice = { match: { authors: ['alice', 'renovate[bot]'] }, action: 'fix' }
  assert.ok(valid(r, [alice, { match: { authors: ['dependabot[bot]'] }, action: 'ignore' }]))
  assert.ok(!valid(r, [{ match: { authors: [] }, action: 'fix' }]))
  assert.ok(!valid(r, [{ match: { authors: ['alice', 'Alice'] }, action: 'fix' }]))
  assert.ok(!valid(r, [{ match: { authors: ['al ice'] }, action: 'fix' }]))
  assert.ok(!valid(r, [{ match: { authors: ['alice'] }, action: 'merge' }]))
  assert.ok(!valid(r, [{ authors: ['alice'], action: 'fix' }]))
  const file = fresh()
  set('prBabysit.commentRules', [alice], file)
  assert.deepEqual(load(file)['prBabysit.commentRules'], [alice])
})

test('saved comment rules a later version added are skipped, the rest kept', () => {
  const file = fresh()
  const known = { match: { authors: ['alice'] }, action: 'ask' }
  writeFileSync(file, JSON.stringify({ 'prBabysit.commentRules': [{ match: { labels: ['docs'] }, action: 'fix' }, known, { match: { authors: ['bob'] }, action: 'label' }] }))
  assert.deepEqual(load(file)['prBabysit.commentRules'], [known])
})

test('the approvals name order takes each of PR, ticket and branch once, in any order', () => {
  const r = row('approvals.groupBy')
  assert.deepEqual(r.default, ['mr', 'ticket', 'branch'])
  assert.equal(valid(r, ['branch', 'mr', 'ticket']), true)
  assert.equal(valid(r, ['mr', 'ticket']), false, 'all three')
  assert.equal(valid(r, ['mr', 'mr', 'ticket']), false, 'each once')
  assert.equal(valid(r, ['mr', 'ticket', 'agent']), false, 'only the three names')
})
