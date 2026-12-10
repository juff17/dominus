import { writeFileSync } from 'node:fs'

import { errorMessage, logger } from '../../backend/core/log.ts'
import { ACCENT, BOLD, P, fg } from '../../backend/core/palette.ts'
import { anySandboxed, sandboxMode } from '../../backend/agents/sandbox-policy.ts'
import { load, set } from '../../backend/settings/settings.ts'
import { row } from '../../backend/settings/catalog.ts'
import { type Answers, loadAnswers, saveAnswers } from './answers.ts'
import { type Current, type Picked, type Prompts, runPages } from './pages.ts'
import { type Line, type Plan, nothingToInstall, packagesFor, planFile, planOf, reviewLines } from './plan.ts'
import { plasma6, probe } from './probe.ts'

const log = logger('install')
const RESET = '\x1b[0m'
const c = (hex: string, s: string): string => `${fg(hex)}${s}\x1b[39m`

const theme = {
  prefix: { idle: c(ACCENT, '?'), done: c(P.green, '✔') },
  icon: { checked: c(ACCENT, '◉'), unchecked: c(P.overlay2, '◯'), cursor: c(ACCENT, '❯') },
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
  const { checkbox, confirm, input, select } = await import('@inquirer/prompts')
  return {
    checkbox: c => checkbox({ ...c, theme }),
    select: c => select({ ...c, theme }),
    confirm: c => confirm({ ...c, theme }),
    input: c => input({ ...c, theme }),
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
}

function current(saved: Answers, plasma: boolean): Current {
  const s = load()
  return {
    desktop: saved.desktop ?? true,
    widget: saved.widget ?? plasma,
    editor: s['editor.app'],
    editors: row('editor.app').choices.map(ch => ({ value: ch.value, name: ch.label, description: `runs ${ch.value}; it has to be on PATH` })),
    restartStopped: s['hub.restartStopped'],
    folder: s['general.folder'],
    sandbox: anySandboxed(s),
  }
}

const SANDBOXED = ['newAgent.task.sandbox', 'todo.handoff.sandbox', 'tickets.handoff.sandbox'] as const

function savePicked(now: Current, picked: Picked): void {
  const changes: [string, unknown, unknown][] = [
    ['editor.app', now.editor, picked.editor],
    ['hub.restartStopped', now.restartStopped, picked.restartStopped],
    ['general.folder', now.folder, picked.folder],
    ...SANDBOXED.map((k): [string, unknown, unknown] => [k, now.sandbox, picked.sandbox]),
  ]
  const mode = sandboxMode(load())
  if (picked.sandbox ? mode === 'none' : mode === 'all') changes.push(['sandbox.agents', mode, 'each'])
  for (const [key, before, after] of changes) if (before !== after) set(key as never, after as never)
}

function draw(line: Line): string {
  const parts = [line.tone === 'head' ? `${BOLD}${line.text}${RESET}` : line.tone === 'dim' ? c(P.overlay2, line.text) : line.text]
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
    process.stderr.write('usage: main.ts --plan <file> [--reconfigure] [--yes] [--links]\n')
    return 1
  }
  const saved = loadAnswers()
  const plasma = plasma6()
  const now = current(saved, plasma)
  let picked: Picked = { ...now }
  const unanswered = !saved.asked || saved.desktop === null
  if (!flag('--links') && tty && (flag('--reconfigure') || unanswered)) {
    picked = await runPages(await loadPrompts(), screen, now, plasma)
    savePicked(now, picked)
    saveAnswers({ asked: true, desktop: picked.desktop, widget: plasma ? picked.widget : saved.widget })
    answered = true
    log.info('answers saved', { desktop: picked.desktop, widget: picked.widget, editor: picked.editor, sandbox: picked.sandbox })
  }

  const choices = { desktop: picked.desktop, widget: picked.widget, sandbox: picked.sandbox }
  if (flag('--links')) {
    const links: Plan = { apt: [], byHand: [], claude: false, plugin: false, diagrams: false, refresh: [], chromeByHand: false, widget: choices.widget, toolkits: [], desktop: 'keep', apparmor: false, bwrap: false }
    writeFileSync(planPath, planFile(links))
    return 0
  }
  const found = probe(packagesFor(choices))
  const plan = planOf(choices, found)
  if (tty) process.stdout.write('\x1b[2J\x1b[H')
  out(c(P.overlay2, 'dominus setup  ·  review'))
  out()
  if (nothingToInstall(plan)) {
    out('Nothing to install: everything is already here. Linking only.')
  } else {
    for (const line of reviewLines(plan, found)) out(draw(line))
    out()
    const yes = flag('--yes') || (tty && (await (await loadPrompts()).confirm({ message: 'Install these?', default: true })))
    if (!yes) {
      out(tty ? 'Nothing installed. Your answers are saved; ./install.sh comes back to this review.' : 'Run ./install.sh in a terminal to approve this, or pass --yes.')
      log.info('install declined', { apt: plan.apt, claude: plan.claude, plugin: plan.plugin, diagrams: plan.diagrams, desktop: plan.desktop, bwrap: plan.bwrap })
      return 10
    }
  }
  writeFileSync(planPath, planFile(plan))
  log.info('install approved', { apt: plan.apt, claude: plan.claude, plugin: plan.plugin, diagrams: plan.diagrams, widget: plan.widget, desktop: plan.desktop, bwrap: plan.bwrap })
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
