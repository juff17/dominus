import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Probe, REPO_PLUGINS, bytes, nothingToInstall, parseAptShow, planFile, planOf, reviewLines } from './plan.ts'

const all = { desktop: true }
const fresh: Probe = {
  apt: true,
  installed: new Set(),
  aptInfo: {
    tmux: { version: '3.6a-2ubuntu0.2', size: 517156, installedKiB: 1273 },
    jq: { version: '1.8.1-4ubuntu2', size: 72432, installedKiB: 122 },
    imagemagick: { version: '8:6.9.12.98+dfsg1-5.2build2', size: 15000, installedKiB: 200 },
    'libsecret-tools': { version: '0.21.4-1build3', size: 14000, installedKiB: 60 },
  },
  claude: false,
  plugin: false,
  repoPlugins: [],
  diagrams: false,
  toolkits: [],
  desktop: false,
  electron: false,
  apparmor: false,
  oldSandbox: false,
}
const TOOLKIT_IDS = ['pr-review-toolkit@claude-plugins-official', 'playwright@claude-plugins-official']
const done: Probe = { ...fresh, installed: new Set(['tmux', 'jq', 'imagemagick', 'libsecret-tools']), aptInfo: {}, claude: true, plugin: true, repoPlugins: [...REPO_PLUGINS], diagrams: true, toolkits: TOOLKIT_IDS, desktop: true, electron: true }

test('a fresh machine needs everything', () => {
  const p = planOf(all, fresh)
  assert.deepEqual(p, {
    apt: ['tmux', 'jq', 'imagemagick', 'libsecret-tools'],
    byHand: [],
    claude: false,
    agyPlugin: false,
    missingCoders: ['Claude Code (claude)'],
    plugin: false,
    diagrams: false,
    refresh: [],
    toolkits: [],
    desktop: 'install',
    electron: false,
    apparmor: false,
    oldSandbox: false,
  })
})

test('diagram-pane alone still needs approval', () => {
  const p = planOf(all, { ...done, diagrams: false })
  assert.ok(!nothingToInstall(p))
  assert.equal(planFile(p), 'diagrams\nrefresh dominus@dominus\nrefresh diagram-pane@dominus\ndesktop build\n')
})

test('every repo plugin installed already is refreshed, with nothing to approve', () => {
  const p = planOf(all, done)
  assert.deepEqual(p.refresh, ['dominus@dominus', 'diagram-pane@dominus'])
  assert.ok(nothingToInstall(p))
  assert.deepEqual(planOf(all, { ...done, plugin: false, repoPlugins: ['diagram-pane@dominus'] }).refresh, ['diagram-pane@dominus'])
})

test('only what is missing is listed, and a machine with everything needs no approval', () => {
  const some = planOf(all, { ...fresh, installed: new Set(['jq']), claude: true })
  assert.deepEqual(some.apt, ['tmux', 'imagemagick', 'libsecret-tools'])
  assert.equal(some.claude, false)
  assert.ok(nothingToInstall(planOf(all, done)))
  assert.ok(!nothingToInstall(some))
})

test('a package apt has none of is left to you, not put in apt-get’s list to fail the install', () => {
  const { tmux: _, ...rest } = fresh.aptInfo
  const p = planOf(all, { ...fresh, aptInfo: rest })
  assert.deepEqual(p.apt, ['jq', 'imagemagick', 'libsecret-tools'])
  assert.deepEqual(p.byHand, ['tmux'])
  const text = reviewLines(p, { ...fresh, aptInfo: rest }).map(l => l.text)
  assert.ok(text.includes('Install these yourself first (apt has no package for them): tmux'))
})

test('apt with no package lists yet says to run apt update, not that it has no package', () => {
  const empty: Probe = { ...fresh, aptEmpty: true, aptInfo: {} }
  const text = reviewLines(planOf(all, empty), empty).map(l => l.text).join('\n')
  assert.ok(text.includes('Install these yourself first (apt has no package lists yet: run sudo apt update, then this again): tmux'), text)
})

test('without apt-get, missing packages are left to you', () => {
  const p = planOf(all, { ...fresh, apt: false })
  assert.deepEqual(p.apt, [])
  assert.deepEqual(p.byHand, ['tmux', 'jq', 'imagemagick', 'libsecret-tools'])
})

test('apt-cache show is read for version and sizes', () => {
  const text = 'Package: jq\nVersion: 1.8.1-4ubuntu2\nInstalled-Size: 122\nSize: 72432\nDescription: x\n'
  assert.deepEqual(parseAptShow(text), { version: '1.8.1-4ubuntu2', size: 72432, installedKiB: 122 })
  assert.equal(parseAptShow('Package: jq\n'), null)
})

test('sizes read as apt writes them', () => {
  assert.equal(bytes(512), '512 B')
  assert.equal(bytes(72432), '72 kB')
  assert.equal(bytes(17039192), '17.0 MB')
})

