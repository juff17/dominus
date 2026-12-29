import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { RunResult } from './proc.ts'
import { EDITORS } from '../settings/apps.ts'
import { type Backend, type Win, backendOf, defaultApp, editorTarget, folderTarget, kwinMatches, openOrFocus, pageHints, pageTarget, startFailure, swayWindows, wmctrlWindows } from './windows.ts'
import { ticketUrl } from '../../tests/fixtures/names.ts'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const ok = (out = ''): RunResult => ({ ok: true, out, err: '', exit: 0 })
const no: RunResult = { ok: false, out: '', err: 'nope', exit: 1 }

test("KWin's runner answer reads as windows, quotes and escapes and all", () => {
  const out = `([('0_{a1}', 'api — Dolphin', 'system-file-manager', 100, 0.8, {'subtext': <'Activate running window on Desktop 2'>}), ('0_{b2}', "it's here - Visual Studio Code", '', 30, 0.7, {'icon-data': <(1, 1, 4, true, 8, 4, [byte 0x00])>})],)`
  assert.deepEqual(kwinMatches(out), [
    { id: '0_{a1}', title: 'api — Dolphin' },
    { id: '0_{b2}', title: "it's here - Visual Studio Code" },
  ])
  assert.deepEqual(kwinMatches('([],)'), [])
})

test('wmctrl and Sway list their windows by id and title', () => {
  assert.deepEqual(wmctrlWindows('0x03a00003  0 host api — Dolphin\n0x04000007 -1 host \nbad line'), [
    { id: '0x03a00003', title: 'api — Dolphin' },
    { id: '0x04000007', title: '' },
  ])
  const tree = { type: 'root', nodes: [{ type: 'workspace', name: '1', nodes: [{ type: 'con', id: 7, name: 'api - Visual Studio Code', app_id: 'code' }], floating_nodes: [{ type: 'floating_con', id: 9, name: 'Files', window: 3 }] }] }
  assert.deepEqual(swayWindows(tree), [
    { id: '7', title: 'api - Visual Studio Code' },
    { id: '9', title: 'Files' },
  ])
})

