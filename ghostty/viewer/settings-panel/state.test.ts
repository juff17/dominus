import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'

import { tokens } from '../../tui/term.ts'
import { get, set } from '../../settings/settings.ts'
import { SECTIONS, row } from '../../settings/catalog.ts'
import { isSetting } from '../../settings/rows.ts'
import * as nav from './state.ts'
import { AGENTS } from '../../settings/prompts.ts'
import { type FileInput, type Input, type ModeItem, type SettingsState, current, items, mayClose, onKey, start } from './state.ts'
import { logger } from '../../core/log.ts'
import { createContext } from '../../daemon/context.ts'
import { routesCaller } from '../../daemon/routes.test.ts'
import { settingsRoutes } from '../../daemon/settings.ts'

const LEFT = '\x1b[D'
const RIGHT = '\x1b[C'
const UP = '\x1b[A'
const DOWN = '\x1b[B'

// Each test gets its own empty settings file.
beforeEach(() => {
  process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'settings-nav-')), 'settings.json')
})

function on(key: string) {
  const sec = SECTIONS.findIndex(s => s.rows.some(r => isSetting(r) && r.key === key))
  const s = start(SECTIONS[sec].id)
  s.sel = items(s).findIndex(r => r.key === key)
  return s
}
// dominusd's settings routes answer in this process, over each test's own
// settings file. Keybinds go to this stand-in, never to tmux or Ghostty.
let applyKeys: () => string = () => ''
nav.effects.api = routesCaller(settingsRoutes(createContext(logger('dominusd')), () => applyKeys()))

// Each key, then dominusd's answers to what they changed.
async function press(s: SettingsState, ...keys: string[]) {
  const out = keys.map(k => onKey(s, k))
  await nav.settled()
  return out
}

test('← lowers a number and → raises it, a step at a time', async () => {
  const key = 'layout.diagramsPercent'
  const s = on(key)
  const { default: def, step } = row(key)
  await press(s, LEFT)
  assert.equal(get(key), def - step)
  await press(s, LEFT, LEFT)
  assert.equal(get(key), def - 3 * step)
  await press(s, RIGHT)
  assert.equal(get(key), def - 2 * step)
  await press(s, 'l')
  assert.equal(get(key), def - step)
  await press(s, 'h')
  assert.equal(get(key), def - 2 * step)
})

test('a number stops at the ends of its range', async () => {
  const key = 'layout.diagramsPercent'
  const s = on(key)
  set(key, row(key).min)
  await press(s, LEFT)
  assert.equal(get(key), row(key).min)
  set(key, row(key).max)
  await press(s, RIGHT)
  assert.equal(get(key), row(key).max)
})

test('← and → walk a choice back and on, round the list', async () => {
  const key = 'newAgent.task.model'
  const s = on(key)
  const values = row(key).choices.map(c => c.value)
  const at = values.indexOf(row(key).default)
  await press(s, RIGHT)
  assert.equal(get(key), values[(at + 1) % values.length])
  await press(s, LEFT, LEFT)
  assert.equal(get(key), values[(at - 1 + values.length) % values.length])
})

test('on a row of flags ← and → pick a flag, and space turns it over', async () => {
  const key = 'hub.broke'
  const s = on(key)
  const values = row(key).choices.map(c => c.value)
  await press(s, RIGHT, RIGHT)
  assert.equal(s.flag, 2)
  await press(s, LEFT, LEFT, LEFT)
  assert.equal(s.flag, values.length - 1)
  assert.deepEqual(get(key), row(key).default)
  await press(s, ' ')
  assert.deepEqual(get(key), values.slice(0, -1))
})

test('space turns a switch over, and r puts it back', async () => {
  const key = 'hub.askStopMonitor'
  const s = on(key)
  await press(s, ' ')
  assert.equal(get(key), !row(key).default)
  await press(s, 'r')
  assert.equal(get(key), row(key).default)
})

