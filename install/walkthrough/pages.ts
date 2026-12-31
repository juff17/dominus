import type { JiraLogin } from '../../backend/services/tickets/jira.ts'
import { CoderId } from '../../backend/agents/coders/coder.ts'
import { TERMINALS, type TerminalId, problemWith, terminalApp } from '../../backend/settings/apps.ts'
import { AgentView } from '../../backend/settings/agent-view.ts'
import type { Settings } from '../../backend/settings/catalog.ts'
import { editorOf } from '../../backend/settings/editor.ts'
import { TerminalChoice } from '../../backend/settings/terminal.ts'
import { type Check, type JiraNow, type JiraScreen, askJira } from './jira.ts'

type SelectChoice<V> = { value: V; name: string; description?: string; checked?: boolean }

export type Prompts = {
  select: <V>(c: { message: string; choices: SelectChoice<V>[]; default?: V }) => Promise<V>
  checkbox: <V>(c: { message: string; choices: SelectChoice<V>[]; validate?: (v: readonly { value: V }[]) => true | string }) => Promise<V[]>
  confirm: (c: { message: string; default: boolean }) => Promise<boolean>
  input: (c: { message: string; default: string; validate?: (v: string) => true | string }) => Promise<string>
  password: (c: { message: string; validate?: (v: string) => true | string }) => Promise<string>
}

export type Screen = JiraScreen

export type Current = {
  coders: CoderId[]
  desktop: boolean
  view: AgentView
  editor: EditorPick
  editorCommand: string
  editors: SelectChoice<EditorPick>[]
  terminal: TerminalChoice
  terminalPath: string
  terminalArgs: string
  hasAnswered: boolean
  terminals: TerminalId[]
  found: TerminalId | null
  restartStopped: boolean
  folder: string
  forges: Forges
  jira: JiraNow
}

export const Forges = { Github: 'github', Gitlab: 'gitlab', Both: 'both' } as const
export type Forges = (typeof Forges)[keyof typeof Forges]
type EditorPick = Settings['editor.app']
export type Picked = Omit<Current, 'editors' | 'hasAnswered' | 'terminals' | 'found' | 'jira'> & { jira: JiraLogin | null }

const PAGES = 9
const DESKTOP_PAGES = 3
const DEFAULT_FOLDER = '~'

const ALWAYS = [
  'Always installed: dominusd, the backend every part talks to, and the Dominus plugin',
  'for each coding agent you choose below. Dominus does not install Claude Code or AGY for you.',
]

