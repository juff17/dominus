import { CHROME } from '../../plugins/diagram-pane/hooks/chrome.ts'

// What install.sh has to install for the parts you chose, worked out from
// what the machine already has (probe.ts), and the review that lists it the
// way apt does before anything runs. No side effects: probe.ts looks, and
// install.sh does.

export type Choices = {
  // The desktop app, built from desktop/, installed, and added to the app menu.
  desktop: boolean
  // The KDE tray widget; it can only be on under Plasma 6.
  widget: boolean
  // Agents the hub starts run in Claude Code's sandbox, which needs SANDBOX.
  sandbox: boolean
}

// apt-cache show's fields for a package's candidate version.
export type AptInfo = { version: string; size: number; installedKiB: number }

export type Probe = {
  // apt-get is on this machine (Debian, Ubuntu).
  apt: boolean
  // It has no package lists yet, so it knows no package until apt update.
  aptEmpty?: boolean
  // Debian packages already installed.
  installed: ReadonlySet<string>
  // apt-cache show for each package that isn't; missing when apt doesn't know it.
  aptInfo: Readonly<Record<string, AptInfo | undefined>>
  claude: boolean
  // The dominus plugin is installed, at user scope.
  plugin: boolean
  // Which of REPO_PLUGINS are installed, at user scope.
  repoPlugins: readonly string[]
  // The diagram-pane plugin is installed, at user scope, with its npm packages.
  diagrams: boolean
  // Google Chrome, which diagram-pane renders with, is at CHROME.
  chrome: boolean
  // Which of TOOLKITS are installed, at user scope.
  toolkits: readonly string[]
  // The desktop app is installed and in the app menu: its npm packages are
  // current here, Electron's binary is there, a version is installed, and
  // the launcher runs it.
  desktop: boolean
  // Ubuntu lets Electron sandbox itself only under an AppArmor profile, and
  // there's none for the installed versions' Electron yet.
  apparmor: boolean
}

// What install.sh does with the desktop app: install (npm ci, then build and
// install that build as a new version), build only (the same without npm ci:
// its packages are current, so nothing to approve), take its launcher and
// installed copy away (not picked), or leave it as it is (--links).
export type DesktopStep = 'install' | 'build' | 'off' | 'keep'

export type Plan = {
  // Debian packages to install, in the order the review lists them.
  apt: string[]
  // Ones apt-get isn't here to install: shown, but left to you.
  byHand: string[]
  claude: boolean
  plugin: boolean
  // Diagrams: diagram-pane's npm packages, then the plugin
  // unless it's installed already (then it's in refresh).
  diagrams: boolean
  // This repo's plugins installed already, updated on every run: Claude Code
  // runs a copy made when each was installed, so an edit here reaches it only
  // through an update. Nothing to approve, so not in the review.
  refresh: string[]
  // Diagrams need Chrome, which apt can't install: shown, but left to you.
  chromeByHand: boolean
  widget: boolean
  // TOOLKITS ids to install.
  toolkits: string[]
  desktop: DesktopStep
  // install.sh writes the AppArmor profile Electron needs, with sudo.
  apparmor: boolean
}

// dominusd's own: tmux for the tabs agents run in, jq for its hooks.
export const ALWAYS = ['tmux', 'jq']
// Claude Code's sandbox, which the agents the hub starts to write code run in.
export const SANDBOX = ['bubblewrap', 'socat']
// The diagram pane shrinks a PNG too big to show with ImageMagick (magick,
// or convert from 6).
export const DIAGRAMS = ['imagemagick']

// This repo's plugins, from its marketplace (.claude-plugin/marketplace.json).
export const REPO_PLUGINS = ['dominus@dominus', 'diagram-pane@dominus'] as const

// Anthropic's own plugins the hub's skills call rather than copy: the
// reviewer's general pass and the tester's browser.
export const TOOLKITS = [
  { id: 'pr-review-toolkit@claude-plugins-official', name: 'pr-review-toolkit', why: 'the reviewer’s general pass' },
  { id: 'playwright@claude-plugins-official', name: 'playwright', why: 'the tester’s browser' },
] as const

export const packagesFor = (c: Choices): string[] => [
  ...ALWAYS,
  ...DIAGRAMS,
  ...(c.sandbox ? SANDBOX : []),
]

export function planOf(c: Choices, probe: Probe): Plan {
  const missing = packagesFor(c).filter(p => !probe.installed.has(p))
  // One apt has no package for (ghostty on an Ubuntu LTS) is left to you:
  // in apt-get's list it would fail the whole install before anything links.
  const fromApt = probe.apt ? missing.filter(p => probe.aptInfo[p]) : []
  return {
    apt: fromApt,
    byHand: missing.filter(p => !fromApt.includes(p)),
    claude: !probe.claude,
    plugin: !probe.plugin,
    diagrams: !probe.diagrams,
    refresh: REPO_PLUGINS.filter(id => probe.repoPlugins.includes(id)),
    chromeByHand: !probe.chrome,
    widget: c.widget,
    toolkits: TOOLKITS.filter(k => !probe.toolkits.includes(k.id)).map(k => k.id),
    desktop: !c.desktop ? 'off' : probe.desktop && !probe.apparmor ? 'build' : 'install',
    apparmor: c.desktop && probe.apparmor,
  }
}

