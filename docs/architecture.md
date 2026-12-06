# Agent hub architecture

How the code behind the Ghostty layout, the agent hub, the tray and the viewer
pane is laid out, and where new things go. `docs/ghostty.md` describes what it
does; this page describes how the code is organized. `docs/logging.md` covers
logging.

## Layers

Everything under `ghostty/` is in one of seven
layers. A module imports only from its own layer or the layers below it;
`tests/contract/layers.test.mjs` fails on any import that
points up.

| Layer | Folder | What's in it | Imports |
|---|---|---|---|
| 1. core | `core/` | No UI and no app logic: logging, crash logging, paths (and which `claude` to run), running programs (`run`, and `runSync` for a screen that must wait), JSON files (checking, coercing, atomic writes), the tmux servers (`tmux.ts`), gh and glab (`forge.ts`), escape-key codes, pasted images (`images.ts`), the git repos under a folder (`repos.ts`), and every word the screens show (`text.json`) | node only |
| 2. settings | `settings/` | The Settings rows (`rows.ts`), every setting (`catalog.ts`) and the store (`settings.ts`), the model list, keybinds, prompts, the install's `.env` (`env.ts`) | core |
| 3. tui | `tui/` | The terminal kit: palette, rendering, input, screen, line editor, path completion, lists, footers, the controls (radio, select, field, chips, button, confirm, header, frame, card, lane header), the overlay every popup runs in, the app shell | core, settings |
| 4. agents | `agents/` | The model of Claude sessions: the agent watch's tick and scan, transcripts, classifying, lanes, launching, the client, answering a permission prompt, starting `claude --bg` (`launch.ts`), and the babysit proposal files (`proposals.ts`) | core, settings, tui (glyphs only) |
| 5. services | `services/` | What every client does, drawn by none: the agent actions (answer, close, restart, stop a monitor, start, seen) in `agents.ts`, which dominusd runs and the hub asks for through `agents-client.ts`, starting `claude --bg` with its log in `launch.ts`, the proposal actions (approve, reject, dismiss, approve always) in `proposals.ts`, making and settling every proposal kind in `proposals/`, tray notes in `notes.ts`, the `dominus-watch-*` watchers in `watchers/`, reading git's diffs in `diff.ts`, going to an agent and opening popups in `navigate.ts`, the tray's inbox (its rows, seen, a row's buttons) in `inbox/`, the todo store, filing and hand-off in `todos/`, which dominusd runs and the Todo pane asks for through `todos/client.ts`, the Jira client and ticket board in `tickets/`, and the forge and pipeline clients, PR attach records and monitor rows in `monitors/`. Each returns a `Result` (`result.ts`); one that asks first is a check and an act | core, settings, agents |
| 6. apps | `hub/`, `tray/`, `viewer/` | Programs you see: the hub and rail, the tray command, the viewer modes and popups | everything below; never each other |
| 7. entries | `bin/`, `daemon/`, `mcp/` | The entry scripts, dominusd, and the MCP server (below) | `bin/` anything, `daemon/` services and below but no `tui/`, `mcp/` services and below but no `tui/`, and never `daemon/` |

`daemon/` is dominusd: the agent watch (once agentd, a process of its own) and the HTTP API every client uses: the hub, the rails, the popups, the Todo pane, Settings, the KDE tray and the desktop app (below). Like
`bin/`, it sits above every layer, and runs `services/` and below only
(`layers.test.mjs` refuses an import of app code). Its marks are its own: a
client asks the API, and while dominusd isn't answering it keeps what it
last had and says so. What outlasts a login is in `$XDG_STATE_HOME/agent-hub/`
(the review marks in `reviewed/`, the tray's seen, dismissed and notified
lists in `tray.json`, the minted tokens in `api-tokens.json`); what goes with
it in `$XDG_RUNTIME_DIR/agent-hub/` (the stopped monitors in `stopped/`, the
stop requests the watchers take, pruned after an hour, the socket, your
token and the MCP server's). A dominusd that finds the review marks or `tray.json` where an
older version kept them moves them once. Settings, the todo list and the
approvals stay files, which dominusd writes for the clients and the
watchers and hooks read. Every client reads proposals through dominusd, Alt+A
whole (`GET /v1/proposal-records`); one approved and handed back to its
session (status `handed`) shows as waiting on that session, never as
something to approve. Two readers stay local on purpose: Diagrams (dv) reads
the diagram-pane mod's files for the tmux pane it follows and draws their
PNGs itself (it closes a tab by leaving a request the mod takes, never by
writing the mod's file), and a client reads settings.json for its own layout
and colours.

`mcp/` is `dominus-mcp`, the stdio MCP server Claude Code starts for each
session from the dominus plugin (`hub-plugin/.claude-plugin/plugin.json`,
`mcpServers`, running `bin/dominus-mcp`). It is the only way an agent
reaches Dominus, through the tools in `mcp/tools.ts` and nothing else. It
sits above every layer beside `daemon/` and `bin/`, and imports no
`daemon/` or app code (`layers.test.mjs`): it reaches dominusd only through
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

`bin/` holds the entry scripts tmux, Ghostty and KDE run. Their shared shell
lives in `bin/lib/` (`log.sh`, `core.sh`, `layout.sh`, `tabs.sh`). A script whose work is TypeScript is a shim over a module there (`bin/ghostty-todo` over `todo-cli.ts`), which sits above every layer and may import any of them.

## Folders

```
.config/ghostty/
├── bin/                     entry scripts (names are part of layout.conf, the hooks and the widget)
│   └── lib/                 sourced shell: core (node, settings, overlays), layout, tabs, log
├── core/                    log (and warnOnce), crash, paths (and claudeBin), lock (a lock
│                            between processes), proc (run, pool,
│                            openUrl), procfs (/proc: a process's stat, status and argv,
│                            one process scan, alivePid),
│                            json (checks, coercers, writeAtomic, readJsonFile), api (the one
│                            client of dominusd every app uses: calls, starting it, following
│                            its events), token (the API token header),
│                            coerce (more coercers: list, time, text), keys,
│                            contract (the shared folders, files and sockets),
│                            tmux (the servers, async and sync, cell size, a tab's folder), forge (gh and glab:
│                            installed, logged in, PR links, calls and their failures;
│                            every forge reader builds on it),
│                            text (text.json: every word on screen),
│                            images (pasted images: the clipboard, their files, placeholders),
│                            repos (the git repos under a folder),
│                            plain (control characters out of text, brief, oneLine, ago),
│                            note (a note's text and tone), links (opening a link),
│                            editor ($VISUAL or $EDITOR), state-file (JSON files kept
│                            between openings, changed under a lock),
│                            prompts/ (the hub's sentences to agents: shared.ts holds the
│                            blocks several agents get, then one file per kind of agent)
├── settings/                settings (the store), rows (the kinds of row and their builders),
│                            catalog (every setting: SECTIONS), models, keybinds, prompts,
│                            prefs (New agent's recent folders), env (.env, where tokens live)
├── tui/                     palette (colours), term (rendering spans), input (tokenizer, clicks),
│                            wheel (which way the mouse wheel went, sideways too),
│                            screen (enter, leave, paint, startPane for a view in its own pane,
│                            outside for $EDITOR), note (a footer note that expires),
│                            text (fit, wrap), list (scrolling),
│                            chrome (mode header, key hints), line (the line editor),
│                            complete (path completion for path fields),
│                            controls (the shared radio, select, field, chips, button,
│                            confirm, header, frame, and the hub's card and lane
│                            header, which Tickets draws too), overlay (every popup's frame,
│                            keys and clicks), backdrop (the window behind it, dimmed),
│                            kitty (the graphics protocol), png, gear and gear-art (the
│                            Dominus gear the rail and the empty board draw)
├── agents/                  tick (one tick of the agent watch), lifetime (pid file,
│                            clients), sessions (Claude's session files), marks (reviewed
│                            and stopped), tail (following transcripts), panes (the tmux panes the watch reads),
│                            transcript, classify, board (lanes), launch (and startBg), client, text,
│                            permission (answering a permission prompt, for the hub and the tray),
│                            locate (the read-only claude -p that picks an agent's repo),
│                            stop (stopping one monitor, for the hub and Monitors),
│                            proposals (proposal files: read them, and an approval's
│                            process group),
│                            orphans (the watch dropping proposals whose session ended)
├── hub/                     hub (entry: wires the rest), state (the state and what each
│   │                        key does to it), view (pure frames), peek (the open
│   │                        session's pane), peek-nav (going to a tab, diagrams, the
│   │                        editor), actions, board (selection), keys
│   ├── newagent/            the New agent form
│   └── rail/                the rail and its drawing
├── services/                result (what every action returns), agents (answer, close,
│   │                        restart, stop a monitor, start, seen), launch (claude --bg),
│   │                        proposals, notes (tray notes), diff (git's diffs), navigate (going to an agent,
│   │                        opening popups), diagrams (pane files), keymap (every key),
│   │                        snapshot (what every client draws: agents with their lane,
│   │                        counts, proposals, notes, each resource's version), feed
│   │                        (following the snapshot), remote (a client's call read back
│   │                        as a result), agents-client and settings-client (the same
│   │                        actions through the API)
│   ├── inbox/               inbox (the tray's snapshot and buttons), items, rows (row
│   │                        types), approvals, links
│   ├── proposals/           engine (the store, one approval at a time, the deadline,
│   │                        the policy, the replacement rule, the history log), kinds
│   │                        (every kind, and the one engine), types, forge (the deadline-
│   │                        bound call, a POST and git for the kinds), babysit, review and jira (the kinds)
│   ├── watchers/            pr, pipeline and logs (dominus-watch-*), shared, forge (jobs
│   │                        and stages), reply (strict JSON reading), babysit (a
│   │                        babysit's notes and [approval] events), args, cli
│   ├── todos/               store (the todo list), work (filing and hand-off)
│   ├── tickets/             board (a Tickets board's state), effects (dominusd's board:
│   │                        reading Jira, starting an agent on a ticket), client (the
│   │                        same through the API, for Alt+J), tracker (the words any
│   │                        tracker fills), jira (the one Jira client: the board's
│   │                        reads, and the call approved comments post through);
│   │                        its token is in settings/env's .env
│   └── monitors/            model (dominusd's Monitors: the one PR and pipeline list,
│                            the monitors it starts), client (the same through the API,
│                            for Alt+M), cache (what's kept between runs), forge (gh and
│                            glab: PRs), pipelines (gh and glab: pipelines, and running a
│                            gate), pages (a forge's pages, up to a cap), attach (the
│                            drawer's options and their records), checkout (clones),
│                            sources (which of Docker, Kubernetes, Elastic a log watcher
│                            can watch from), logs (what a log watcher is told), options
│                            (a monitor's defaults from Settings), rows (Running's and
│                            PRs' rows)
├── tray/                    tray (the command)
├── daemon/                  dominusd (entry: the server, the agent watch, its idle exit),
│                            watch (the agent tick, once agentd), auth (tokens and their
│                            scopes), http (routes, problems,
│                            the event stream, matchRoute), context (what routes share: the
│                            agents, the snapshot, resource versions, act and noteResult),
│                            caller (a caller-bound token's agent, and what it may see),
│                            then one file of routes per feature: agents, monitors, proposals,
│                            tickets, todos, settings, transcript, media, tray
├── mcp/                     server (dominus-mcp: JSON-RPC over stdio), tools (the one
│                            allowlist), client (dominusd with mcp.token), caller (the
│                            Claude Code pid it serves), logs (change markers, Kibana links)
└── viewer/                  modes, view, logging, tab (the tab-changed and folder watches), and
    │                        one folder per mode or popup:
    ├── shared/              what several viewers do alike: note (the footer note's colours
    │                        and expiry), tab-folder (the tab's folder), ring (stepping a
    │                        choice), images (a pasted image into a field), debounce
    ├── todo/                todo-view (entry), state, draw, effects, todo-ui (keys), colors,
    │                        tabs (where an item's agent or tab is)
    ├── diff/                diff-view (entry), draw, effects, diff (parsing and keys),
    │                        diff-rows (its rows, which the approvals panel draws too)
    ├── diagrams/            diagram-view (entry), state, draw, effects, diagram (keys)
    ├── approvals/           state, draw, effects: the approvals panel
    │                        Monitors opens beside Running
    ├── help/                help-view (entry), state, draw, help (the sections)
    ├── settings-panel/      settings-view (entry), state, draw: the Alt+S popup
    ├── tickets/             tickets-view (entry), keys, draw, effects: the Alt+J popup,
    │                        a client of dominusd's board (services/tickets)
    └── monitors/            monitors-view (entry), state, draw, effects: the Alt+M popup,
        │                    a client of dominusd's Monitors (services/monitors); world
        │                    (what effects reach the world through), look (the views'
        │                    colours, headings and lit hits), options
        ├── running/         draw (the Running view)
        ├── prs/             draw (the PRs view)
        ├── pipes/           state, draw, rows (the Pipelines view)
        └── logs/            state, draw (the Logs form)
```

Inside an app folder a screen splits this way. Todo, Diagrams and Alt+M
have all four parts; each of Alt+M's views keeps its own state and drawing
in a folder of its own (`running/`, `prs/`, `pipes/`, `logs/`), and the popup's
`state.ts` and `draw.ts` hand the view to them, while its one `effects.ts`
asks dominusd for what they show and do. Help and Settings run no programs, so they have no
`effects.ts`. Diff keeps its keys with its parsing in `diff.ts`. Alt+M's approvals panel
has no entry: its state, drawing and effects (`approvals/state.ts`,
`draw.ts`, `effects.ts`) draw into the region Monitors gives them, and
Monitors' own files wire them.

| File | Holds | Tested by |
|---|---|---|
| `<name>.ts` | the entry point: reads the world, wires the shell, nothing else | running it |
| `state.ts` | the state and what each key does to it, pure | unit tests |
| `draw.ts` | `frame(state, size) → lines`, pure | snapshot tests |
| `effects.ts` | what touches the world (tmux, git, files), with the runner passed in | unit tests with a fake runner |

## Words and controls

Every word a screen shows is in `core/text.json`, one part per area (`hub`,
`todo`, `settings`, `help`, `widget`…), and code names it by its path:
`t('newAgent.start')`, `t('settings.ui.lines', { n })`. `{name}` in a string
is filled from the values passed; a string that differs for one and many is
`{ "one": …, "other": … }`. Settings' labels and descriptions are under
`settings.rows` by key, so a setting's code holds only its key, type, values
and default. The Agents widget gets its part through `ghostty-hub tray text`.
Key names, glyphs, colours, stored values and log messages stay in code.

Every radio, select, on/off, checkbox, text field, chip row, button,
question (answered by pressing its key again, `pressAgain`), popup header and rounded frame is drawn by `tui/controls.ts`, so
they look the same on every screen. A control returns spans for `render()`;
a screen that builds strings takes them through `ansi()`.

## Popups

Every popup is an overlay, built on `tui/overlay.ts`: Help (Alt+H),
Settings (Alt+S), Todo (Alt+T), Monitors (Alt+M,
and Alt+A, which opens it on its approvals panel), Tickets (Alt+J), New agent (Alt+N) and the
Diagrams window (Alt+D). Each is a rounded frame in the middle of the
screen, its title and the key that closes it in the top edge, over the
window it opened from, dimmed. A change to how popups look or close is made
there once.

- **Opening.** `bin/lib/core.sh`'s `overlay` opens a tmux popup over the
  whole window with no border (`display-popup -B -w 100% -h 100%`) and
  passes the window's id as `OV_UNDER`. The hub opens New agent the same way
  (`hub/actions.ts`). Diagrams is a tmux window instead, since tmux drops the
  passthrough its pictures need from a popup, but it draws the same frame.
- **Drawing.** tmux can't dim behind a popup, so the overlay captures the
  window's text as it opens (`tui/backdrop.ts`) and draws it dimmed round the
  frame. tmux doesn't redraw the panes behind a popup anyway, so a snapshot
  loses nothing. Node takes about 150ms to load a view, and the popup would
  sit blank over the whole window until then, so `core.sh`'s
  `paint_backdrop` draws the same dimmed window from the shell first: from
  `run_panel`, and from `bin/ghostty-backdrop` for New agent and Diagrams.
  The popup's own background is the dimmed one (crust) for the moment before
  it. A view's `draw.ts` draws only what's inside the frame, at
  the size it's given, and names the title. Its `\e[nG` column moves count
  from the frame's inside.
- **Size.** Each entry gives the frame's size in cells or percent: Settings'
  `layout.helpPercent`, `settingsPercent`, `todoWidth` and `todoHeight`,
  `layout.diagramsPercent`, 70% × 85% for Approvals, 90% × 85% for Monitors and Tickets, the form's size for
  New agent, and the tab list's height for the picker. A screen under 70 × 20
  gets the whole of it.
- **Closing.** Inside a popup tmux's own bindings don't apply, so the
  overlay reads its own key (wherever Settings › Keybinds put it) and Ctrl+C
  as close. A view says when they may not (`mayClose`): while Settings
  captures a key or takes a path, while Approvals edits a reply, and Ctrl+C
  while Todo has a prompt open. A click outside the frame or on its close
  hint closes it too. Esc and q are each view's to decide.
- **The entry.** `openOverlay({ name, key, box })` gives `size()`,
  `paint(lines, title)`, `mouse(m)` (the click inside the frame, or
  `'close'`), `closes(key)`, `start(onData, draw)` (raw keys, resize, signals)
  and `quit()`. `viewer/help/help-view.ts` is the shortest to copy.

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
  exports `Lane`, `tui/term.ts` exports `Span`, and others import them from
  there. There is no catch-all types file.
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
- **A control:** an export in `tui/controls.ts` with a test beside it,
  when a second screen needs the same thing drawn.

- **A viewer mode:** a folder under `viewer/` with the four files above, and
  an entry in `viewer/modes.ts`'s list. Settings › Workspace and the mode
  header pick it up from there.
- **A setting:** a row in `settings/catalog.ts`'s SECTIONS, in the
  section it belongs to. The store validates it, the Settings panel draws it, and the
  contract tests check its other readers: `settings-readers.test.mjs` the shell,
  hooks and widget.
- **A model:** a row in `settings/models.ts`. New agent, Settings, the todo
  hand-off and (with `filer`) the todo filer offer it from there; a test
  fails if any other source file lists model names.
- **A tray item kind:** its row type in `services/inbox/rows.ts`, a row builder in
  `services/inbox/items.ts`; its buttons' actions in `services/inbox/inbox.ts`'s `ACTS` table;
  its glyph and colour in `tui/palette.ts`, which the tray's `palette.js` must match
  (contract test).
- **The theme colour:** `ACCENT` (and `ACCENT_INK`, the text on it) in
  `tui/palette.ts`. Focus, selection, titles, frames, buttons and keys use
  it, never a hue from `P`; the state colours (`STATE`, `MONITOR`) stay
  their own. The copies outside TypeScript are tmux's `@accent` in
  `theme.conf`, yazi's `init.lua` and `theme.toml`, the tray's `palette.js`,
  and Ghostty's colours in `config.ghostty`; the colours contract test holds
  each to the palette.
- **A tracker:** an adapter beside `services/tickets/jira.ts` that fills
  `tracker.ts`'s types, a value of `tickets.provider`, and a reference file
  for the ticket-work skill (`hub-plugin/skills/ticket-work/references/`).
  The popup, the hand-off and the skill read only the neutral types.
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
  pure rules in `agents/`, and have the clients draw the field, so the TUI,
  the tray and the desktop can't disagree about it.
- **A client:** call dominusd through `core/api.ts` (`call`, `ensureApi`,
  `events`), with the token from `core/token.ts`; follow the snapshot with
  `services/feed.ts`. One that can't run Node reads the same contract.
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
  `OWN_ACTIONS`) that needs a row for it. Its body goes in
  `viewer/approvals/draw.ts`.

## Shared paths

`ghostty/core/contract.json` names every folder, file and tmux socket that
more than one language uses: the runtime, state and cache folders, the
settings file, the logs, the todo list, approvals, notes, and the two tmux
sockets, with the environment variable that moves each. Every part reads it
through one of the readers below rather than spelling the names out:

- Node through `core/contract.ts` (`dir`, `file`, `socket`), which
  `core/paths.ts`, `settings.ts`, `log.ts` and the rest use.
- The plugin's TypeScript hooks through `hub-plugin/lib/ts/contract.ts`,
  which reads `hub-plugin/lib/contract.json`, a copy of the JSON, since
  Claude Code runs the plugin from a copy of its own folder, which can't
  import `ghostty/`.
- The shell through `bin/lib/contract.sh`, which `ghostty-lib.sh` and
  `log.sh` source. It is made from the JSON by `node ghostty/core/contract.ts
  sh`, so sourcing it runs no other program.

To add or move one, edit `contract.json`, copy it to `hub-plugin/lib/`, and
make `contract.sh` again.
`tests/contract/shared-paths.test.mjs` fails until all of them agree, and
runs every reader in the same environments to check they resolve the same
paths.

A few places spell a name themselves, as they can't load a reader:

- `bin/ghostty-claude-ping` and `hub-plugin/hooks/fetch-before-worktree.sh`
  work out the settings file: the first runs at the end of every turn, the
  second from Claude Code's copy of the plugin.
- `bin/ghostty-claude-start` checks the tab socket's name before it sources
  the libraries, so a session outside the layout costs nothing.
- `tmux.conf` touches the tab-changed file from a tmux hook, and
  `layout.conf`'s key bindings name the tab server's socket, since tmux
  config can't source the shell libraries. `bin/ghostty-claude-ping` checks
  that socket too, before it finds the libraries.
- `services/todos/store.ts`'s `OLD_STORE` is where the todo list lived before,
  read once to move it.
- `agents/sandbox.json`, which Claude Code reads, writes the state folder as
  `~/.local/state/agent-hub`.

`shared-paths.test.mjs` checks each of these against the contract too. The
diagram-pane mod (`diagram-plugin/`) runs inside Claude Code and spells its
own cache and log folders; `diagram-panes.test.mjs` checks the pane folder
it shares with the viewer.

## Names

The same project goes by a few names, each kept where renaming it would break
something already installed:

- **Dominus** is the product and this repo, and what `install.sh` and its
  files are named for (`~/.config/dominus/`, the `dominus` plugin and marketplace).
- **Agent Hub** is the hub itself; `agent-hub` names its state, runtime and
  log folders (`~/.local/state/agent-hub/`, `$XDG_RUNTIME_DIR/agent-hub/`).
- **ghostty-layout** is the layout's tmux socket and its runtime and cache
  folders; the bin scripts are `ghostty-*`.
- **dev.dotfiles.agents** is the KDE widget's id, from the dotfiles repo it
  came from. It stays, since Plasma keeps panels by that id.

Environment variables say whose they are by their prefix:

| Prefix | For | Examples |
|---|---|---|
| `AGENT_HUB_` | the hub's state, logs and sockets | `AGENT_HUB_SETTINGS`, `AGENT_HUB_LOG_DIR`, `AGENT_HUB_TABS_SOCKET` |
| `DOMINUS_` | install, and the agent sandbox's marker | `DOMINUS_TARGET`, `DOMINUS_BACKUP`, `DOMINUS_ENV_FILE`, `DOMINUS_SANDBOX` |
| `GHOSTTY_` | the layout | `GHOSTTY_CONF`, `GHOSTTY_LAYOUT_SOCKET`, `GHOSTTY_RAIL_COLS` |
| `DV_` | the diagram viewer, the Diagrams mode | `DV_TABS`, `DV_PANE`, `DV_JOB` |
| `OV_` | an overlay popup (`tui/overlay.ts`) | `OV_UNDER` |

New code uses `AGENT_HUB_` for hub state and `DOMINUS_` for install.

## Desktop app

`desktop/` is an Electron app with every screen the TUI has, built from the
master design canvas. It keeps no state of its own: everything comes from
dominusd over its Unix socket (`$XDG_RUNTIME_DIR/agent-hub/api.sock`), whose
contract is `docs/api/openapi.yaml`. Colours come from `theme/verdigris.json`,
the same source as the TUI's palette (`theme/build.mjs` writes
`desktop/src/renderer/theme.css`; `tests/contract/colours.test.mjs` keeps them
equal).

```
desktop/
├── build.mjs           esbuild: main, preload and renderer into dist/
├── src/main/           main (the window, IPC), api (ghostty/core/api.ts, the client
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
it opens is brought to the front once it shows (`ghostty/core/windows.ts`).
Wayland lets no app raise another's window, so the compositor is asked:
KWin's windows runner over D-Bus on KDE (Wayland or X11), `swaymsg` on
Sway, `hyprctl` on Hyprland, the Window Calls extension on GNOME, and
`wmctrl` on any other X11 desktop. Without one, things open as before,
unraised. Windows are told apart by their titles: a file manager's by the
folder's name, VS Code's by the folder it has open, and a browser's by the
ticket key, `!n` or `#n` with its repo in the page title. A browser tab
that's open but not the one its window shows can't be seen, so that link
opens a second tab.

`./install.sh --desktop` installs its npm packages, builds it, and adds
Dominus to the app menu with its icon: the TUI rail's gear
(`ghostty/tui/gear-art.ts`), which `theme/build.mjs` draws into
`theme/dominus.svg`. The Agents widget uses the same icon.
On Ubuntu 23.10 and later it also asks for sudo once, to write
`/etc/apparmor.d/dominus`: Ubuntu lets Electron make the user namespaces its
sandbox is built on only under a profile, and without one Electron aborts at
start.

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
| next to each module, `*.test.ts` (and in `install/walkthrough/`) | unit tests | `./test.sh ghostty` |
| `tests/contract/` | files different parts must agree on: keys, colours, settings keys, log format, layers, text paths; and `install.sh` against stub sudo, apt, snap and claude | `./test.sh contract` |
| `hub-plugin/`, `*.test.ts` | the plugin's TypeScript hooks and the code they share (`hub-plugin/lib/ts/`) | `./test.sh hub` |
| `tests/e2e/` | dominusd end to end: every route called against a fake world (claude, gh, glab, Jira), every answer checked against `docs/api/openapi.yaml` | `./test.sh api` |
| `desktop/tests/` | the desktop app end to end: each screen used through Playwright, and what it did checked in the fake world | `./test.sh desktop` |