test('↑ and ↓ move between settings, stopping at the ends', async () => {
  const s = start('newAgent')
  await press(s, DOWN, DOWN)
  assert.equal(s.sel, 2)
  await press(s, UP)
  assert.equal(s.sel, 1)
  await press(s, UP, UP)
  assert.equal(s.sel, 0)
  await press(s, 'G', DOWN)
  assert.equal(current(s), items(s).at(-1))
})

test('tab and shift+tab move between sections, round the list', async () => {
  const s = start(SECTIONS[0].id)
  await press(s, DOWN, '\t')
  assert.deepEqual([s.sec, s.sel], [1, 0])
  await press(s, '\x1b[Z', '\x1b[Z')
  assert.equal(s.sec, SECTIONS.length - 1)
})

// Ctrl+C and the Settings key close it in the overlay (tui/overlay.ts), when
// mayClose says they may.
test('esc and q close it; other keys don’t', async () => {
  for (const k of ['\x1b', 'q']) assert.equal(onKey(start(), k), 'quit', JSON.stringify(k))
  for (const k of [LEFT, RIGHT, UP, DOWN, ' ', 'x', 'e', 'v']) assert.equal(onKey(start(), k), undefined, JSON.stringify(k))
})

test('a failed save shows in the footer and leaves the value', async () => {
  // Its folder is a file, so the folder can't be made.
  const file = join(mkdtempSync(join(tmpdir(), 'settings-nav-')), 'file')
  writeFileSync(file, '')
  process.env.AGENT_HUB_SETTINGS = join(file, 'settings.json')
  const s = on('layout.diagramsPercent')
  await press(s, LEFT)
  assert.match(s.note?.text ?? '', /^Couldn't save/)
  assert.equal(get('layout.diagramsPercent'), row('layout.diagramsPercent').default)
})

// Clicks used to step a value forward wherever they landed, ‹ included, so
// the panel takes keys only now.
test('takes no clicks: a click is a mouse report, never a key', async () => {
  assert.equal((nav as Record<string, unknown>).onMouse, undefined)
  const click = [...tokens('\x1b[<0;60;8M\x1b[<0;60;8m')]
  assert.equal(click.length, 2)
  assert.ok(click.every(t => t.mouse && !t.key))
})

test('Task, the hand-off and filing say where their instructions are, and ↑↓ passes over it', async () => {
  const where = SECTIONS.flatMap(x => x.rows.flatMap(r => ('prompt' in r ? [r.prompt] : [])))
  assert.deepEqual(where.sort(), [...AGENTS].sort())
  for (const x of SECTIONS) assert.ok(!items(start(x.id)).some(r => 'prompt' in r), x.id)
  assert.ok(!SECTIONS.some(x => x.rows.some(r => 'type' in r && (r.type as string) === 'skill')), 'no skills to pick')
})

test('↵ on a keybind waits for a key, which is saved and applied', async () => {
  let applied = 0
  applyKeys = () => {
    applied++
    return ''
  }
  const s = on('keys.help')
  await press(s, '\r')
  assert.equal(s.capture, true)
  await press(s, '\x1bx')
  assert.deepEqual([s.capture, get('keys.help'), applied], [false, 'alt+x', 1])
  await press(s, '\x7f')
  assert.equal(get('keys.help'), '')
  await press(s, 'r')
  assert.equal(get('keys.help'), 'alt+h')
})

test('a keybind another row has is refused, and esc cancels the wait', async () => {
  applyKeys = () => ''
  const s = on('keys.help')
  await press(s, '\r', '\x1bt')
  assert.match(s.note?.text ?? '', /taken by Todo popup/)
  assert.equal(get('keys.help'), 'alt+h')
  assert.equal((await press(s, '\r', '\x1b'))[1], undefined)
  assert.equal(s.capture, false)
  await press(s, LEFT, RIGHT)
  assert.equal(get('keys.help'), 'alt+h')
})

test('the overlay’s own keys may close it, but not while a path is typed or a key captured', async () => {
  assert.equal(mayClose(start()), true)
  assert.equal(mayClose({ ...start(), capture: true }), false)
})

function onMode(i: number) {
  const s = start('workspace')
  s.sel = items(s).findIndex(r => r.type === 'mode' && r.index === i)
  return s
}
const modes = () => get('workspace.modes').map(m => `${m.id}${m.on ? '' : ' off'}`)

test('Workspace lists a row per viewer mode, then one to add a mode', async () => {
  const s = start('workspace')
  const rows = items(s).filter(r => r.key === 'workspace.modes')
  assert.deepEqual(rows.map(r => r.label), ['Files', 'Diff', 'Todo', 'Diagrams', '+ Add a mode'])
})

test('space turns a mode off and on, but the last one on stays on', async () => {
  const s = onMode(1)
  await press(s, ' ')
  assert.deepEqual(modes(), ['files', 'diff off', 'todo', 'diagrams'])
  await press(s, RIGHT)
  assert.deepEqual(modes(), ['files', 'diff', 'todo', 'diagrams'])
  set('workspace.modes', [{ id: 'files', on: true }, { id: 'diff', on: false }, { id: 'todo', on: false }, { id: 'diagrams', on: false }])
  await press(onMode(0), ' ')
  assert.equal(get('workspace.modes')[0].on, true)
})

test('J and K move a mode down and up, and it stays selected', async () => {
  const s = onMode(0)
  await press(s, 'J', 'J')
  assert.deepEqual(modes(), ['diff', 'todo', 'files', 'diagrams'])
  assert.equal((current(s) as ModeItem).mode.id, 'files')
  await press(s, 'K')
  assert.deepEqual(modes(), ['diff', 'files', 'todo', 'diagrams'])
  await press(onMode(3), 'J')
  assert.deepEqual(modes(), ['diff', 'files', 'todo', 'diagrams'], 'the last stays last')
})

test('a adds a mode from a name and a command; esc gives up', async () => {
  const s = onMode(0)
  await press(s, 'a', ...'lazygit', '\r', ...'lazygit', '\r')
  assert.deepEqual(get('workspace.modes').at(-1), { id: 'x-lazygit', name: 'lazygit', cmd: 'lazygit', on: true })
  assert.equal((current(s) as ModeItem).mode.id, 'x-lazygit')
  assert.equal(s.input, null)
  await press(s, 'a', ...'tig', '\x1b')
  assert.equal(s.input, null)
  assert.equal(get('workspace.modes').length, 5)
})

test('typing into a new mode takes q and esc as text, not as closing the panel', async () => {
  const s = onMode(0)
  assert.deepEqual(await press(s, 'a', 'q'), [undefined, undefined])
  assert.equal(s.input?.text, 'q')
  await press(s, '\x7f', '\r')
  assert.equal(s.input?.field, 'name', 'a name is needed first')
  nav.typeText(s, 'two\nlines')
  assert.equal(s.input?.text, 'two lines')
})

test('an emoji typed into a new mode is kept, though it is two UTF-16 units', async () => {
  const s = onMode(0)
  await press(s, 'a', ...tokens(Buffer.from('🚀 x')).map(tok => tok.key ?? ''))
  assert.equal(s.input?.text, '🚀 x')
})

test('x removes a mode you added, never a built-in one', async () => {
  set('workspace.modes', [...get('workspace.modes'), { id: 'x-tig', name: 'tig', cmd: 'tig', on: true }])
  await press(onMode(1), 'x')
  assert.equal(get('workspace.modes').length, 5)
  await press(onMode(4), 'x')
  assert.deepEqual(modes(), ['files', 'diff', 'todo', 'diagrams'])
})

test('r on a mode puts the built-in ones back in order and on, keeping added ones', async () => {
  set('workspace.modes', [{ id: 'x-tig', name: 'tig', cmd: 'tig', on: true }, { id: 'todo', on: false }, { id: 'files', on: true }])
  const s = onMode(0)
  await press(s, 'r')
  assert.deepEqual(modes(), ['files', 'diff', 'todo', 'diagrams', 'x-tig'])
  assert.equal((current(s) as ModeItem).mode.id, 'x-tig', 'the reset mode stays selected')
})

test('without yazi, Files alone on is refused, as the viewer pane could run nothing', async () => {
  const hasYazi = nav.effects.hasYazi
  try {
    nav.effects.hasYazi = () => false
    set('workspace.modes', [{ id: 'files', on: true }, { id: 'diff', on: true }, { id: 'todo', on: false }, { id: 'diagrams', on: false }])
    const s = onMode(1)
    await press(s, ' ')
    assert.deepEqual(modes(), ['files', 'diff', 'todo off', 'diagrams off'])
    assert.notEqual(s.note, null)
    nav.effects.hasYazi = () => true
    await press(s, ' ')
    assert.deepEqual(modes(), ['files', 'diff off', 'todo off', 'diagrams off'])
  } finally {
    nav.effects.hasYazi = hasYazi
  }
})

test('a mode taken out from elsewhere leaves the cursor on the row it was on', async () => {
  const tig = { id: 'x-tig', name: 'tig', cmd: 'tig', on: true }
  set('workspace.modes', [...get('workspace.modes'), tig])
  // On the last row, as the panel last drew it.
  const last = on('workspace.startMode')
  await press(last, DOWN)
  // Another client's panel, or a hand edit, takes x-tig out.
  set('workspace.modes', get('workspace.modes').filter(m => m.id !== 'x-tig'))
  await press(last, RIGHT)
  assert.equal(current(last).key, 'workspace.popupsWhenOff')
  assert.equal(get('workspace.popupsWhenOff'), 'off')

  set('workspace.modes', [...get('workspace.modes'), tig])
  const mid = on('workspace.startMode')
  await press(mid, 'v')
  set('workspace.modes', get('workspace.modes').filter(m => m.id !== 'x-tig'))
  await press(mid, RIGHT)
  assert.equal(current(mid).key, 'workspace.startMode')
  assert.equal(get('workspace.startMode'), 'files')
  assert.equal(get('workspace.popupsWhenOff'), 'off', 'the row now at its old place is left alone')
})

test('the footer note goes when the cursor moves off its row', async () => {
  applyKeys = () => ''
  const s = on('keys.help')
  await press(s, '\r', '\x1bt')
  assert.notEqual(s.note, null)
  await press(s, DOWN)
  assert.equal(s.note, null)
  await press(s, UP, '\r', '\x1bt')
  assert.notEqual(s.note, null)
  await press(s, '\t')
  assert.equal(s.note, null)
})

test('a keybind saved but not taken up says so, not that it was not saved', async () => {
  applyKeys = () => {
    throw new Error('EPERM')
  }
  try {
    const s = on('keys.help')
    await press(s, '\r', '\x1bx')
    assert.equal(get('keys.help'), 'alt+x')
    assert.doesNotMatch(s.note?.text ?? '', /^Couldn't save/)
    assert.match(s.note?.text ?? '', /EPERM/)
    // tmux refusing the file, which apply() says rather than throws.
    applyKeys = () => 'keys.tmux.conf:3: unknown command: bnid'
    await press(s, '\r', '\x1by')
    assert.equal(s.note?.text, 'Saved, but not applied: keys.tmux.conf:3: unknown command: bnid')
  } finally {
    applyKeys = () => ''
  }
})

test('J and K still change section outside the list of modes', async () => {
  const s = on('workspace.startMode')
  await press(s, 'J')
  assert.equal(SECTIONS[s.sec].id, 'layout')
})

test('↵ on Sound file types a path; only a file that is there is saved, and backspace clears it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sound-'))
  const ding = join(dir, 'ding.oga')
  writeFileSync(ding, '')
  const s = on('tray.soundFile')
  await press(s, '\r', ...join(dir, 'nope.oga'), '\r')
  assert.match(s.note?.text ?? '', /No file at/)
  assert.notEqual(s.input, null, 'stays open to fix it')
  assert.equal(get('tray.soundFile'), '')
  await press(s, '\x1b', '\r', ...'ding.oga', '\r')
  assert.match(s.note?.text ?? '', /whole path/)
  await press(s, '\x1b', '\r', ...ding, '\r')
  assert.equal(s.input, null)
  assert.equal(get('tray.soundFile'), ding)
  await press(s, '\r')
  assert.equal((s.input as Input | null)?.text, ding, 'starts from the path it has')
  await press(s, '\x1b', RIGHT, '\x7f')
  assert.equal(get('tray.soundFile'), '')
})

