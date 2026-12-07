import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Probe, REPO_PLUGINS, bytes, nothingToInstall, packagesFor, parseAptShow, planFile, planOf, reviewLines } from './plan.ts'

const all = { header: true, widget: true, sandbox: true }
const fresh: Probe = {
  apt: true,
  installed: new Set(),
  aptInfo: {
    ghostty: { version: '1.3.0~us1-0ubuntu1.1', size: 17039192, installedKiB: 30886 },
    tmux: { version: '3.6a-2ubuntu0.2', size: 517156, installedKiB: 1273 },
    jq: { version: '1.8.1-4ubuntu2', size: 72432, installedKiB: 122 },
    bubblewrap: { version: '0.11.0-2', size: 46000, installedKiB: 140 },
    socat: { version: '1.8.0.3-1', size: 400000, installedKiB: 1600 },
    btop: { version: '1.4.6-2', size: 603870, installedKiB: 1762 },
    imagemagick: { version: '8:6.9.12.98+dfsg1-5.2build2', size: 15000, installedKiB: 200 },
  },
  claude: false,
  plugin: false,
  repoPlugins: [],
  diagrams: false,
  chrome: false,
  toolkits: [],
}
const TOOLKIT_IDS = ['pr-review-toolkit@claude-plugins-official', 'playwright@claude-plugins-official']
const done: Probe = { ...fresh, installed: new Set(['ghostty', 'tmux', 'jq', 'bubblewrap', 'socat', 'btop', 'imagemagick']), aptInfo: {}, claude: true, plugin: true, repoPlugins: [...REPO_PLUGINS], diagrams: true, chrome: true, toolkits: TOOLKIT_IDS }

test('the hub always needs ghostty, tmux, jq and imagemagick; the sandbox adds bubblewrap and socat, the Header btop', () => {
  assert.deepEqual(packagesFor(all), ['ghostty', 'tmux', 'jq', 'imagemagick', 'bubblewrap', 'socat', 'btop'])
  assert.deepEqual(packagesFor({ ...all, header: false }), ['ghostty', 'tmux', 'jq', 'imagemagick', 'bubblewrap', 'socat'])
  assert.deepEqual(packagesFor({ ...all, sandbox: false }), ['ghostty', 'tmux', 'jq', 'imagemagick', 'btop'], 'no sandbox, no bubblewrap or socat')
})

test('a fresh machine needs everything', () => {
  const p = planOf(all, fresh)
  assert.deepEqual(p, {
    apt: ['ghostty', 'tmux', 'jq', 'imagemagick', 'bubblewrap', 'socat', 'btop'],
    byHand: [],
    claude: true,
    plugin: true,
    diagrams: true,
    refresh: [],
    chromeByHand: true,
    widget: true,
    toolkits: TOOLKIT_IDS,
  })
})

test('Chrome already there needs no note; diagram-pane alone still needs approval', () => {
  const p = planOf(all, { ...done, diagrams: false })
  assert.equal(p.chromeByHand, false)
  assert.ok(!nothingToInstall(p))
  assert.equal(planFile(p), 'diagrams\nrefresh dominus@dominus\nrefresh diagram-pane@dominus\nwidget on\n')
})

test('every repo plugin installed already is refreshed, with nothing to approve', () => {
  const p = planOf(all, done)
  assert.deepEqual(p.refresh, ['dominus@dominus', 'diagram-pane@dominus'])
  assert.ok(nothingToInstall(p))
  assert.deepEqual(planOf(all, { ...done, plugin: false, repoPlugins: ['diagram-pane@dominus'] }).refresh, ['diagram-pane@dominus'])
})

test('only what is missing is listed, and a machine with everything needs no approval', () => {
  const some = planOf(all, { ...fresh, installed: new Set(['ghostty', 'jq']), claude: true })
  assert.deepEqual(some.apt, ['tmux', 'imagemagick', 'bubblewrap', 'socat', 'btop'])
  assert.equal(some.claude, false)
  assert.ok(nothingToInstall(planOf(all, done)))
  assert.ok(!nothingToInstall(some))
})

test('a package apt has none of is left to you, not put in apt-get’s list to fail the install', () => {
  const { ghostty: _, ...rest } = fresh.aptInfo
  const p = planOf(all, { ...fresh, aptInfo: rest })
  assert.deepEqual(p.apt, ['tmux', 'jq', 'imagemagick', 'bubblewrap', 'socat', 'btop'])
  assert.deepEqual(p.byHand, ['ghostty'])
  const text = reviewLines(p, { ...fresh, aptInfo: rest }).map(l => l.text)
  assert.ok(text.includes('Install these yourself first (apt has no package for them): ghostty'))
})

test('apt with no package lists yet says to run apt update, not that it has no package', () => {
  const empty: Probe = { ...fresh, aptEmpty: true, aptInfo: {} }
  const text = reviewLines(planOf(all, empty), empty).map(l => l.text).join('\n')
  assert.ok(text.includes('Install these yourself first (apt has no package lists yet: run sudo apt update, then this again): ghostty'), text)
})

test('without apt-get, missing packages are left to you', () => {
  const p = planOf(all, { ...fresh, apt: false })
  assert.deepEqual(p.apt, [])
  assert.deepEqual(p.byHand, ['ghostty', 'tmux', 'jq', 'imagemagick', 'bubblewrap', 'socat', 'btop'])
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
    '  ghostty     1.3.0~us1-0ubuntu1.1        17.0 MB',
    '  tmux        3.6a-2ubuntu0.2             517 kB',
    '  jq          1.8.1-4ubuntu2              72 kB',
    '  imagemagick 8:6.9.12.98+dfsg1-5.2build2 15 kB   for diagrams too big to show',
    '  bubblewrap  0.11.0-2                    46 kB   for the agent sandbox',
    '  socat       1.8.0.3-1                   400 kB   for the agent sandbox',
    '  btop        1.4.6-2                     604 kB   for the Header',
    'Claude Code its own installer, from claude.ai/install.sh',
    '  claude',
    'Claude Code plugins claude plugin install',
    "  dominus the hub's skills and hooks",
    "  diagram-pane for the desktop app's Diagrams, with mermaid-cli from npm",
    '  pr-review-toolkit from claude-plugins-official, for the reviewer’s general pass',
    '  playwright from claude-plugins-official, for the tester’s browser',
    '',
    'Need to get 18.7 MB of archives. After this operation, 36.8 MB of additional disk space will be used.',
    '',
    'Diagrams render with Google Chrome: install it yourself (/usr/bin/google-chrome).',
    'Also links dominus into ~/.config/ghostty. Your own Claude settings aren’t touched.',
  ])
})

test('install.sh reads one step a line', () => {
  assert.equal(
    planFile(planOf(all, fresh)),
    'apt ghostty tmux jq imagemagick bubblewrap socat btop\nclaude\nplugin\ndiagrams\ntoolkit pr-review-toolkit@claude-plugins-official\ntoolkit playwright@claude-plugins-official\nwidget on\n',
  )
  const refreshed = 'refresh dominus@dominus\nrefresh diagram-pane@dominus\n'
  assert.equal(planFile(planOf(all, { ...done, toolkits: [TOOLKIT_IDS[0]] })), `${refreshed}toolkit playwright@claude-plugins-official\nwidget on\n`, 'only the toolkit that is missing')
  assert.equal(planFile(planOf({ ...all, widget: false }, done)), `${refreshed}widget off\n`)
})
