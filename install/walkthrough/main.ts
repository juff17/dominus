import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { errorMessage, logger } from '../../backend/core/log.ts'
import { ACCENT, BOLD, P, fg } from '../../backend/core/palette.ts'
import { SandboxMode, anySandboxed, sandboxMode } from '../../backend/agents/sandbox-policy.ts'
import { load, set } from '../../backend/settings/settings.ts'
import { row } from '../../backend/settings/catalog.ts'
import { moveCheckoutEnv } from '../../backend/settings/checkout-env.ts'
import { envFile, jiraLogin, writeEnv } from '../../backend/settings/env.ts'
import { checkLogin } from '../../backend/services/tickets/jira.ts'
import { type Answers, loadAnswers, saveAnswers } from './answers.ts'
import { type Current, type Picked, type Prompts, forgeSwitches, forgesOf, runPages } from './pages.ts'
import { DesktopStep, type Line, LineTone, type Plan, jiraLines, nothingToInstall, packagesFor, planFile, planOf, reviewLines } from './plan.ts'
import { loggedIn, onPath, probe } from './probe.ts'
import { checkLogins, loginLines } from './logins.ts'
import { detectTerminal } from './terminal.ts'
import { EDITORS, onPath as pathOf } from '../../backend/settings/apps.ts'

const log = logger('install')
const RESET = '\x1b[0m'
const c = (hex: string, s: string): string => `${fg(hex)}${s}\x1b[39m`

const theme = {
  prefix: { idle: c(ACCENT, '?'), done: c(P.green, '✓') },
  icon: { checked: c(ACCENT, '[x]'), unchecked: c(P.overlay2, '[ ]'), cursor: c(ACCENT, '❯') },
  style: {
    highlight: (s: string) => c(ACCENT, s),
    description: (s: string) => c(P.subtext0, s),
    disabled: (s: string) => c(P.overlay2, s),
    answer: (s: string) => c(ACCENT, s),
    keysHelpTip: (keys: [string, string][]) =>
      keys.map(([key, action]) => `${BOLD}${key}${RESET} ${c(P.overlay2, action)}`).join(c(P.overlay2, ' • ')),
  },
}

async function loadPrompts(): Promise<Prompts> {
  const { checkbox, confirm, input, password, select } = await import('@inquirer/prompts')
  return {
    select: c => select({ ...c, theme }),
    checkbox: c => checkbox({ ...c, theme }),
    confirm: c => confirm({ ...c, theme }),
    input: c => input({ ...c, theme }),
    password: c => password({ ...c, mask: '*', theme }),
  }
}

const tty = process.stdin.isTTY && process.stdout.isTTY
const out = (s = '') => process.stdout.write(`${s}\n`)

const screen = {
  page(n: number, of: number, notes: string[] = []) {
    if (tty) process.stdout.write('\x1b[2J\x1b[H')
    out(c(P.overlay2, `dominus setup  ·  page ${n} of ${of}`))
    for (const note of notes) out(c(P.subtext0, note))
    out()
  },
  say: (line: string) => out(c(P.subtext0, line)),
}

const envPath = (): string => process.env.ENV_DEST || envFile()

function current(saved: Answers): Current {
  const s = load()
  return {
    coders: saved.coders.length ? saved.coders : [s['general.coder']],
    desktop: saved.desktop ?? true,
    editor: s['editor.app'],
    editorCommand: s['editor.command'],
    editors: row('editor.app').choices.map(ch => ({ value: ch.value, name: ch.label, description: ch.value === 'other' ? 'any editor, by its command' : `runs ${EDITORS[ch.value].cmds[0]}; it has to be on PATH` })),
    terminal: s['terminal.app'],
    terminalPath: s['terminal.path'],
    terminalArgs: s['terminal.args'],
    hasGhostty: pathOf('ghostty') !== '',
    found: detectTerminal(),
    restartStopped: s['hub.restartStopped'],
    folder: s['general.folder'],
    forges: forgesOf(s['monitors.github'], s['monitors.gitlab']),
    sandbox: anySandboxed(s),
    jira: jiraLogin({ file: envPath() }),
  }
}

const SANDBOXED = ['newAgent.task.sandbox', 'todo.handoff.sandbox', 'tickets.sandbox'] as const

function savePicked(now: Current, picked: Picked): void {
  const currentCoder = load()['general.coder']
  const nextCoder = picked.coders.includes(currentCoder) ? currentCoder : (picked.coders[0] ?? 'claude')
  const changes: [string, unknown, unknown][] = [
    ['general.coder', currentCoder, nextCoder],
    ['editor.command', now.editorCommand, picked.editorCommand],
    ['editor.app', now.editor, picked.editor],
    ['terminal.path', now.terminalPath, picked.terminalPath],
    ['terminal.args', now.terminalArgs, picked.terminalArgs],
    ['terminal.app', now.terminal, picked.terminal],
    ['hub.restartStopped', now.restartStopped, picked.restartStopped],
    ['general.folder', now.folder, picked.folder],
    ...SANDBOXED.map((k): [string, unknown, unknown] => [k, now.sandbox, picked.sandbox]),
  ]
  const s = load()
  const on = forgeSwitches(picked.forges)
  changes.push(['monitors.github', s['monitors.github'], on.github], ['monitors.gitlab', s['monitors.gitlab'], on.gitlab])
  const installer = s['terminal.installer']
  if (now.found && picked.desktop && installer !== now.found.path) changes.push(['terminal.installer', installer, now.found.path])
  const mode = sandboxMode(s)
  if (picked.sandbox ? mode === SandboxMode.None : mode === SandboxMode.All) changes.push(['sandbox.agents', mode, 'each'])
  for (const [key, before, after] of changes) if (before !== after) set(key as never, after as never)
}

