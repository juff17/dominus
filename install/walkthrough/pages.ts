// The walkthrough's pages, one question each, asked through Inquirer's
// prompts (passed in, so a test can answer them): what to install (the
// desktop app, the KDE tray widget), the editor (only with the desktop app),
// restarting stopped agents, the default folder, and the sandbox. Each page
// clears the screen and says where you are.

export type CheckChoice<V> = { value: V; name: string; description?: string; checked?: boolean; disabled?: string | boolean }
export type SelectChoice<V> = { value: V; name: string; description?: string }

// The subset of @inquirer/prompts the pages use.
export type Prompts = {
  checkbox: <V>(c: { message: string; choices: CheckChoice<V>[] }) => Promise<V[]>
  select: <V>(c: { message: string; choices: SelectChoice<V>[]; default?: V }) => Promise<V>
  confirm: (c: { message: string; default: boolean }) => Promise<boolean>
  input: (c: { message: string; default: string; validate?: (v: string) => true | string }) => Promise<string>
}

export type Screen = {
  // Clears the terminal and draws the page header (and any grey lines under it).
  page: (n: number, of: number, notes?: string[]) => void
}

export type Current = {
  desktop: boolean
  widget: boolean
  editor: string
  editors: SelectChoice<string>[]
  restartStopped: boolean
  // The default folder as saved; '' is the hub's own default.
  folder: string
  // New agent, todo hand-offs and tickets run in Claude Code's sandbox.
  sandbox: boolean
}

export type Picked = Omit<Current, 'editors'>

// With the desktop app; without it the editor page is skipped, and the pages
// after the first count one fewer.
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

  // Only the desktop app opens an editor; without it the setting is left as it was.
  let editor = now.editor
  if (desktop) {
    screen.page(++n, of)
    editor = await ask.select({ message: 'Editor that the desktop app opens', choices: now.editors, default: now.editor })
  }

  screen.page(++n, of, ['Background agents left with no process, as after a reboot: restarted once each per login.'])
  const restartStopped = await ask.confirm({ message: 'Restart stopped background agents after a reboot?', default: now.restartStopped })

  screen.page(++n, of, ['Where an agent starts when nothing names a folder: New agent, Logs, a todo with no repo.'])
  // Settings takes a folder from / or ~/: anything else would fail only once
  // every page was answered. ~ alone is home, the hub's default (unset).
  const folderOk = (v: string): true | string => {
    const f = v.trim()
    return !f || f === DEFAULT_FOLDER || /^(\/|~\/)/.test(f) ? true : 'A folder from / or ~/, such as ~/projects'
  }
  const typed = (await ask.input({ message: 'Default folder for new agents', default: now.folder || DEFAULT_FOLDER, validate: folderOk })).trim()

  screen.page(++n, of, [
    'Agents from New agent, todo hand-offs and tickets work without asking you, so they can run in',
    "Claude Code's sandbox: their shell commands write only in their own folder, can't read your keys",
    'or .env files, and reach the network through a proxy. Installs bubblewrap and socat. Monitors never',
    'run in it. Settings › New agent, Todo and Tickets can each turn it off later, and Settings › General',
    '› Sandbox for every agent at once.',
  ])
  const sandbox = await ask.confirm({ message: 'Run the agents the hub starts in the sandbox?', default: now.sandbox })

  return {
    desktop,
    // Plasma not seen (over SSH, from a text console) leaves the widget as it
    // was, rather than unlinking it.
    widget: plasma6 ? parts.includes('widget') : now.widget,
    editor,
    restartStopped,
    sandbox,
    // The hub's own default (home) stays unset, so a later change to it
    // applies; Settings wouldn't take ~ alone.
    folder: !typed ? now.folder : typed === DEFAULT_FOLDER ? '' : typed,
  }
}
