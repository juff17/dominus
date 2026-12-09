# Dominus architecture

How the code behind dominusd, the desktop app, the Agents widget and the
plugin is laid out, and where new things go. `docs/dominus.md` describes what
it does; this page describes how the code is organized. `docs/logging.md`
covers logging. The Ghostty workspace (`ghostty/`) stands apart: it needs
nothing here, and [`ghostty/README.md`](../ghostty/README.md) describes it.

## Layers

Everything under `backend/` is in one of five layers. A module imports only
from its own layer or the layers below it; `tests/contract/layers.test.mjs`
fails on any import that points up.

| Layer | Folder | What's in it | Imports |
|---|---|---|---|
| 1. core | `core/` | No app logic: logging, crash logging, paths (and which `claude` to run), running programs, JSON files (checking, coercing, atomic writes), the tab server (`tmux.ts`), gh and glab (`forge.ts`), pasted images (`images.ts`), the git repos under a folder (`repos.ts`), the API client (`api.ts`), the theme's tab glyphs (`palette.ts`, from `theme/verdigris.json`), and every word dominusd says (`text.json`) | node only |
| 2. settings | `settings/` | The Settings rows (`rows.ts`), every setting (`catalog.ts`) and the store (`settings.ts`), the model list, prompts, the install's `.env` (`env.ts`) | core |
| 3. agents | `agents/` | The model of Claude sessions: the agent watch's tick and scan, transcripts, classifying, lanes, launching, answering a permission prompt, starting `claude --bg` (`launch.ts`), and the babysit proposal files (`proposals.ts`) | core, settings |
| 4. services | `services/` | What every client does: the agent actions (answer, close, restart, stop a monitor, start, seen) in `agents.ts`, starting `claude --bg` with its log in `launch.ts`, the proposal actions (approve, reject, dismiss, approve always) in `proposals.ts`, making and settling every proposal kind in `proposals/`, tray notes in `notes.ts`, the `dominus-watch-*` watchers in `watchers/`, reading git's diffs in `diff.ts`, going to an agent's tab or opening the desktop app in `navigate.ts`, the tray's inbox in `inbox/`, the todo store, filing and hand-off in `todos/`, the Jira client and ticket board in `tickets/`, and the forge and pipeline clients, PR attach records and monitor rows in `monitors/`. Each returns a `Result` (`result.ts`); one that asks first is a check and an act | core, settings, agents |
| 5. entries | `bin/`, `daemon/`, `mcp/` | The entry scripts, dominusd, and the MCP server (below) | `bin/` anything, `daemon/` services and below, `mcp/` services and below, never `daemon/` |

