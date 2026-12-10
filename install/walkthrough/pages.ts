export type CheckChoice<V> = { value: V; name: string; description?: string; checked?: boolean; disabled?: string | boolean }
export type SelectChoice<V> = { value: V; name: string; description?: string }

export type Prompts = {
  checkbox: <V>(c: { message: string; choices: CheckChoice<V>[] }) => Promise<V[]>
  select: <V>(c: { message: string; choices: SelectChoice<V>[]; default?: V }) => Promise<V>
  confirm: (c: { message: string; default: boolean }) => Promise<boolean>
  input: (c: { message: string; default: string; validate?: (v: string) => true | string }) => Promise<string>
}

export type Screen = {
  page: (n: number, of: number, notes?: string[]) => void
}

export type Current = {
  desktop: boolean
  widget: boolean
  editor: string
  editors: SelectChoice<string>[]
  restartStopped: boolean
  folder: string
  sandbox: boolean
}

export type Picked = Omit<Current, 'editors'>

export const PAGES = 5
export const DEFAULT_FOLDER = '~'

const ALWAYS = [
  'Always installed: dominusd, the backend every part talks to, and the dominus Claude Code plugin',
  'with the skills it runs on: pr-babysit, pipeline-watch, log-watcher, todo, ticket-work, review, test.',
]

export async function runPages(ask: Prompts, screen: Screen, now: Current, plasma6: boolean): Promise<Picked> {
  screen.page(1, PAGES, ALWAYS)
  const parts = await ask.checkbox<'desktop' | 'widget'>({
    message: 'What to install',
    choices: [
      {
        value: 'desktop',
        name: 'Desktop app',
        checked: now.desktop,
        description: 'The Dominus app: your agents, board, monitors, approvals and todos. Built in this checkout and added to the app menu.',
      },
      plasma6
        ? { value: 'widget', name: 'KDE tray widget', checked: now.widget, description: 'An Agents widget in the KDE Plasma panel that raises what needs you; its button opens the desktop app.' }
        : { value: 'widget', name: 'KDE tray widget', disabled: '(skipped: needs KDE Plasma 6)' },
    ],
  })
  const desktop = parts.includes('desktop')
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

  return {
    desktop,
    widget: plasma6 ? parts.includes('widget') : now.widget,
    editor,
    restartStopped,
    sandbox,
    folder: !typed ? now.folder : typed === DEFAULT_FOLDER ? '' : typed,
  }
}