test('↵ on Default repo takes a folder, not a file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'repo-'))
  const file = join(dir, 'README')
  writeFileSync(file, '')
  const s = on('general.folder')
  await press(s, '\r', ...file, '\r')
  assert.match(s.note?.text ?? '', /No folder at/)
  assert.equal(get('general.folder'), '')
  await press(s, '\x1b', '\r', ...dir, '\r')
  assert.equal(s.input, null)
  assert.equal(get('general.folder'), dir)
})

test('a path that is not whole, or has a line break, is not a sound file', async () => {
  const r = row('tray.soundFile')
  assert.ok(set('tray.soundFile', '~/a.oga'))
  assert.throws(() => set('tray.soundFile', 'a.oga'))
  assert.throws(() => set('tray.soundFile', '/a\nb.oga'))
  assert.equal(r.default, '')
})

test('a typed path completes as in a shell: tab fills in, steps through matches, → takes the suggestion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'repos-'))
  for (const d of ['alpha', 'alphabet', 'beta']) mkdirSync(join(dir, d))
  writeFileSync(join(dir, 'bee.txt'), '')
  const s = on('general.folder')
  await press(s, '\r', ...`${dir}/b`, '\t')
  assert.equal(s.input?.text, `${dir}/beta/`, 'a folder row offers only folders')
  await press(s, '\x15', ...`${dir}/al`, '\t')
  assert.equal(s.input?.text, `${dir}/alpha`, 'what several share')
  await press(s, '\t', '\t')
  assert.equal(s.input?.text, `${dir}/alphabet/`, 'then each in turn')
  await press(s, '\x1b[Z')
  assert.equal(s.input?.text, `${dir}/alpha/`)
  await press(s, '\x17', ...'al')
  assert.equal(s.input?.text, `${dir}/al`, 'ctrl+w takes a word back')
  assert.equal(nav.pathGhost(s.input as Input), 'pha/')
  await press(s, RIGHT, '\r')
  assert.equal(get('general.folder'), `${dir}/alpha`, 'saved without the slash')
  const f = on('tray.soundFile')
  await press(f, '\r', ...`${dir}/be`, '\t')
  assert.equal((f.input as FileInput).menu?.names.join(' '), 'bee.txt beta', 'a file row offers files too')
})