`daemon/` is dominusd: the agent watch (once agentd, a process of its own) and the HTTP API every client uses: the desktop app (below), the KDE tray, the MCP server and the scripts. Like
`bin/`, it sits above every layer, and runs `services/` and below. Its marks are its own: a
client asks the API, and while dominusd isn't answering it keeps what it
last had and says so. What outlasts a login is in `$XDG_STATE_HOME/agent-hub/`
(the review marks in `reviewed/`, the tray's seen, dismissed and notified
lists in `tray.json`, the minted tokens in `api-tokens.json`); what goes with
it in `$XDG_RUNTIME_DIR/agent-hub/` (the stopped monitors in `stopped/`, the
stop requests the watchers take, pruned after an hour, the socket, your
token and the MCP server's). A dominusd that finds the review marks or `tray.json` where an
older version kept them moves them once. Settings, the todo list and the
approvals stay files, which dominusd writes for the clients and the
watchers and hooks read. Every client reads proposals through dominusd; one
approved and handed back to its session (status `handed`) shows as waiting
on that session, never as something to approve. dominusd reads the
diagram-pane mod's files for the desktop app's Diagrams, and closes one by
leaving a request the mod takes, never by writing the mod's file.

`mcp/` is `dominus-mcp`, the stdio MCP server Claude Code starts for each
session from the dominus plugin (`plugins/dominus/.claude-plugin/plugin.json`,
`mcpServers`, running `bin/dominus-mcp`). It is the only way an agent
reaches Dominus, through the tools in `mcp/tools.ts` and nothing else. It
sits above every layer beside `daemon/` and `bin/`, and imports no
`daemon/` code (`layers.test.mjs`): it reaches dominusd only through
the API, with its own token, so nothing gets round the caller check.

Every call but `GET /v1/health` carries a token (`daemon/auth.ts`). dominusd
makes a new one each time it starts and writes it beside the socket, to
`$XDG_RUNTIME_DIR/agent-hub/api.token` (0600, gone on reboot); every client
reads it there for each call (`core/token.ts`) and holds every scope. Each
route names the one scope it needs: `read`, `act`, `propose` (making a
proposal or a tray note, and withdrawing or self-approving one's own),
`spawn` (starting an agent, a monitor or a todo filer, each of which runs
Claude, a monitor unsandboxed with your forge login), `approve` (answering a
prompt, settling a proposal, running a gate), `admin` (settings, prompt
files and tokens), `local` (going to an agent, the layout, a terminal's
command line) or `terminal`. No token is 401; one without the scope is 403.
`POST /v1/tokens` mints a token with read and act at most, never more than
its caller's; it's kept by its hash in `api-tokens.json` (0600) until it's
revoked (`DELETE /v1/tokens/{name}`) or its name minted again, and an entry
written into that file by hand is held to read and act.

The MCP server's token, `mcp.token` beside `api.token` (0600, new each
start), holds `read`, `act` and `propose`, and is caller-bound: every
request with it names, in `Dominus-Caller`, the pid of the Claude Code
process the server serves, and dominusd resolves that to an agent it
watches or answers 403 `unknown-caller` (`daemon/caller.ts`). It reaches
only the routes in `daemon/auth.ts`'s `BOUND_ROUTES`, the ones the MCP
tools call (403 `forbidden` otherwise), and sees only its own agent's
proposals and notes: another's is left out of a list, and a 404 by id.
Agents never get yours: the sandbox denies reading `api.token` and
`mcp.token` and writing `api-tokens.json`, and keeps Unix sockets closed,
and the hub plugin's `approval-guard` hook denies a command that names the
socket, the tokens or the token store. MCP servers run outside the sandbox,
so `dominus-mcp` can read its token.

A change may carry an `Idempotency-Key` (`daemon/idempotency.ts`): sent again
within an hour with the same body, by the same token, it gets the first reply
rather than a second agent or monitor. The desktop app sends one with each
start, so a Start pressed again after a call that timed out can't start a
second. When dominusd won't start, clients wait longer between tries (10 s,
then 20, 40, then each minute), recorded beside the socket so the tray, a new
process each poll, waits too (`core/api.ts`).

`bin/` holds the entry scripts: dominusd, the MCP server, the watchers the
skills run, the plugin's hook runner, the todo CLI, the editor and terminals
the desktop app opens, and the Claude Code hooks. Each reaches the rest
through `~/.local/share/dominus`, a link install makes to the checkout,
or through its own real path. Their shared shell is `dominus-lib.sh`, which
sources `bin/lib/` (`contract.sh`, `log.sh`, `node.sh`, `core.sh`). A script
whose work is TypeScript is a shim over a module (`bin/dominus-todo` over
`lib/todo-cli.ts`), which sits above every layer and may import any of them.
The Agents widget's command, `plasmoid/tray/dominus-tray`, lives with the
widget, since it is KDE's alone, and sources the same library.

## Folders