function draw(line: Line): string {
  const parts = [line.tone === LineTone.Head ? `${BOLD}${line.text}${RESET}` : line.tone === LineTone.Dim ? c(P.overlay2, line.text) : line.text]
  if (line.dim) parts.push(c(P.overlay2, line.dim))
  if (line.size) parts.push(c(P.subtext0, line.size))
  return parts.join('  ')
}

let answered = false

async function main(argv: string[]): Promise<number> {
  const flag = (name: string) => argv.includes(name)
  const at = argv.indexOf('--plan')
  const planPath = at >= 0 ? argv[at + 1] : undefined
  if (!planPath) {
    process.stderr.write('usage: main.ts --plan <file> [--kind dev|release] [--reconfigure] [--yes] [--links]\n')
    return 1
  }
  const kindAt = argv.indexOf('--kind')
  const kind = kindAt >= 0 && argv[kindAt + 1] === 'release' ? 'release' : 'dev'
  if (!process.env.DOMINUS_TARGET) moveCheckoutEnv(join(import.meta.dirname, '..', '..'))
  const saved = loadAnswers()
  const now = current(saved)
  const { editors: _, jira: __, hasGhostty: ___, found: ____, ...kept } = now
  let picked: Picked = { ...kept, jira: null }
  const unanswered = !saved.asked || saved.desktop === null
  if (!flag('--links') && tty && (flag('--reconfigure') || unanswered)) {
    picked = await runPages(await loadPrompts(), screen, now, login => checkLogin(fetch, login))
    savePicked(now, picked)
    saveAnswers({ asked: true, desktop: picked.desktop, coders: picked.coders })
    answered = true
    log.info('answers saved', { coders: picked.coders, desktop: picked.desktop, editor: picked.editor, terminal: picked.terminal, forges: picked.forges, sandbox: picked.sandbox, jira: !!picked.jira })
  }

  const choices = { desktop: picked.desktop, sandbox: picked.sandbox, coders: picked.coders }
  if (flag('--links')) {
    const links: Plan = { apt: [], byHand: [], claude: false, agyPlugin: false, missingCoders: [], plugin: false, diagrams: false, refresh: [], toolkits: [], desktop: DesktopStep.Keep, electron: false, apparmor: false, bwrap: false }
    writeFileSync(planPath, planFile(links))
    return 0
  }
  const found = probe(packagesFor(choices), kind)
  const plan = planOf(choices, found)
  if (tty) process.stdout.write('\x1b[2J\x1b[H')
  out(c(P.overlay2, 'dominus setup  ·  review'))
  out()
  const nothing = nothingToInstall(plan)
  if (nothing) out('Nothing to install: everything is already here. Linking only.')
  else for (const line of reviewLines(plan, found, kind)) out(draw(line))
  if (picked.jira) {
    out()
    for (const line of jiraLines(picked.jira, envPath())) out(draw(line))
  }
  out()
  const s = load()
  const listed = { ...(s['monitors.github'] ? { gh: s['monitors.githubHosts'] } : {}), ...(s['monitors.gitlab'] ? { glab: s['monitors.gitlabHosts'] } : {}) }
  const logins = checkLogins(listed, { onPath, loggedIn })
  for (const line of loginLines(logins, process.env)) out(draw(line))
  out()
  if (!nothing || picked.jira) {
    const message = nothing ? 'Save the Jira login?' : 'Install these?'
    const yes = flag('--yes') || (tty && (await (await loadPrompts()).confirm({ message, default: true })))
    if (!yes) {
      out(tty ? 'Nothing installed or saved. Your answers are saved, but not the Jira login; ./install.sh comes back to this review.' : 'Run ./install.sh in a terminal to approve this, or pass --yes.')
      log.info('install declined', { apt: plan.apt, claude: plan.claude, plugin: plan.plugin, diagrams: plan.diagrams, desktop: plan.desktop, bwrap: plan.bwrap, jira: !!picked.jira })
      return 10
    }
  }
  if (picked.jira) {
    const j = picked.jira
    try {
      writeEnv({ JIRA_SITE: j.site, JIRA_EMAIL: j.email, JIRA_API_TOKEN: j.token, JIRA_TOKEN_KIND: j.kind }, envPath())
      out(c(P.green, `Jira login saved to ${envPath()}.`))
    } catch (err) {
      log.error('jira login not saved', { path: envPath(), err: errorMessage(err) })
      out(c(P.red, `Jira login not saved (${errorMessage(err)}): set it in Settings › Jira.`))
    }
  }
  writeFileSync(planPath, planFile(plan))
  log.info('install approved', { apt: plan.apt, claude: plan.claude, plugin: plan.plugin, diagrams: plan.diagrams, desktop: plan.desktop, bwrap: plan.bwrap })
  return 0
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (err) {
  if (err instanceof Error && err.name === 'ExitPromptError') {
    out(answered ? '\nStopped; nothing installed. Your answers are saved; ./install.sh comes back to the review.' : '\nStopped; nothing saved.')
    process.exitCode = 130
  } else {
    log.error('walkthrough failed', { err: errorMessage(err), stack: err instanceof Error ? err.stack : undefined })
    process.stderr.write(`install walkthrough failed: ${errorMessage(err)}\n`)
    process.exitCode = 1
  }
}