// Nothing to install, so there's nothing to approve: install.sh only links,
// updates and builds.
export const nothingToInstall = (p: Plan): boolean =>
  !p.apt.length && !p.claude && !p.plugin && !p.diagrams && !p.toolkits.length && p.desktop !== 'install'

// One package's paragraph of `apt-cache show --no-all-versions`.
export function parseAptShow(text: string): AptInfo | null {
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, 'm').exec(text)?.[1]?.trim()
  const version = field('Version')
  const size = Number(field('Size'))
  const installedKiB = Number(field('Installed-Size'))
  if (!version || !Number.isFinite(size) || !Number.isFinite(installedKiB)) return null
  return { version, size, installedKiB }
}

// apt's way: powers of 1000, one decimal from MB up.
export function bytes(n: number): string {
  if (n < 1000) return `${n} B`
  if (n < 1e6) return `${Math.round(n / 1e3)} kB`
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`
  return `${(n / 1e9).toFixed(1)} GB`
}

// The review's lines, each with how it's drawn; walkthrough.ts colours them.
export type Line = { text: string; dim?: string; size?: string; tone?: 'head' | 'dim' }

export function reviewLines(p: Plan, probe: Pick<Probe, 'apt' | 'aptEmpty' | 'aptInfo'>): Line[] {
  const lines: Line[] = [{ text: 'The following will be installed:' }, { text: '' }]
  if (p.apt.length) {
    lines.push({ text: 'System packages', dim: 'apt, needs sudo', tone: 'head' })
    const width = Math.max(...p.apt.map(n => n.length))
    const vwidth = Math.max(...p.apt.map(n => probe.aptInfo[n]?.version.length ?? 0))
    for (const name of p.apt) {
      const info = probe.aptInfo[name]
      const why = SANDBOX.includes(name) ? 'for the agent sandbox' : DIAGRAMS.includes(name) ? 'for diagrams too big to show' : ''
      lines.push({
        text: `  ${name.padEnd(width)}`,
        dim: info ? info.version.padEnd(vwidth) : 'version unknown',
        size: [info ? bytes(info.size) : '', why].filter(Boolean).join('   '),
      })
    }
  }
  if (p.claude)
    lines.push({ text: 'Claude Code', dim: 'its own installer, from claude.ai/install.sh', tone: 'head' }, { text: '  claude' })
  if (p.plugin || p.diagrams || p.toolkits.length) lines.push({ text: 'Claude Code plugins', dim: 'claude plugin install', tone: 'head' })
  if (p.plugin) lines.push({ text: '  dominus', dim: "the hub's skills and hooks" })
  if (p.diagrams) lines.push({ text: '  diagram-pane', dim: 'for the desktop app\'s Diagrams, with mermaid-cli from npm' })
  for (const k of TOOLKITS.filter(k => p.toolkits.includes(k.id))) lines.push({ text: `  ${k.name}`, dim: `from claude-plugins-official, for ${k.why}` })
  if (p.desktop === 'install') {
    lines.push({ text: 'Desktop app', dim: 'built from desktop/, installed in ~/.local/share/dominus-desktop', tone: 'head' }, { text: '  Electron and its npm packages', dim: 'npm ci' }, { text: '  Dominus in the app menu', dim: '~/.local/share/applications' })
    if (p.apparmor) lines.push({ text: '  AppArmor profile', dim: '/etc/apparmor.d/dominus, so Electron can start (sudo)' })
  }
  const known = p.apt.map(n => probe.aptInfo[n]).filter(i => i !== undefined)
  if (known.length) {
    const get = known.reduce((n, i) => n + i.size, 0)
    const disk = known.reduce((n, i) => n + i.installedKiB * 1024, 0)
    lines.push(
      { text: '' },
      { text: `Need to get ${bytes(get)} of archives. After this operation, ${bytes(disk)} of additional disk space will be used.` },
    )
  }
  if (p.byHand.length)
    lines.push({ text: '' }, { text: `Install these yourself first (${probe.aptEmpty ? 'apt has no package lists yet: run sudo apt update, then this again' : probe.apt ? 'apt has no package for them' : "apt-get isn't here"}): ${p.byHand.join(', ')}`, tone: 'dim' })
  if (p.chromeByHand) lines.push({ text: '' }, { text: `Diagrams render with Google Chrome: install it yourself (${CHROME}).`, tone: 'dim' })
  if (!known.length && !p.byHand.length && !p.chromeByHand) lines.push({ text: '' })
  lines.push({ text: 'Also links ~/.local/share/dominus to this checkout. Your own Claude settings aren’t touched.', tone: 'dim' })
  return lines
}

// What install.sh reads: one step a line, `apt` with its packages.
export function planFile(p: Plan): string {
  const steps = [
    p.apt.length ? `apt ${p.apt.join(' ')}` : '',
    p.claude ? 'claude' : '',
    p.plugin ? 'plugin' : '',
    p.diagrams ? 'diagrams' : '',
    ...p.refresh.map(id => `refresh ${id}`),
    ...p.toolkits.map(id => `toolkit ${id}`),
    `widget ${p.widget ? 'on' : 'off'}`,
    p.desktop === 'keep' ? '' : `desktop ${p.desktop}`,
  ]
  return `${steps.filter(Boolean).join('\n')}\n`
}