```
backend/
├── bin/                     entry scripts: dominusd, dominus-mcp, dominus-hook,
│   │                        dominus-watch-*, dominus-todo, dominus-editor,
│   │                        dominus-term, dominus-attach, dominus-claude-start
│   │                        and -ping; dominus-lib.sh, which they source
│   └── lib/                 sourced shell: contract, log, node, core; todo-cli.ts
├── core/                    log (and warnOnce), crash, paths (and claudeBin), lock (a lock
│                            between processes), proc (run, pool), procfs (/proc: a
│                            process's stat, status and argv, one process scan, alivePid),
│                            json (checks, coercers, writeAtomic, readJsonFile), api (the one
│                            client of dominusd every app uses: calls, starting it, following
│                            its events), token (the API token header), coerce (more
│                            coercers), contract (the shared folders, files and sockets),
│                            tmux (the tab server), forge (gh and glab: installed, logged
│                            in, PR links, calls and their failures), windows (raising the
│                            window that shows a folder, an editor or a page), text
│                            (text.json: every word dominusd says), images (pasted images:
│                            their files and placeholders), repos (the git repos under a
│                            folder), plain (control characters out of text, brief,
│                            oneLine, ago), palette (a tab's glyph and colour, from the
│                            theme), editor ($VISUAL or $EDITOR), state-file (JSON files
│                            kept between runs, changed under a lock), prompts/ (the
│                            sentences Dominus gives agents)
├── settings/                settings (the store), rows (the kinds of row and their builders),
│                            catalog (every setting: SECTIONS), models, prompts, prefs (New
│                            agent's recent folders), env (.env, where tokens live)
├── agents/                  tick (one tick of the agent watch), lifetime (pid file,
│                            clients), sessions (Claude's session files), marks (reviewed
│                            and stopped), tail (following transcripts), panes (the tab
│                            server's panes the watch reads, and each tab's glyph),
│                            transcript, classify, board (lanes), launch (and startBg),
│                            client, text, permission (answering a permission prompt),
│                            locate (the read-only claude -p that picks an agent's repo),
│                            stop (stopping one monitor), proposals (proposal files),
│                            orphans (the watch dropping proposals whose session ended)
├── services/                result (what every action returns), agents (answer, close,
│   │                        restart, stop a monitor, start, seen), launch (claude --bg),
│   │                        proposals, notes (tray notes), diff (git's diffs), navigate
│   │                        (going to a tab, opening the desktop app), diagrams (pane
│   │                        files), snapshot (what every client draws: agents with their
│   │                        lane, counts, proposals, notes, each resource's version)
│   ├── inbox/               inbox (the tray's snapshot and buttons), items, rows (row
│   │                        types), approvals, links
│   ├── proposals/           engine (the store, one approval at a time, the deadline,
│   │                        the policy, the replacement rule, the history log), kinds
│   │                        (every kind, and the one engine), types, forge (the deadline-
│   │                        bound call, a POST and git for the kinds), babysit, review and jira (the kinds)
│   ├── watchers/            pr, pipeline and logs (dominus-watch-*), shared, forge (jobs
│   │                        and stages), reply (strict JSON reading), babysit (a
│   │                        babysit's notes and [approval] events), shared-read
│   │                        (dominusd's mark for a PR, so pr asks the host only
│   │                        when it moved), args, cli
│   ├── todos/               store (the todo list), work (filing and hand-off)
│   ├── tickets/             board (the Tickets board's model), service (dominusd's board:
│   │                        reading Jira, starting an agent on a ticket), tracker (the
│   │                        words any tracker fills), jira (the one Jira client: the
│   │                        board's reads, and the call approved comments post through)
│   └── monitors/            model (dominusd's Monitors: the one PR and pipeline list,
│                            the monitors it starts), cache (what's kept between runs),
│                            forge (gh and glab: PRs), pipelines (gh and glab: pipelines,
│                            and running a gate), pages (a forge's pages, up to a cap),
│                            attach (the drawer's options and their records), checkout
│                            (clones), sources (which of Docker, Kubernetes, Elastic a
│                            log watcher can watch from), logs (what a log watcher is
│                            told), options (a monitor's defaults from Settings), rows
│                            (Running's and PRs' rows)
├── daemon/                  dominusd (entry: the server, the agent watch, its idle exit),
│                            watch (the agent tick, once agentd), auth (tokens and their
│                            scopes), http (routes, problems, the event stream,
│                            matchRoute), context (what routes share: the agents, the
│                            snapshot, resource versions, act), caller (a caller-bound
│                            token's agent, and what it may see), then one file of routes
│                            per feature: agents, monitors, proposals, tickets, todos,
│                            settings, transcript, media, tray
├── mcp/                     server (dominus-mcp: JSON-RPC over stdio), tools (the one
│                            allowlist), client (dominusd with mcp.token), caller (the
│                            Claude Code pid it serves), logs (change markers, Kibana links)
└── prompts/                 <name>.md.example: your instructions to agents start as
                             these, copied to ~/.config/dominus/prompts by install
plasmoid/
├── dev.dotfiles.agents/     the Agents widget (QML), linked into Plasma as one folder
└── tray/                    tray.ts, the widget's client of dominusd, and dominus-tray,
                             which the widget runs
theme/                       verdigris.json (the palette, the state glyphs), gear-art.ts
                             (the Dominus gear), build.mjs (the desktop's CSS and icon)
```