test('the review lists each step and totals what apt fetches', () => {
  const text = reviewLines(planOf(all, fresh), fresh).map(l => [l.text, l.dim, l.size].filter(Boolean).join(' '))
  assert.deepEqual(text, [
    'The following will be installed:',
    '',
    'System packages apt, needs sudo',
    '  tmux            3.6a-2ubuntu0.2             517 kB',
    '  jq              1.8.1-4ubuntu2              72 kB',
    '  imagemagick     8:6.9.12.98+dfsg1-5.2build2 15 kB   for diagrams too big to show',
    '  libsecret-tools 0.21.4-1build3              14 kB   to keep the Jira token in your system keyring',
    'Install these coding agents yourself first (Dominus does not install them): Claude Code (claude)',
    'Desktop app built in desktop/, run from this checkout',
    '  Electron and its npm packages npm ci',
    '  Dominus in the app menu ~/.local/share/applications, it runs ~/.local/bin/dominus',
    '',
    'Need to get 619 kB of archives. After this operation, 1.7 MB of additional disk space will be used.',
    'Also makes this checkout ~/.local/share/dominus/versions/dev, the version in use, and links ~/.local/bin/dominus. Only plugins for your chosen coding agents are added.',
  ])
})

test('the desktop app built already is built again with nothing to approve; not picked, it is turned off', () => {
  const p = planOf(all, done)
  assert.equal(p.desktop, 'build')
  assert.ok(nothingToInstall(p))
  assert.ok(!reviewLines(p, done).some(l => l.text === 'Desktop app'))
  const off = planOf({ ...all, desktop: false }, { ...fresh, apparmor: true })
  assert.deepEqual([off.desktop, off.electron, off.apparmor], ['off', true, true], 'diagrams still need Electron and its profile')
  assert.match(planFile(off), /\nelectron\ndesktop off\n$/)
})

test('with the desktop app unticked, diagrams still get Electron and its AppArmor profile, said once', () => {
  const p = planOf({ ...all, desktop: false }, { ...done, electron: false, apparmor: true })
  assert.deepEqual([p.desktop, p.electron, p.apparmor], ['off', true, true])
  assert.ok(!nothingToInstall(p))
  const dev = reviewLines(p, done).map(l => [l.text, l.dim].filter(Boolean).join(' '))
  assert.ok(dev.includes("Electron, to draw diagrams desktop/'s npm packages, without the app"), dev.join('\n'))
  assert.ok(dev.includes('  Electron and its npm packages npm ci in desktop/'), dev.join('\n'))
  assert.equal(dev.filter(l => l.startsWith('  AppArmor profile')).length, 1)
  assert.ok(!dev.some(l => l.startsWith('Desktop app')))
  const release = reviewLines(p, done, 'release').map(l => [l.text, l.dim].filter(Boolean).join(' '))
  assert.ok(release.includes('  AppArmor profile /etc/apparmor.d/dominus, so Electron can start (sudo)'), release.join('\n'))
  assert.ok(!release.some(l => l.includes('npm ci')))
})

test('Electron ready and allowed, with the app unticked, needs nothing', () => {
  const p = planOf({ ...all, desktop: false }, done)
  assert.equal(p.electron, false)
  assert.ok(nothingToInstall({ ...p, desktop: 'keep' }))
})

test('the desktop app ticked sets Electron up itself, so there is no separate step', () => {
  const p = planOf(all, { ...done, electron: false, desktop: false, apparmor: true })
  assert.deepEqual([p.desktop, p.electron], ['install', false])
  const lines = reviewLines(p, done).map(l => l.text)
  assert.equal(lines.filter(l => l === '  AppArmor profile').length, 1)
})

test('the review never mentions Chrome', () => {
  const lines = reviewLines(planOf({ ...all, desktop: false }, fresh), fresh).map(l => `${l.text} ${l.dim ?? ''}`)
  assert.ok(!lines.some(l => /chrome/i.test(l)), lines.join('\n'))
})

test('Electron with no AppArmor profile yet is an install to approve, with the sudo said', () => {
  const p = planOf(all, { ...done, apparmor: true })
  assert.deepEqual([p.desktop, p.apparmor], ['install', true])
  assert.ok(!nothingToInstall(p))
  const lines = reviewLines(p, done).map(l => [l.text, l.dim].filter(Boolean).join(' '))
  assert.ok(lines.includes('  AppArmor profile /etc/apparmor.d/dominus-dev, so Electron can start (sudo)'), lines.join('\n'))
})

test('install.sh reads one step a line', () => {
  assert.equal(
    planFile(planOf(all, fresh)),
    'apt tmux jq imagemagick libsecret-tools\ndesktop install\n',
  )
  const refreshed = 'refresh dominus@dominus\nrefresh diagram-pane@dominus\n'
  assert.equal(planFile(planOf(all, { ...done, toolkits: [TOOLKIT_IDS[0]] })), `${refreshed}toolkit playwright@claude-plugins-official\ndesktop build\n`, 'only the toolkit that is missing')
  assert.equal(planFile({ ...planOf(all, done), desktop: 'keep' }), refreshed, '--links leaves the desktop app alone')
})

test('the old sandbox’s files are removed only after the review says so, since that needs sudo', () => {
  const p = planOf(all, { ...done, oldSandbox: true })
  assert.ok(!nothingToInstall(p))
  assert.match(planFile(p), /^old-sandbox\n/)
  const lines = reviewLines(p, done).map(l => [l.text, l.dim].filter(Boolean).join(' '))
  assert.ok(lines.includes('To remove: the old agent sandbox Dominus no longer uses it, needs sudo'), lines.join('\n'))
  assert.ok(lines.some(l => l.includes('Claude Code’s own sandbox') && l.includes('AppArmor may stop')), 'the review says what removing it can break')
  assert.doesNotMatch(planFile(planOf(all, done)), /sandbox/)
})