test('the home folder can be the default repo, typed as ~/', async () => {
  const s = on('general.folder')
  await press(s, '\r', ...'~/', '\r')
  assert.equal(s.input, null)
  assert.equal(get('general.folder'), '~/')
})

test('a typed path stops at the longest one a setting takes, as a pasted one does', async () => {
  const s = on('tray.soundFile')
  await press(s, '\r', ...`/${'a'.repeat(600)}`)
  assert.equal(s.input?.text.length, 500)
})

test('a save that fails keeps what was typed in the footer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sound-'))
  const ding = join(dir, 'ding.oga')
  writeFileSync(ding, '')
  // Its folder is a file, so the folder can't be made.
  const file = join(mkdtempSync(join(tmpdir(), 'settings-nav-')), 'file')
  writeFileSync(file, '')
  process.env.AGENT_HUB_SETTINGS = join(file, 'settings.json')
  const f = on('tray.soundFile')
  await press(f, '\r', ...ding, '\r')
  assert.match(f.note?.text ?? '', /^Couldn't save/)
  assert.equal(f.input?.text, ding)
  const m = onMode(0)
  await press(m, 'a', ...'lazygit', '\r', ...'lazygit', '\r')
  assert.match(m.note?.text ?? '', /^Couldn't save/)
  assert.deepEqual([m.input?.field, m.input?.text], ['cmd', 'lazygit'])
})