## Words

Every word dominusd says (a result's message, a Settings label, the widget's
words) is in `core/text.json`, one part per area (`tray`, `monitors`,
`settings`, `widget`…), and code names it by its path:
`t('tray.act.dismissed')`, `t('monitors.notes.starting', { n })`. `{name}` in
a string is filled from the values passed; a string that differs for one and
many is `{ "one": …, "other": … }`. Settings' labels and descriptions are
under `settings.rows` by key, so a setting's code holds only its key, type,
values and default. The Agents widget gets its part through `dominus-tray
text`. Key names, glyphs, colours, stored values and log messages stay in code.

## TypeScript

The code is TypeScript that Node runs as it is: Node strips the types and
runs the file, with no build step and nothing in `node_modules` at run time.
`tsc` only checks it (`npm install` once, then `npm run typecheck`; CI and
pre-commit run it too). The settings are in `tsconfig.json`, with `strict` on.

- **Only syntax Node can strip:** no `enum`, `namespace`, constructor
  parameter properties or `import x = require()`; `erasableSyntaxOnly`
  rejects them. For a fixed set of values, use a union of string literals,
  or an `as const` object and `(typeof X)[keyof typeof X]`.
- **Imports name the file:** `from './board.ts'`. A type-only import is
  `import type { Lane } from './board.ts'`, which `verbatimModuleSyntax`
  enforces, since Node can't tell otherwise that it's erased.
- **A type lives with the code that owns the data:** `agents/board.ts`
  exports `Lane`, `services/result.ts` exports `Result`, and others import
  them from there. There is no catch-all types file.
- **Options are a named type:** a function taking `{ a, b = 1 } = {}` gets
  a `type FooOptions = { a?: string; b?: number }` beside it, so a caller
  passing a field the function doesn't read is an error.
- **No `any` in the app code:** what comes from outside (JSON, files, tmux
  and git output, argv) is `unknown` until it's checked, by the function that
  reads it. Tests may cast a partial fake with `as`.

## Extending

- **A string:** a key in `core/text.json` under its area, named for what it
  means; `t()` it from the code. The text contract test fails on a path the
  code names that the file doesn't have.
- **A setting:** a row in `settings/catalog.ts`'s SECTIONS, in the
  section it belongs to. The store validates it, the desktop's Settings draws
  it from `GET /v1/settings`, and the contract tests check its other readers:
  `settings-readers.test.mjs` the shell, hooks and widget.
- **A model:** a row in `settings/models.ts`. New agent, Settings, the todo
  hand-off and (with `filer`) the todo filer offer it from there; a test
  fails if any other source file lists model names.
