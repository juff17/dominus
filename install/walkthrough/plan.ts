import { BWRAP, BWRAP_PROFILE, BWRAP_SETTINGS } from '../../backend/agents/sandbox-host.ts'
import { CoderId } from '../../backend/agents/coders/coder.ts'

export type Choices = {
  desktop: boolean
  sandbox: boolean
  coders?: readonly CoderId[]
}

export type AptInfo = { version: string; size: number; installedKiB: number }

export type Probe = {
  apt: boolean
  aptEmpty?: boolean
  installed: ReadonlySet<string>
  aptInfo: Readonly<Record<string, AptInfo | undefined>>
  claude: boolean
  agy?: boolean
  plugin: boolean
  repoPlugins: readonly string[]
  diagrams: boolean
  toolkits: readonly string[]
  desktop: boolean
  electron: boolean
  apparmor: boolean
  bwrapProfile: boolean
}

export const Kind = { Dev: 'dev', Release: 'release' } as const
export type Kind = (typeof Kind)[keyof typeof Kind]
export const DesktopStep = { Install: 'install', Build: 'build', Off: 'off', Keep: 'keep' } as const
export type DesktopStep = (typeof DesktopStep)[keyof typeof DesktopStep]

export type Plan = {
  apt: string[]
  byHand: string[]
  claude: boolean
  agyPlugin: boolean
  missingCoders: string[]
  plugin: boolean
  diagrams: boolean
  refresh: string[]
  toolkits: string[]
  desktop: DesktopStep
  electron: boolean
  apparmor: boolean
  bwrap: boolean
}

export const ALWAYS = ['tmux', 'jq']
export const SANDBOX = ['bubblewrap', 'socat']
export const DIAGRAMS = ['imagemagick']
export const KEYRING = ['libsecret-tools']

export const REPO_PLUGINS = ['dominus@dominus', 'diagram-pane@dominus'] as const

export const TOOLKITS = [
  { id: 'pr-review-toolkit@claude-plugins-official', name: 'pr-review-toolkit', why: 'the reviewer’s general pass' },
  { id: 'playwright@claude-plugins-official', name: 'playwright', why: 'the reviewer’s browser' },
] as const

export const packagesFor = (c: Choices): string[] => [
  ...ALWAYS,
  ...DIAGRAMS,
  ...KEYRING,
  ...(c.sandbox ? SANDBOX : []),
]

export function planOf(c: Choices, probe: Probe): Plan {
  const coders = c.coders?.length ? c.coders : [CoderId.Claude]
  const wantsClaude = coders.includes(CoderId.Claude)
  const wantsAgy = coders.includes(CoderId.Antigravity)
  const missingCoders: string[] = []
  if (wantsClaude && !probe.claude) missingCoders.push('Claude Code (claude)')
  if (wantsAgy && !probe.agy) missingCoders.push('AGY (agy)')
  const missing = packagesFor(c).filter(p => !probe.installed.has(p))
  const fromApt = probe.apt ? missing.filter(p => probe.aptInfo[p]) : []
  return {
    apt: fromApt,
    byHand: missing.filter(p => !fromApt.includes(p)),
    claude: false,
    agyPlugin: wantsAgy && Boolean(probe.agy),
    missingCoders,
    plugin: wantsClaude && probe.claude && !probe.plugin,
    diagrams: wantsClaude && probe.claude && !probe.diagrams,
    refresh: wantsClaude && probe.claude ? REPO_PLUGINS.filter(id => probe.repoPlugins.includes(id)) : [],
    toolkits: wantsClaude && probe.claude ? TOOLKITS.filter(k => !probe.toolkits.includes(k.id)).map(k => k.id) : [],
    desktop: !c.desktop ? DesktopStep.Off : probe.desktop && !probe.apparmor ? DesktopStep.Build : DesktopStep.Install,
    electron: !c.desktop && (!probe.electron || probe.apparmor),
    apparmor: probe.apparmor,
    bwrap: c.sandbox && probe.bwrapProfile,
  }
}

export const nothingToInstall = (p: Plan): boolean =>
  !p.apt.length && !p.missingCoders.length && !p.plugin && !p.agyPlugin && !p.diagrams && !p.toolkits.length && p.desktop !== DesktopStep.Install && !p.electron && !p.bwrap

export function parseAptShow(text: string): AptInfo | null {
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, 'm').exec(text)?.[1]?.trim()
  const version = field('Version')
  const size = Number(field('Size'))
  const installedKiB = Number(field('Installed-Size'))
  if (!version || !Number.isFinite(size) || !Number.isFinite(installedKiB)) return null
  return { version, size, installedKiB }
}