test('a row of hosts: ↵ types them in the footer, ↵ saves, a bad list stays to fix, backspace clears', async () => {
  const s = on('monitors.gitlabHosts')
  await press(s, '\r')
  assert.deepEqual(s.input, { field: 'hosts', key: 'monitors.gitlabHosts', label: 'GitLab hosts', text: '' })
  for (const t of tokens('gitlab.example.com bad/host')) await press(s, t.key ?? '')
  await press(s, '\r')
  assert.match(s.note?.text ?? '', /Not a list of hosts/)
  assert.deepEqual(get('monitors.gitlabHosts'), [])
  for (let i = 0; i < 9; i++) await press(s, '\x7f')
  nav.typeText(s, ', git.corp.example')
  await press(s, '\r')
  assert.equal(s.input, null)
  assert.deepEqual(get('monitors.gitlabHosts'), ['gitlab.example.com', 'git.corp.example'])
  await press(s, '\r')
  assert.equal((s.input as Input | null)?.text, 'gitlab.example.com, git.corp.example', 'it starts from the hosts it has')
  await press(s, '\x1b', LEFT, '\x7f')
  assert.deepEqual(get('monitors.gitlabHosts'), [], '← does nothing; backspace clears')
})

test('a row of words: ↵ types them comma apart, a bad one stays to fix, backspace clears to the empty label', async () => {
  const s = on('monitors.logs.protected')
  await press(s, '\r')
  assert.deepEqual(s.input, { field: 'list', key: 'monitors.logs.protected', label: 'Protected', text: '' })
  nav.typeText(s, 'eu, two words')
  await press(s, '\r')
  assert.match(s.note?.text ?? '', /Not a list it takes/)
  assert.deepEqual(get('monitors.logs.protected'), [])
  for (let i = 0; i < 10; i++) await press(s, '\x7f')
  nav.typeText(s, 'us-*')
  await press(s, '\r')
  assert.equal(s.input, null)
  assert.deepEqual(get('monitors.logs.protected'), ['eu', 'us-*'])
  await press(s, '\x7f')
  assert.deepEqual(get('monitors.logs.protected'), [])
})