- **A tray item kind:** its row type in `services/inbox/rows.ts`, a row builder in
  `services/inbox/items.ts`; its buttons' actions in `services/inbox/inbox.ts`'s `ACTS` table;
  its glyph and colour in `theme/verdigris.json`'s states, which the tray's
  `palette.js` must match (contract test).
- **The theme colour:** the accent in `theme/verdigris.json`'s roles.
  `theme/build.mjs` writes the desktop's CSS from it; the copies that can't
  read it are tmux's `@accent` in `ghostty/theme.conf`, Ghostty's colours in
  `ghostty/config.ghostty` and the tray's `palette.js`, and the colours
  contract test holds each to the theme.
- **A tracker:** an adapter beside `services/tickets/jira.ts` that fills
  `tracker.ts`'s types, a value of `tickets.provider`, and a reference file
  for the ticket-work skill (`plugins/dominus/skills/ticket-work/references/`).
  The desktop's Tickets, the hand-off and the skill read only the neutral types.
- **An API route:** a `route(method, path, scope, handler)` in the daemon
  file for its feature, listed in `daemon/dominusd.ts`'s `routes()`, and the
  same path in `docs/api/openapi.yaml` with its `x-scope`; `api.test.mjs`
  fails until the two match and a test calls it. An action that runs past
  its request goes through `ctx.act`, so its result reaches every client as
  an `actionResult` event.
- **A resource clients fetch** (anything not in the snapshot): register its
  version with `ctx.resource(path, version)` in its route file. The
  snapshot's `revs` then carries it, and every client holding that path
  (the desktop's `useApi`) fetches it again when it changes, whoever
  changed it. A client never polls for it or guesses from its own actions.
- **What every client shows of an agent** (a lane, a flag, a count): work it
  out once in `services/snapshot.ts` (`apiAgent`, `buildSnapshot`) from the
  pure rules in `agents/`, and have the clients draw the field, so the tray
  and the desktop can't disagree about it.
- **A client:** call dominusd through `core/api.ts` (`call`, `ensureApi`,
  `events`), with the token from `core/token.ts`. One that can't run Node
  reads the same contract.
- **A proposal kind:** a `Kind` (`services/proposals/types.ts`) in a file
  of `services/proposals/` beside `babysit.ts`, `review.ts` and `jira.ts`.
  Its `build` checks the agent's request and reads from the forge or git
  what will run, and its `run` sends it, with `mustAsk` and `handBack` where
  it needs them. The engine (`engine.ts`) gives every kind the store, one
  approval at a time, the deadline, the policy and the replacement rule.
  Register it in `kinds.ts`'s `KINDS`, give it a `propose_<kind>` tool in
  `mcp/tools.ts` and its fields under `POST /v1/proposals` in
  `docs/api/openapi.yaml`, and add it to `engine.ts`'s `policyOf` if
  Settings › Approvals may let it run without asking. Then a row in
  `services/inbox/approvals.ts`'s `APPROVE` table. `ProposalKind` is that
  table's keys, so tsc then points at each other table (`GLYPH`, `DETAIL`,
  `OWN_ACTIONS`) that needs a row for it. Its body goes in the desktop's
  `screens/approvals.tsx`.

## Shared paths

`backend/core/contract.json` names every folder, file and tmux socket that
more than one language uses: the runtime, state and cache folders, the
settings file, the logs, the todo list, approvals, notes, and the tab
server's socket, with the environment variable that moves each. Every part reads it
through one of the readers below rather than spelling the names out:

- Node through `core/contract.ts` (`dir`, `file`, `socket`), which
  `core/paths.ts`, `settings.ts`, `log.ts` and the rest use.
- The plugin's TypeScript hooks through `plugins/dominus/lib/ts/contract.ts`,
  which reads `plugins/dominus/lib/contract.json`, a copy of the JSON, since
  Claude Code runs the plugin from a copy of its own folder, which can't
  import `backend/`.
- The shell through `bin/lib/contract.sh`, which `dominus-lib.sh` and
  `log.sh` source. It is made from the JSON by `node backend/core/contract.ts
  sh`, so sourcing it runs no other program.