export function bytes(n: number): string {
  if (n < 1000) return `${n} B`
  if (n < 1e6) return `${Math.round(n / 1e3)} kB`
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`
  return `${(n / 1e9).toFixed(1)} GB`
}

export const LineTone = { Head: 'head', Dim: 'dim' } as const
export type LineTone = (typeof LineTone)[keyof typeof LineTone]
export type Line = { text: string; dim?: string; size?: string; tone?: LineTone }

export function reviewLines(p: Plan, probe: Pick<Probe, 'apt' | 'aptEmpty' | 'aptInfo'>, kind: Kind = Kind.Dev): Line[] {
  const lines: Line[] = [{ text: 'The following will be installed:' }, { text: '' }]
  if (p.apt.length) {
    lines.push({ text: 'System packages', dim: 'apt, needs sudo', tone: LineTone.Head })
    const width = Math.max(...p.apt.map(n => n.length))
    const vwidth = Math.max(...p.apt.map(n => probe.aptInfo[n]?.version.length ?? 0))
    for (const name of p.apt) {
      const info = probe.aptInfo[name]
      const why = SANDBOX.includes(name) ? 'for the agent sandbox' : DIAGRAMS.includes(name) ? 'for diagrams too big to show' : KEYRING.includes(name) ? 'to keep the Jira token in your system keyring' : ''
      lines.push({
        text: `  ${name.padEnd(width)}`,
        dim: info ? info.version.padEnd(vwidth) : 'version unknown',
        size: [info ? bytes(info.size) : '', why].filter(Boolean).join('   '),
      })
    }
  }
  if (p.bwrap)
    lines.push(
      { text: 'Agent sandbox', dim: 'AppArmor stops it on Ubuntu, needs sudo', tone: LineTone.Head },
      { text: '  bwrap copy', dim: `${BWRAP}, with its own AppArmor profile ${BWRAP_PROFILE}` },
      { text: '  sandbox.bwrapPath', dim: `${BWRAP_SETTINGS}, a managed setting: every Claude Code sandbox uses the copy` },
    )
  if (p.missingCoders.length)
    lines.push({ text: 'Install these coding agents yourself first (Dominus does not install them):', dim: p.missingCoders.join(', '), tone: LineTone.Head })
  if (p.plugin || p.diagrams || p.toolkits.length) lines.push({ text: 'Claude Code plugins', dim: 'claude plugin install', tone: LineTone.Head })
  if (p.plugin) lines.push({ text: '  dominus', dim: "the hub's skills and hooks" })
  if (p.diagrams) lines.push({ text: '  diagram-pane', dim: kind === Kind.Dev ? 'for the desktop app\'s Diagrams, with mermaid from npm' : 'for the desktop app\'s Diagrams' })
  for (const k of TOOLKITS.filter(k => p.toolkits.includes(k.id))) lines.push({ text: `  ${k.name}`, dim: `from claude-plugins-official, for ${k.why}` })
  if (p.agyPlugin)
    lines.push({ text: 'AGY (Antigravity) plugin', dim: 'agy plugin install', tone: LineTone.Head }, { text: '  dominus', dim: "the hub's MCP tools and guards" })
  if (p.desktop === DesktopStep.Install) {
    if (kind === Kind.Dev) lines.push({ text: 'Desktop app', dim: 'built in desktop/, run from this checkout', tone: LineTone.Head }, { text: '  Electron and its npm packages', dim: 'npm ci' })
    else lines.push({ text: 'Desktop app', dim: 'in this release', tone: LineTone.Head })
    lines.push({ text: '  Dominus in the app menu', dim: '~/.local/share/applications, it runs ~/.local/bin/dominus' })
    if (p.apparmor) lines.push({ text: '  AppArmor profile', dim: `/etc/apparmor.d/${kind === Kind.Dev ? 'dominus-dev' : 'dominus'}, so Electron can start (sudo)` })
  }
  if (p.electron) {
    lines.push({ text: 'Electron, to draw diagrams', dim: kind === Kind.Dev ? 'desktop/\'s npm packages, without the app' : 'in this release, without the app', tone: LineTone.Head })
    if (kind === Kind.Dev) lines.push({ text: '  Electron and its npm packages', dim: 'npm ci in desktop/' })
    if (p.apparmor) lines.push({ text: '  AppArmor profile', dim: `/etc/apparmor.d/${kind === Kind.Dev ? 'dominus-dev' : 'dominus'}, so Electron can start (sudo)` })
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
    lines.push({ text: '' }, { text: `Install these yourself first (${probe.aptEmpty ? 'apt has no package lists yet: run sudo apt update, then this again' : probe.apt ? 'apt has no package for them' : "apt-get isn't here"}): ${p.byHand.join(', ')}`, tone: LineTone.Dim })
  if (!known.length && !p.byHand.length) lines.push({ text: '' })
  const where = kind === Kind.Dev ? 'Also makes this checkout ~/.local/share/dominus/versions/dev, the version in use' : 'Also makes this release the version in use (~/.local/share/dominus/current)'
  lines.push({ text: `${where}, and links ~/.local/bin/dominus. Only plugins for your chosen coding agents are added${p.bwrap ? ' (the bwrap path above is a machine-wide setting)' : ''}.`, tone: LineTone.Dim })
  return lines
}

export function planFile(p: Plan): string {
  const steps = [
    p.apt.length ? `apt ${p.apt.join(' ')}` : '',
    p.bwrap ? 'bwrap' : '',
    p.claude ? 'claude' : '',
    p.plugin ? 'plugin' : '',
    p.agyPlugin ? 'agy-plugin' : '',
    p.diagrams ? 'diagrams' : '',
    ...p.refresh.map(id => `refresh ${id}`),
    ...p.toolkits.map(id => `toolkit ${id}`),
    p.electron ? 'electron' : '',
    p.desktop === DesktopStep.Keep ? '' : `desktop ${p.desktop}`,
  ]
  return `${steps.filter(Boolean).join('\n')}\n`
}

export type JiraReview = { site: string; email: string; kind: 'scoped' | 'classic' }

export const jiraLines = (j: JiraReview, file: string): Line[] => [
  { text: 'Jira login for Tickets', dim: `saved to ${file}, kept at 0600`, tone: LineTone.Head },
  { text: '  site', dim: j.site },
  { text: '  email', dim: j.email },
  { text: '  token', dim: `set, ${j.kind} (not shown)` },
]