test('the backend is the compositor that answers, and none without a session', async () => {
  const calls: string[][] = []
  const run = async (args: string[]) => (calls.push(args), args[0] === 'gdbus' ? ok() : no)
  assert.equal((await backendOf({ XDG_CURRENT_DESKTOP: 'KDE', XDG_RUNTIME_DIR: '/run/user/1' }, run))?.name, 'kwin')
  assert.equal(await backendOf({}, run), null)
  assert.equal(await backendOf({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', XDG_RUNTIME_DIR: '/r', XDG_SESSION_TYPE: 'wayland' }, async () => no), null, 'GNOME without Window Calls')
  assert.equal((await backendOf({ SWAYSOCK: '/s', XDG_RUNTIME_DIR: '/r' }, async a => (a[0] === 'swaymsg' ? ok() : no)))?.name, 'sway')
  assert.equal((await backendOf({ DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' }, async a => (a[0] === 'wmctrl' ? ok() : no)))?.name, 'wmctrl')
})

test('a folder is its file manager window, an editor its folder’s window', () => {
  const win = (title: string): Win => ({ id: title, title })
  const f = folderTarget('/home/u/projects/api', 'Dolphin', '/home/u')
  assert.ok(f.is(win('api — Dolphin')))
  assert.ok(!f.is(win('api2 — Dolphin')))
  assert.ok(!f.is(win('api - Visual Studio Code')))
  assert.ok(folderTarget('/home/u', 'Dolphin', '/home/u').is(win('Home — Dolphin')))
  assert.ok(folderTarget('/x/api', 'Files', '/home/u').is(win('api')), 'GNOME Files titles it with the name alone')
  const code = EDITORS.code.titles
  const e = editorTarget('/w/.claude/worktrees/desktop-app-design', code)
  assert.ok(e.is(win('Welcome - desktop-app-design - Visual Studio Code')))
  assert.ok(e.is(win('desktop-app-design - Visual Studio Code')))
  assert.ok(!e.is(win('Welcome - other - Visual Studio Code')))
  assert.ok(!e.is(win('desktop-app-design — Dolphin')))
  assert.ok(!e.is(win('desktop-app-design - other - Visual Studio Code')), 'a file of that name in another folder')
  const env = editorTarget('/home/u/dominus/.env', code)
  assert.ok(env.is(win('● .env - dominus - Visual Studio Code')))
  assert.ok(!env.is(win('.env - otherproj - Visual Studio Code')), "another project's .env")
  assert.ok(!editorTarget('', code).is(win('a - b - Visual Studio Code')), 'no path is no window')
  assert.ok(!editorTarget('/w/api', EDITORS.cursor.titles).is(win('api - Visual Studio Code')), "only the chosen editor's windows")
  assert.ok(editorTarget('/w/api', EDITORS.cursor.titles).is(win('api - Cursor')))
  assert.ok(e.is(win('README.md - desktop-app-design - Work - Visual Studio Code')), 'with a profile named after the folder')
  assert.ok(!folderTarget('', 'Dolphin', '/home/u').is(win('')))
})

test("a page is the browser's window showing its ticket or PR", () => {
  assert.deepEqual(pageHints(ticketUrl('ENG-412')), ['[ENG-412]'])
  assert.deepEqual(pageHints('https://acme.atlassian.net/jira/software/projects/ENG/boards/8?selectedIssue=ENG-9'), ['[ENG-9]'])
  assert.deepEqual(pageHints('https://gitlab.com/platform/api/-/merge_requests/512'), ['!512'])
  assert.deepEqual(pageHints('https://github.com/acme/gizmo/pull/77'), ['#77', 'acme/gizmo'])
  assert.deepEqual(pageHints('https://gitlab.com/platform/api/-/pipelines/4512'), [])
  assert.deepEqual(pageHints('not a url'), [])
  const p = pageTarget(ticketUrl('ENG-412'), 'Google Chrome')
  assert.ok(p.is({ id: '1', title: '[ENG-412] Fix login - Jira — Google Chrome' }))
  assert.ok(!p.is({ id: '2', title: 'ENG-412 · work' }), 'a terminal tab named for it is not the page')
  assert.ok(!pageTarget(ticketUrl('ENG-41'), 'Google Chrome').is({ id: '4', title: '[ENG-412] Fix login - Jira — Google Chrome' }), 'ENG-41 is not ENG-412')
  assert.ok(!p.is({ id: '5', title: 'ENG-412: fix login · Pull Request #77 · acme/gizmo · GitHub — Google Chrome' }), 'a PR named for the ticket')
  const pr = pageTarget('https://github.com/acme/gizmo/pull/12', 'Google Chrome')
  assert.ok(pr.is({ id: '6', title: 'Fix by jd · Pull Request #12 · acme/gizmo · GitHub — Google Chrome' }))
  assert.ok(!pr.is({ id: '7', title: 'Fix by jd · Pull Request #123 · acme/gizmo · GitHub — Google Chrome' }), '#12 is not #123')
  assert.ok(!pr.is({ id: '8', title: 'Fix by jd · Pull Request #12 · acme/gizmo-tools · GitHub — Google Chrome' }), 'nor another repo')
  assert.ok(!pr.is({ id: '9', title: 'Fix by jd · Pull Request #12 · acme/gizmo.js · GitHub — Google Chrome' }), 'nor one with a dot in its name')
  assert.ok(!pageTarget('https://gitlab.com/x/-/pipelines/1', 'Google Chrome').is({ id: '3', title: 'Pipeline — Google Chrome' }), 'no hint, never already open')
})

function fake(lists: Win[][]): Backend & { activated: string[] } {
  const activated: string[] = []
  let n = 0
  return { name: 'fake', activated, list: async () => lists[Math.min(n++, lists.length - 1)], activate: async w => (activated.push(w.title), true) }
}
const target = (title: string, owner?: string) => ({ is: (w: Win) => w.title === title, owner: owner ? (w: Win) => w.title.endsWith(owner) : undefined, terms: [] })
const deps = (backend: Backend | null) => ({ backend, log, sleep: async () => {}, waitMs: 1000 })

test('a window that shows it already comes to the front, and nothing opens', async () => {
  const b = fake([[{ id: '1', title: 'api — Dolphin' }]])
  let opened = 0
  assert.equal(await openOrFocus(target('api — Dolphin'), async () => (opened++, ''), deps(b)), '')
  assert.deepEqual(b.activated, ['api — Dolphin'])
  assert.equal(opened, 0)
})

test('with none, it opens, then raises the window once it shows', async () => {
  const b = fake([[], [], [{ id: '1', title: 'api — Dolphin' }]])
  let opened = 0
  assert.equal(await openOrFocus(target('api — Dolphin'), async () => (opened++, ''), deps(b)), '')
  assert.equal(opened, 1)
  assert.deepEqual(b.activated, ['api — Dolphin'])
})

test("a page with no hint raises the browser window whose title changed: where the tab went", async () => {
  const b = fake([[{ id: 'a', title: 'Hulu — Chrome' }, { id: 'b', title: 'Mail — Chrome' }], [{ id: 'a', title: 'Hulu — Chrome' }, { id: 'b', title: 'Pipeline · api — Chrome' }]])
  await openOrFocus(target('', '— Chrome'), async () => '', deps(b))
  assert.deepEqual(b.activated, ['Pipeline · api — Chrome'])
})

test('without a backend it only opens, and an open that fails says why', async () => {
  let opened = 0
  assert.equal(await openOrFocus(target('x'), async () => (opened++, ''), deps(null)), '')
  assert.equal(opened, 1)
  const b = fake([[]])
  assert.equal(await openOrFocus(target('x'), async () => 'no such file', deps(b)), 'no such file')
  assert.deepEqual(b.activated, [])
})

test('an app that fails to start says why, and no window comes to the front', async () => {
  const b = fake([[{ id: 'a', title: 'Mail — Chrome' }], [{ id: 'a', title: 'Inbox — Chrome' }]])
  const answers = ['', 'exit-code']
  const steady = fake([[{ id: 'a', title: 'Mail — Chrome' }]])
  assert.equal(await openOrFocus(target('', '— Chrome'), async () => '', { ...deps(steady), failed: async () => answers.shift() ?? '' }), 'exit-code')
  assert.equal(await openOrFocus(target('', '— Chrome'), async () => '', { ...deps(b), failed: async () => 'exit-code' }), 'exit-code')
  assert.deepEqual([...steady.activated, ...b.activated], [])
})

test("only the app's own failure since the click counts", async () => {
  const at = 1_798_571_631_939
  const line = (unit: string, ms: number) => JSON.stringify({ USER_UNIT: unit, UNIT_RESULT: 'exit-code', __REALTIME_TIMESTAMP: String(ms * 1000) })
  const asked: string[][] = []
  const journal = (...lines: string[]) => async (args: string[]) => (asked.push(args), ok(`${lines.join('\n')}\n`))
  assert.equal(await startFailure('google-chrome.desktop', at, journal(line('app-google\\x2dchrome@1f.service', at + 5))), 'exit-code')
  assert.deepEqual(asked[0], ['journalctl', '--user', '--quiet', '--no-pager', '--output=json', '--since=@1798571631', 'MESSAGE_ID=d9b373ed55a64feb8242e02dbe79a49c'])
  assert.equal(await startFailure('google-chrome.desktop', at, journal(line('app-google\\x2dchrome@1f.service', at - 5))), '', 'an earlier click')
  assert.equal(await startFailure('google-chrome.desktop', at, journal(line('app-google\\x2dchrome\\x2dbeta@1f.service', at + 5))), '', 'another app')
  assert.equal(await startFailure('google-chrome.desktop', at, journal()), '')
  assert.equal(await startFailure('google-chrome.desktop', at, async () => no), '', 'no journal to read')
  assert.equal(await startFailure('', at, journal(line('app-@1f.service', at + 5))), '', 'no known app')
})

test('the default app keeps its id, with or without a name to show', async t => {
  const data = mkdtempSync(join(tmpdir(), 'dominus-apps-'))
  t.after(() => rmSync(data, { recursive: true }))
  mkdirSync(join(data, 'applications'))
  writeFileSync(join(data, 'applications', 'google-chrome.desktop'), '[Desktop Entry]\nName=Google Chrome\n')
  const env = { HOME: data, XDG_DATA_HOME: data, XDG_DATA_DIRS: '/none' }
  const isDefault = (id: string) => defaultApp('x-scheme-handler/https', env, async () => ok(`${id}\n`))
  assert.deepEqual(await isDefault('google-chrome.desktop'), { id: 'google-chrome.desktop', name: 'Google Chrome' })
  assert.deepEqual(await isDefault('gone.desktop'), { id: 'gone.desktop', name: '' })
  assert.deepEqual(await isDefault(''), { id: '', name: '' })
})