To add or move one, edit `contract.json`, copy it to `plugins/dominus/lib/`, and
make `contract.sh` again.
`tests/contract/shared-paths.test.mjs` fails until all of them agree, and
runs every reader in the same environments to check they resolve the same
paths.

A few places spell a name themselves, as they can't load a reader:

- `bin/dominus-claude-ping` and `plugins/dominus/hooks/fetch-before-worktree.sh`
  work out the settings file: the first runs at the end of every turn, the
  second from Claude Code's copy of the plugin.
- `bin/dominus-claude-start` and `bin/dominus-claude-ping` check the tab
  socket's name before they source the libraries, so a session outside the
  tab server costs nothing.
- The Ghostty workspace names the tab server's socket itself
  (`GHOSTTY_TABS_SOCKET`, with the same default), since it reads nothing of
  the backend's.
- `services/todos/store.ts`'s `OLD_STORE` is where the todo list lived before,
  read once to move it.
- `agents/sandbox.json`, which Claude Code reads, writes the state folder as
  `~/.local/state/agent-hub`.

`shared-paths.test.mjs` checks each of these against the contract too. The
diagram-pane mod (`plugins/diagram-pane/`) runs inside Claude Code and spells its
own cache and log folders; `diagram-panes.test.mjs` checks the pane folder
it shares with dominusd.

## Names

The same project goes by a few names, each kept where renaming it would break
something already installed:

- **Dominus** is the product and this repo, and what `install.sh` and its
  files are named for (`~/.config/dominus/`, the `dominus` plugin and marketplace).
- **Agent Hub** is Dominus's old name; `agent-hub` still names its state,
  runtime and log folders (`~/.local/state/agent-hub/`,
  `$XDG_RUNTIME_DIR/agent-hub/`), and `plugins/dominus/` the plugin's folder.
- **ghostty-layout** is the Ghostty workspace's layout socket and its runtime
  and log folders. Dominus's cache of where node and claude are,
  `~/.cache/ghostty-layout/`, keeps the name it had.
- **dev.dotfiles.agents** is the KDE widget's id, from the dotfiles repo it
  came from. It stays, since Plasma keeps panels by that id.

Environment variables say whose they are by their prefix:

| Prefix | For | Examples |
|---|---|---|
| `AGENT_HUB_` | dominusd's state, logs and the tab server it reads | `AGENT_HUB_SETTINGS`, `AGENT_HUB_LOG_DIR`, `AGENT_HUB_TABS_SOCKET` |
| `DOMINUS_` | install, the desktop app, and the agent sandbox's marker | `DOMINUS_TARGET`, `DOMINUS_BACKUP`, `DOMINUS_ENV_FILE`, `DOMINUS_REPO`, `DOMINUS_SANDBOX` |
| `GHOSTTY_` | the Ghostty workspace alone | `GHOSTTY_HEADER`, `GHOSTTY_TOP_ROWS`, `GHOSTTY_LAYOUT_SOCKET`, `GHOSTTY_TABS_SOCKET` |

New code uses `AGENT_HUB_` for dominusd's state and `DOMINUS_` for the rest.

## Desktop app

`desktop/` is an Electron app, built from the master design canvas. It keeps no state of its own: everything comes from
dominusd over its Unix socket (`$XDG_RUNTIME_DIR/agent-hub/api.sock`), whose
contract is `docs/api/openapi.yaml`. Colours come from `theme/verdigris.json`
(`theme/build.mjs` writes `desktop/src/renderer/theme.css`;
`tests/contract/colours.test.mjs` keeps it current).

