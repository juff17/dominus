import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunResult } from './proc.ts'
import { EDITORS } from '../settings/apps.ts'
import { type Backend, type Win, backendOf, editorTarget, folderTarget, kwinMatches, openOrFocus, pageHints, pageTarget, swayWindows, wmctrlWindows } from './windows.ts'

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

test("a page is the browser's window showing its ticket, MR or PR", () => {
  assert.deepEqual(pageHints('https://acme.atlassian.net/browse/ENG-412'), ['[ENG-412]'])
  assert.deepEqual(pageHints('https://acme.atlassian.net/jira/software/projects/ENG/boards/8?selectedIssue=ENG-9'), ['[ENG-9]'])
  assert.deepEqual(pageHints('https://gitlab.com/platform/api/-/merge_requests/512'), ['!512'])
  assert.deepEqual(pageHints('https://github.com/acme/gad/pull/77'), ['#77', 'acme/gad'])
  assert.deepEqual(pageHints('https://gitlab.com/platform/api/-/pipelines/4512'), [])
  assert.deepEqual(pageHints('not a url'), [])
  const p = pageTarget('https://acme.atlassian.net/browse/ENG-412', 'Zen Browser')
  assert.ok(p.is({ id: '1', title: '[ENG-412] Fix login - Jira — Zen Browser' }))
  assert.ok(!p.is({ id: '2', title: 'ENG-412 · work' }), 'a terminal tab named for it is not the page')
  assert.ok(!pageTarget('https://acme.atlassian.net/browse/ENG-41', 'Zen Browser').is({ id: '4', title: '[ENG-412] Fix login - Jira — Zen Browser' }), 'ENG-41 is not ENG-412')
  assert.ok(!p.is({ id: '5', title: 'ENG-412: fix login · Pull Request #77 · acme/gad · GitHub — Zen Browser' }), 'a PR named for the ticket')
  const pr = pageTarget('https://github.com/acme/gad/pull/12', 'Zen Browser')
  assert.ok(pr.is({ id: '6', title: 'Fix by jl · Pull Request #12 · acme/gad · GitHub — Zen Browser' }))
  assert.ok(!pr.is({ id: '7', title: 'Fix by jl · Pull Request #123 · acme/gad · GitHub — Zen Browser' }), '#12 is not #123')
  assert.ok(!pr.is({ id: '8', title: 'Fix by jl · Pull Request #12 · acme/gad-tools · GitHub — Zen Browser' }), 'nor another repo')
  assert.ok(!pr.is({ id: '9', title: 'Fix by jl · Pull Request #12 · acme/gad.js · GitHub — Zen Browser' }), 'nor one with a dot in its name')
  assert.ok(!pageTarget('https://gitlab.com/x/-/pipelines/1', 'Zen Browser').is({ id: '3', title: 'Pipeline — Zen Browser' }), 'no hint, never already open')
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
  const b = fake([[{ id: 'a', title: 'Hulu — Zen' }, { id: 'b', title: 'Mail — Zen' }], [{ id: 'a', title: 'Hulu — Zen' }, { id: 'b', title: 'Pipeline · api — Zen' }]])
  await openOrFocus(target('', '— Zen'), async () => '', deps(b))
  assert.deepEqual(b.activated, ['Pipeline · api — Zen'])
})

test('without a backend it only opens, and an open that fails says why', async () => {
  let opened = 0
  assert.equal(await openOrFocus(target('x'), async () => (opened++, ''), deps(null)), '')
  assert.equal(opened, 1)
  const b = fake([[]])
  assert.equal(await openOrFocus(target('x'), async () => 'no such file', deps(b)), 'no such file')
  assert.deepEqual(b.activated, [])
})
