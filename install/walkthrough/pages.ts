import type { JiraLogin } from '../../backend/services/tickets/jira.ts'
import { type Check, type JiraNow, type JiraScreen, askJira } from './jira.ts'

export type SelectChoice<V> = { value: V; name: string; description?: string }

export type Prompts = {
  select: <V>(c: { message: string; choices: SelectChoice<V>[]; default?: V }) => Promise<V>
  confirm: (c: { message: string; default: boolean }) => Promise<boolean>
  input: (c: { message: string; default: string; validate?: (v: string) => true | string }) => Promise<string>
  password: (c: { message: string; validate?: (v: string) => true | string }) => Promise<string>
}

export type Screen = JiraScreen

export type Current = {
  desktop: boolean
  editor: string
  editors: SelectChoice<string>[]
  restartStopped: boolean
  folder: string
  sandbox: boolean
  jira: JiraNow
}

export type Picked = Omit<Current, 'editors' | 'jira'> & { jira: JiraLogin | null }

export const PAGES = 6
export const DEFAULT_FOLDER = '~'

const ALWAYS = [
  'Always installed: dominusd, the backend every part talks to, and the dominus Claude Code plugin',
  'with the skills it runs on: pr-babysit, pipeline-watch, log-watcher, todo, ticket-work, review, test.',
]

export async function runPages(ask: Prompts, screen: Screen, now: Current, check: Check): Promise<Picked> {
  screen.page(1, PAGES, ALWAYS)
  const desktop = await ask.confirm({ message: 'Install the desktop app?', default: now.desktop })
  const of = desktop ? PAGES : PAGES - 1
  let n = 1

  let editor = now.editor
  if (desktop) {
    screen.page(++n, of)
    editor = await ask.select({ message: 'Editor that the desktop app opens', choices: now.editors, default: now.editor })
  }

  screen.page(++n, of, ['Background agents left with no process, as after a reboot: restarted once each per login.'])
  const restartStopped = await ask.confirm({ message: 'Restart stopped background agents after a reboot?', default: now.restartStopped })

  screen.page(++n, of, ['Where an agent starts when nothing names a folder: New agent, Logs, a todo with no repo.'])
  const folderOk = (v: string): true | string => {
    const f = v.trim()
    return !f || f === DEFAULT_FOLDER || /^(\/|~\/)/.test(f) ? true : 'A folder from / or ~/, such as ~/projects'
  }
  const typed = (await ask.input({ message: 'Default folder for new agents', default: now.folder || DEFAULT_FOLDER, validate: folderOk })).trim()

  screen.page(++n, of, [
    'Agents from New agent, todo hand-offs and tickets work without asking you, so they can run in',
    "Claude Code's sandbox: their shell commands write only in their own folder, can't read your keys",
    'or .env files, and reach the network through a proxy. Installs bubblewrap and socat, and on Ubuntu',
    'an AppArmor profile for bwrap (sudo). Monitors never run in it. Settings › New agent, Todo and',
    'Tickets can each turn it on or off later, and Settings › General › Sandbox for every agent at once:',
    'turned on there, run ./install.sh again.',
  ])
  const sandbox = await ask.confirm({ message: 'Run the agents the hub starts in the sandbox?', default: now.sandbox })

  const jira = await askJira(ask, screen, now.jira, check, ++n, of)

  return {
    desktop,
    editor,
    restartStopped,
    sandbox,
    jira,
    folder: !typed ? now.folder : typed === DEFAULT_FOLDER ? '' : typed,
  }
}