test('Environments: backspace clears it to local alone, which it always keeps', async () => {
  const s = on('monitors.logs.envs')
  await press(s, '\x7f')
  assert.deepEqual(get('monitors.logs.envs'), ['local'])
  await press(s, '\r')
  nav.typeText(s, ', qa')
  await press(s, '\r')
  assert.deepEqual(get('monitors.logs.envs'), ['local', 'qa'])
})

test('askLogins asks each listed host once, keeps the answer, and redraws as each comes', async () => {
  const asked: string[] = []
  const before = nav.effects.loggedIn
  nav.effects.loggedIn = async (forge, host) => {
    asked.push(`${forge} ${host}`)
    if (host === 'down.example') throw new Error('spawn failed')
    return host === 'github.com'
  }
  try {
    let redraws = 0
    const values = { 'monitors.githubHosts': ['github.com', 'down.example'], 'monitors.gitlabHosts': ['gitlab.example.com'] }
    nav.askLogins(values, () => redraws++)
    nav.askLogins(values, () => redraws++)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(asked, ['gh github.com', 'gh down.example', 'gl gitlab.example.com'], 'a host being asked is not asked again')
    const got = (forge: 'gh' | 'gl', host: string) => nav.logins.get(nav.loginKey(forge, host))
    assert.deepEqual([got('gh', 'github.com'), got('gh', 'down.example'), got('gl', 'gitlab.example.com')], [true, false, false])
    assert.equal(redraws, 3)
    nav.askLogins(values, () => redraws++)
    assert.equal(asked.length, 3, 'an answered host is not asked again')
  } finally {
    nav.effects.loggedIn = before
    nav.logins.clear()
  }
})