```
desktop/
├── build.mjs           esbuild: main, preload and renderer into dist/
├── src/main/           main (the window, IPC), api (backend/core/api.ts, the client
│                       every app shares, told where dominusd is), pty and
│                       ptybridge.py (terminals)
├── src/preload.ts      window.dominus: the only door from the page to the machine
├── src/renderer/       main (the shell), api (the live store, routes, actions), ui
│   └── screens/        one file per screen: board, session, monitors, approvals,
│                       tickets, todo, diagrams, settings, and the new agent and
│                       palette dialogs
└── tests/              Playwright against the real app and dominusd in the fake
                        world of tests/e2e/world.mjs; xvfb.sh gives it a display
```

What the app opens outside itself (a folder, the editor, a ticket, a PR or
MR, any link) comes to the front in the window that already shows it, on
whichever virtual desktop that is, and opens only when none does; a window
it opens is brought to the front once it shows (`backend/core/windows.ts`).
Wayland lets no app raise another's window, so the compositor is asked:
KWin's windows runner over D-Bus on KDE (Wayland or X11), `swaymsg` on
Sway, `hyprctl` on Hyprland, the Window Calls extension on GNOME, and
`wmctrl` on any other X11 desktop. Without one, things open as before,
unraised. Windows are told apart by their titles: a file manager's by the
folder's name, VS Code's by the folder it has open, and a browser's by the
ticket key, `!n` or `#n` with its repo in the page title. A browser tab
that's open but not the one its window shows can't be seen, so that link
opens a second tab.

`./install.sh` (with the walkthrough's Desktop app ticked) or
`./install.sh --desktop` installs its npm packages, builds it, installs the
build as a versioned copy in `~/.local/share/dominus-desktop` (so the app
menu runs that, not the checkout; `--desktop` again is the update), and adds
Dominus to the app menu with its icon: the Dominus gear
(`theme/gear-art.ts`), which `theme/build.mjs` draws into
`theme/dominus.svg`. The Agents widget uses the same icon.
On Ubuntu 23.10 and later it also asks for sudo once, to write
`/etc/apparmor.d/dominus`: Ubuntu lets Electron make the user namespaces its
sandbox is built on only under a profile, and without one Electron aborts at
start. The profile names every installed version's Electron with a glob
(`~/.local/share/dominus-desktop/versions/*/electron/electron`), so an update
needs no sudo.

Every call carries the token dominusd writes beside its socket at each start
(`api.token`, readable by you alone), so trying the API by hand is:

```
curl --unix-socket "$XDG_RUNTIME_DIR/agent-hub/api.sock" \
  -H "authorization: Bearer $(cat "$XDG_RUNTIME_DIR/agent-hub/api.token")" \
  http://dominusd/v1/snapshot
```

None of the three apps runs in a container. dominusd supervises the
machine it runs on: it reads `/proc` for Claude's sessions and the
monitors' processes and stops them, drives your tmux servers through their
sockets, and starts `claude`, `git`, `gh` and `glab` in your folders. Inside
Docker it would need the host's process namespace, your home and runtime
folders and every socket mounted in, so it would isolate nothing while its
pids and uids stopped matching the host's. The desktop app is a window on
your desktop and the tray a Plasma widget, so neither has a server side to
put in one.

## Tests

| Where | What | Run |
|---|---|---|
| next to each module, `*.test.ts` (and in `install/walkthrough/`, `plasmoid/tray/`, `desktop/src/`) | unit tests | `./test.sh unit` |
| `tests/contract/` | files different parts must agree on: the Ghostty workspace's keys, colours, settings keys, log format, layers, text paths, script paths, the workspace's isolation; and `install.sh` against stub sudo, apt, snap and claude | `./test.sh contract` |
| `plugins/dominus/`, `*.test.ts` | the plugin's TypeScript hooks and the code they share (`plugins/dominus/lib/ts/`) | `./test.sh hub` |
| `tests/e2e/` | dominusd end to end: every route called against a fake world (claude, gh, glab, Jira), every answer checked against `docs/api/openapi.yaml` | `./test.sh api` |
| `desktop/tests/` | the desktop app end to end: each screen used through Playwright, and what it did checked in the fake world | `./test.sh desktop` |