export async function runPages(ask: Prompts, screen: Screen, now: Current, check: Check): Promise<Picked> {
  screen.page(1, PAGES, ALWAYS)
  const coders = await ask.checkbox<CoderId>({
    message: 'Which coding agents do you use? (space to toggle, pick one or both)',
    choices: [
      { value: CoderId.Claude, name: 'Claude Code', checked: now.coders.includes(CoderId.Claude) },
      { value: CoderId.Antigravity, name: 'AGY (Antigravity)', checked: now.coders.includes(CoderId.Antigravity) },
    ],
    validate: picked => (picked.length > 0 ? true : 'Pick at least one coding agent'),
  })
  screen.page(2, PAGES)
  const desktop = await ask.confirm({ message: 'Install the desktop app?', default: now.desktop })
  const of = desktop ? PAGES : PAGES - DESKTOP_PAGES
  let n = 2

  let view = now.view
  if (desktop) {
    screen.page(++n, of, [
      'The app can show each agent as a chat or as its terminal. Both are the same session,',
      'and you can change it at any time in Settings › General.',
    ])
    view = await ask.select({ message: 'How should the app show your agents?', choices: VIEW_CHOICES, default: now.hasAnswered ? now.view : AgentView.Chat })
  }

  let editor = now.editor
  let editorCommand = now.editorCommand
  if (desktop) {
    screen.page(++n, of)
    editor = await ask.select({ message: 'Editor that the desktop app opens', choices: now.editors, default: now.editor })
    if (editor === 'other') editorCommand = (await ask.input({ message: "The editor's command (the folder or file goes at the end)", default: now.editorCommand, validate: commandOk })).trim()
  }

  let terminal = now.terminal
  let terminalPath = now.terminalPath
  let terminalArgs = now.terminalArgs
  if (desktop) {
    screen.page(++n, of, ['The app shows every agent itself, so this one is optional: Show in terminal opens an agent in it.'])
    terminal = await ask.select({ message: 'External terminal that Show in terminal opens', choices: terminalChoices(now), default: defaultTerminal(now) })
    if (terminal === TerminalChoice.Other) {
      terminalPath = (await ask.input({ message: 'Path to the terminal', default: now.terminalPath, validate: pathOk })).trim()
      const known = terminalApp(terminalPath)
      terminalArgs = (await ask.input({ message: 'Arguments before the command to run (-e for most terminals)', default: known ? known.args.join(' ') : now.terminalArgs })).trim()
    }
  }

  screen.page(++n, of, [
    'Sleep, lost internet, a crash or a restart can cut an agent off in the middle of its work. Dominus then',
    'starts when you log in, restarts stopped background agents and monitors, and tells them to carry on.',
  ])
  const restartStopped = await ask.confirm({ message: 'Carry on by themselves after sleep, lost internet or a restart?', default: now.restartStopped })

  screen.page(++n, of, ['Where an agent starts when nothing names a folder: New agent, Logs, a todo with no repo.'])
  const folderOk = (v: string): true | string => {
    const f = v.trim()
    return !f || f === DEFAULT_FOLDER || /^(\/|~\/)/.test(f) ? true : 'A folder from / or ~/, such as ~/projects'
  }
  const typed = (await ask.input({ message: 'Default folder for new agents', default: now.folder || DEFAULT_FOLDER, validate: folderOk })).trim()

  screen.page(++n, of, [
    'Monitors read your PRs and pipelines, and the approvals you give go out, through gh for',
    'GitHub and glab for GitLab. The review checks the login for each one you pick. A GitHub',
    'Enterprise or self-managed GitLab host goes in Settings › GitHub or Settings › GitLab.',
  ])
  const forges = await ask.select<Forges>({ message: 'Do you use GitHub or GitLab?', choices: FORGE_CHOICES, default: now.forges })

  const jira = await askJira(ask, screen, now.jira, check, ++n, of)

  return {
    coders,
    desktop,
    view,
    editor,
    editorCommand,
    terminal,
    terminalPath,
    terminalArgs,
    restartStopped,
    forges,
    jira,
    folder: !typed ? now.folder : typed === DEFAULT_FOLDER ? '' : typed,
  }
}

const VIEW_CHOICES: SelectChoice<AgentView>[] = [
  { value: AgentView.Chat, name: 'Chat', description: 'Messages, tool calls and questions, with / for skills' },
  { value: AgentView.Terminal, name: 'Terminal', description: 'The agent’s own terminal' },
]

const FORGE_CHOICES: SelectChoice<Forges>[] = [
  { value: Forges.Github, name: 'GitHub', description: 'github.com, through gh' },
  { value: Forges.Gitlab, name: 'GitLab', description: 'gitlab.com, through glab' },
  { value: Forges.Both, name: 'Both', description: 'gh and glab' },
]

export const forgesOf = (github: boolean, gitlab: boolean): Forges => (github && gitlab ? Forges.Both : gitlab ? Forges.Gitlab : Forges.Github)
export const forgeSwitches = (f: Forges): { github: boolean; gitlab: boolean } => ({ github: f !== Forges.Gitlab, gitlab: f !== Forges.Github })

function terminalChoices(now: Current): SelectChoice<TerminalChoice>[] {
  return [
    ...now.terminals.map(id => ({ value: id, name: TERMINALS[id].name, ...(id === now.found ? { description: 'the terminal install runs in' } : {}) })),
    { value: TerminalChoice.Auto, name: 'First one found', description: 'whichever known terminal is installed when you use it' },
    { value: TerminalChoice.Other, name: 'Other', description: 'any terminal, by its path' },
  ]
}

export function defaultTerminal(now: Current): TerminalChoice {
  if (now.terminal === TerminalChoice.Auto && now.hasAnswered) return now.terminal
  if (now.terminal === TerminalChoice.Other || now.terminals.some(id => id === now.terminal)) return now.terminal
  return now.found ?? now.terminals[0] ?? TerminalChoice.Auto
}

function commandOk(v: string): true | string {
  return editorOf({ 'editor.app': 'other', 'editor.command': v.trim() }).problem ?? true
}

function pathOk(v: string): true | string {
  const path = v.trim()
  if (!/^(\/|~\/)/.test(path)) return 'A path from / or ~/, such as /usr/bin/konsole'
  return problemWith(path) ?? true
}
