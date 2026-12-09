# Spec: Dominus desktop app and shared backend

**Owner:** juff17 · **Status:** Built (stages 1 to 8, with the services layer, the merged agent watch and tokens from backend-plan.md; MCP and remote clients are design only) · **Updated:** 2026-12-04
**Design:** the "Desktop: one backend, three apps" and "Desktop app (draft)" pages of the Dominus canvas
**Contract:** [openapi.yaml](openapi.yaml)

## What we are building

Dominus runs today as a tmux TUI (`ghostty/`) and a KDE Plasma tray widget (`plasmoid/`).
Both read the state that agentd writes to `state.json`, and each runs its own actions: launching agents, answering prompts, approving proposals and reading forges.
The TUI can't show what a desktop window can: a real terminal next to a rendered transcript, side-by-side diffs, drawers, hover cards and drag and drop.

We are building two things:

1. **dominusd**: agentd grew into the one backend (agentd's tick is now dominusd's watch). It owns state, runs every action, and serves a local HTTP API with server-sent events on a Unix socket.
2. **The desktop app**: an Electron app with every TUI feature, drawn in the shared Verdigris theme. It talks only to dominusd.

The tray and then the TUI move onto the same API, so that all three clients show the same state and act through the same code.

## Goals

- One backend, dominusd. Every action any client takes runs there, once, the same way.
- A desktop app with the TUI's features, laid out as the canvas shows it.
- One colour theme, Verdigris, generated from a single file into every copy.
- The TUI keeps working at every stage. The files it reads stay as they are until it moves onto the API.

## Non-goals

- **Moving folders.** `ghostty/`, `plasmoid/`, `hub-plugin/` and `install/` stay where they are. Only `desktop/` and `theme/` are added at the root.
- **A phone client, or any access from another machine.** The socket is local only. The canvas's phone pages come later and will need their own transport and auth.
- **A Changes screen.** It was dropped from the design. Diffs appear only in the Approvals push review.
- **A file browser.** Today's yazi mode is left out. "Open folder" hands off to the file manager or the editor.
- **Writing to Jira from the app.** Tickets stays read-only. Agents assign and move tickets, as they do today.
- **Packaged builds** (AppImage, .deb or auto-update). The app installs from the repo through `install.sh`.
- **Key hints on screen.** The TUI's keys still work in the desktop app, but buttons and menus don't show them.

## Context and scale

- **Brownfield (before this work).** agentd (`backend/agents/agentd.ts`) ticks once a second (`TICK_MS`). It writes `$XDG_RUNTIME_DIR/agent-hub/state.json`. It exits 15 s after its last client leaves.
- **The other stores**, all named in `backend/core/contract.json`:
  - `settings.json`, `todos.json` and `images/` in the state directory;
  - `approvals/`, `notes/` and `stop-requests/` in the run directory.
  - Since the state audit, dominusd's own marks that should outlast a login (`reviewed/`, `tray.json`, the minted tokens' `api-tokens.json`) are in the state directory.
- **Proposals** are JSON files. The `approval.py` script that wrote a proposal is the one that settles it (`hub-plugin/lib/py/agent_hub/approvals.py`). The tray runs `approve`, `reject` and `dismiss` through that script.
- **Scale:**
  - one user on one machine;
  - about 20 to 30 agents, 5 monitors and 10 proposals at a time;
  - 3 to 5 clients connected.
- **What that scale means:**
  - A snapshot is at most about 60 KB.
  - One snapshot pushed per tick to 5 clients is trivial on a local socket, so there is no diffing or patch protocol.
  - Forge and Jira reads are the costly calls, and dominusd caches them for 60 s.
- **Runtime:**
  - `ghostty/` runs as type-stripped TypeScript on Node 26 with no build step, and dominusd keeps that.
  - `desktop/` needs a bundler for its renderer, so it has its own `package.json` and build. The no-build rule doesn't apply there.
- **Layers:** `tests/contract/layers.test.mjs` enforces them.
  - dominusd's API server is a new app-level layer in `ghostty/` (`backend/daemon/`), level with hub, tray and viewer.
  - `desktop/`'s renderer imports only pure, browser-safe modules from `ghostty/` (the context window's share, the rail gear's art); its main process uses `backend/core/` (api.ts, the client every app shares, with contract.ts and log.ts).

## Glossary

| Term | Meaning | _Avoid_ |
|---|---|---|
| **dominusd** | The backend daemon. It is agentd grown to own state and run actions, and it serves the API on `api.sock`. | server, hub daemon |
| **Client** | Any process that connects to dominusd: the TUI, the tray or the desktop app. | frontend, consumer |
| **Agent** | One Claude Code session that dominusd tracks, as a tab, a background job or a session in another terminal. | session (in the API), job |
| **Lane** | An agent's Board column. It is the same value as its state: `needs`, `working`, `done` or `idle`. | column, status |
| **Monitor** | A watch that an agent runs in the background with Claude Code's Monitor tool, for example a PR, a pipeline or logs. | watcher (for the watch itself) |
| **Watcher agent** | An agent started in order to run monitors (pr-babysit, pipeline-watch or log-watcher). It never shows in Working, Done or Idle. | babysitter (in code) |
| **Proposal** | An action an agent asks the user to approve, such as a push, a reply or a manual job. It is stored as one file in `approvals/`. The UI calls these "approvals". | approval (in code and API), request |
| **Snapshot** | Everything clients draw from: agents, counts and proposal summaries, as of one tick. | state dump |
| **Ticket role** | Which kind of agent works a ticket: `worker`, `reviewer` or `tester`. | |

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    TUI[TUI<br/>ghostty/hub, viewer]
    Tray[KDE tray<br/>plasmoid + ghostty/tray]
    Desk[Desktop app<br/>desktop/ Electron]
  end
  subgraph dominusd
    API[API server<br/>backend/daemon]
    Tick[tick<br/>backend/agents]
    Act[actions<br/>launch, answer, stop,<br/>proposals, forge, Jira]
  end
  Files[(state.json, approvals/,<br/>settings.json, todos.json)]
  World[Claude Code, tmux,<br/>gh, glab, Jira, approval.py]
  Theme[theme/verdigris.json]

  Desk -- HTTP + SSE on api.sock --> API
  Tray -- stage 7 --> API
  TUI -- stage 8 --> API
  TUI -. until stage 8 .-> Files
  API --> Tick
  API --> Act
  Tick --> Files
  Act --> Files
  Act --> World
  Tick --> World
  Theme -. generates .-> TUI & Tray & Desk
```

- **What dominusd does.** It runs the agent watch (`daemon/watch.ts`) and adds two things: an HTTP server with server-sent events on `api.sock`, and the shared actions in `backend/services/` (backend-plan.md stage 3b), which every route calls. The old copies in the tray and the popups are deleted.
- **The socket.**
  - It is `$XDG_RUNTIME_DIR/agent-hub/api.sock` with mode 0600, and the run directory is already 0700.
  - `contract.json` gains a `sockets.api` entry, so every language finds it the same way.
  - The agent sandbox (`backend/agents/sandbox.json`) denies the socket, so a sandboxed agent can't approve its own proposal.
- **Lifetime.** An open event stream counts as a client, so dominusd stays up while the desktop app is open. `core/api.ts`'s `ensureApi` starts it, for every client, one start at a time.
- **The Electron app.**
  - The main process connects to the socket, because a renderer can't open Unix sockets. It hands the renderer typed calls and events over IPC.
  - The main process also spawns the Session terminal locally with node-pty:
    - `claude attach <jobId>` for a background agent;
    - `tmux attach` to the agent's pane for a tab.
  - The renderer draws it with xterm.js.
- **Theme.**
  - `theme/verdigris.json` is the one source of the palette, the state glyphs and colours, and the diff tints.
  - A generator writes `theme.conf`, the yazi theme, the tray's `palette.js`, `config.ghostty` and `desktop/`'s CSS variables.
  - The colours contract test changes to check every copy against the JSON instead of `palette.ts`.
- **Words.**
  - The desktop renderer reads `backend/core/text.json` at build time, so every word on screen still lives in one file.
  - API error `title`s come from the same file.

## API

Full contract: [openapi.yaml](openapi.yaml). Every endpoint is new.

| Endpoint | Purpose | Stage |
|---|---|---|
| `GET /v1/health` | Is dominusd up, and which API version it serves | 2 |
| `GET /v1/snapshot` | Agents, counts and proposal summaries in one read | 2 |
| `GET /v1/events` (server-sent events) | A `snapshot` event on every change (at most 1 per second), carrying each fetched resource's version in `revs`, and `actionResult` events | 2 |
| `POST /v1/agents` | Start an agent: New agent, or a ticket's worker, reviewer or tester | 3 |
| `POST /v1/agents/{agentId}/answer` | Allow or deny the permission prompt the agent waits on | 3 |
| `POST /v1/agents/{agentId}/go` | Bring the agent's pane to the front in Ghostty | 3 |
| `POST /v1/agents/{agentId}/seen` | Mark a done agent as seen | 3 |
| `POST /v1/agents/{agentId}/close` | Close a tab or stop a background agent | 3 |
| `POST /v1/agents/{agentId}/restart` | Restart a stopped background agent | 3 |
| `GET /v1/agents/{agentId}/transcript` | The Transcript tab, paged by cursor | 3 |
| `GET /v1/proposals` | Pending and failed proposals | 3 |
| `GET /v1/proposals/{proposalId}` | One proposal with its commits, diff and body | 3 |
| `POST /v1/proposals/{proposalId}/approve` | Run the proposal through its own approval script | 3 |
| `POST /v1/proposals/{proposalId}/reject` | Turn the proposal down | 3 |
| `DELETE /v1/proposals/{proposalId}` | Dismiss the proposal | 3 |
| `GET /v1/folders` | The Folder field's suggestions | 3 |
| `POST /v1/images` | Store a pasted or dropped image | 3 |
| `POST /v1/monitors/{pr,pipeline,logs}` | Watch PRs, a pipeline or logs | 5 |
| `POST /v1/monitors/{monitorKey}/stop` | Stop one monitor | 5 |
| `GET /v1/prs` | Open PRs and MRs, as dominusd last fetched them (`?refresh=true` fetches). dominusd reads each forge's again on its own every Settings › PRs interval, and a PR's forge once approving its opening ends | 5 |
| `GET /v1/pipelines` | Recent pipelines and their stages, as last fetched | 5 |
| `GET /v1/tickets` | Unassigned and own tickets from Jira | 6 |
| `POST /v1/tickets/{ticketKey}/move` | Move a dragged ticket to another column, in Jira too | 6 |
| `GET /v1/todos` | List todos | 6 |
| `POST /v1/todos` | Add a todo | 6 |
| `GET /v1/todos/repos` | The repos a todo can be moved to | 6 |
| `PATCH /v1/todos/{todoId}` | Change a todo | 6 |
| `DELETE /v1/todos/{todoId}` | Delete a todo | 6 |
| `GET /v1/settings` | Every setting, with its default and choices | 6 |
| `PATCH /v1/settings` | Set or reset settings | 6 |
| `GET /v1/agents/{agentId}/diagrams` | List an agent's diagrams, each id its picture's file name | 6 |
| `GET /v1/agents/{agentId}/diagrams/{diagramId}/image` | One diagram's picture | 6 |

Choices a reader might question:

- **Snapshot and events.**
  - The snapshot is one combined read, because every client's first screen needs all of it and it changes on one tick.
  - Events resend the whole snapshot instead of patches, because a resend is small at this scale and a reconnect needs no replay.
- **What returns 202.** Actions that run a script or start a process (start, restart, approve, start a monitor) return `202` with an `actionId`. The `actionResult` event and the next snapshot then report the outcome. Quick actions answer `200` with `{ isOk, message }`.
- **Ticket roles** start through `POST /v1/agents` with a `ticket` field, not through an endpoint of their own.
- **Retries.** Any change may send an `Idempotency-Key`: the same key and body within an hour, from the same token, gets the first reply (`daemon/idempotency.ts`); another body with that key is `422 idempotency-mismatch`. The desktop sends one with each start (an agent, a monitor). Clients still wait for an action's result (`?wait=true`, up to 10 minutes) rather than retrying, a restart of one job runs once however many ask, and approving can't run twice: the approval script's lock and its `running` marker prevent it.
- **Times** are epoch milliseconds, as in `state.json`. Fields are camelCase. Proposal files stay snake_case on disk and are translated at the API.
- **Versioning.** Additive changes keep `/v1`. A client must ignore fields it doesn't know and draw unknown enum values with the fallback the schema names.

## Data

No database. The files listed in Context stay the source of truth, and dominusd adds only `api.sock`. The change to `contract.json` is additive: a new `sockets.api` entry.

The proposal lifecycle already exists in `approvals.py`. The API exposes it as it is:

```mermaid
stateDiagram-v2
  [*] --> pending: an agent runs approval.py propose
  pending --> done: approve, and the action succeeds
  pending --> failed: approve, and the action fails or is cut off
  failed --> done: approve again, and it succeeds
  failed --> failed: approve again, and it fails
  pending --> rejected: reject
  pending --> handed: the script hands it back to the session
  pending --> [*]: dismiss
  failed --> [*]: dismiss
  done --> [*]
  rejected --> [*]
  handed --> [*]
```

- **What `409` means.** Approving or rejecting a proposal that is done, rejected or handed returns `409 already-settled`. Any call while another client's approval is running returns `409 running`.
- **Handed back.** A `handed` proposal stays on file until its session takes it (the tester posts the comment and dismisses it; the babysitter reads it and removes it). Until then the snapshot lists it under `handed`, not `proposals`, uncounted, and every client shows it as waiting on that session; it can be dismissed, never approved.
- **A crash mid-approval.** If dominusd or the script dies during an approval, the file keeps its `running` marker. The next approval then fails the proposal with "cut off part way; check the PR", as the script already does. It is not retried blind, so nothing posts twice.

The agent lanes don't change: `needs`, `working`, `done` and `idle`, plus `isStopped` for a stopped background agent, which shows in Idle.

## Flows

### Approve a push from the desktop app

```mermaid
sequenceDiagram
  participant D as Desktop app
  participant S as dominusd
  participant P as approval.py
  participant F as Forge (git, gh/glab)
  D->>S: GET /v1/proposals/{id}
  S-->>D: proposal with commits and diff
  D->>S: POST /v1/proposals/{id}/approve
  alt not pending or failed
    S-->>D: 409 already-settled
  else another client is approving it
    S-->>D: 409 running
  else
    S->>P: approve {id} (same argv the tray uses)
    S-->>D: 202 {actionId}
    P->>F: push
    alt push fails, or times out
      P->>P: status = failed, result saved
    else push succeeds
      P->>P: status = done, result saved
    end
    P-->>S: exit, with the result JSON
    S-->>D: SSE actionResult {actionId, result}
    S-->>D: SSE snapshot (the proposal leaves or shows failed)
  end
```

- The Push button stays disabled until every file in the diff has been seen. The renderer enforces this, as the design shows. The API doesn't.
- The script's own time limit still applies. When dominusd stops it with SIGTERM, the script records "stopped part way" as a failure.

### A client connects

```mermaid
sequenceDiagram
  participant C as Client
  participant L as core/api.ts
  participant S as dominusd
  C->>L: ensureApi()
  alt api.sock is missing or refuses
    L->>S: spawn dominusd (detached)
  end
  C->>S: GET /v1/events (SSE)
  S-->>C: snapshot
  loop every tick that changes something
    S-->>C: snapshot
  end
  opt socket drops
    C->>C: show "reconnecting", retry after 0.5, 1, 2, then every 5 s
    C->>S: GET /v1/events (SSE)
    S-->>C: snapshot (replaces everything held)
  end
```

### Start an agent

`POST /v1/agents` runs the same `launch()` plan the TUI's New agent uses (`backend/agents/launch.ts`): `claude --bg --name --model --permission-mode --effort [--chrome] [--settings sandbox]`, in a new worktree first if one was asked for.

- It returns `202` as soon as the launch starts.
- When `claude` exits non-zero or doesn't report within its timeout, the `actionResult` carries its message and no agent appears.

## Desktop screens

What ships in which stage. The canvas is the reference for layout.

| Screen | Stage | Notes from the design |
|---|---|---|
| Sidebar | 4 | Collapses to icons, and Session opens it collapsed. Shows the counts and the gear. No key hints, no CPU meter |
| Board | 4 | Four kanban lanes plus a monitors strip. A card only opens its agent. Hovering a working card shows its last reply. No buttons, diff bars or coloured times on cards |
| Session | 4 | Live terminal, Transcript and Diagrams tabs, and an inspector (context, branch, worktree, monitors) |
| Session › Changes | after 8 | The files the agent changed, by folder, and one file's diff side by side or inline (inline when the window is too narrow), as VS Code shows it. Compares against the uncommitted changes, the branch against main (committed or not), or one commit (`GET /v1/agents/{agentId}/changes`). n and p go between changes, j and k between files. Viewed folds a file until it changes, and All viewed ticks or unticks every file at once; dominusd keeps the marks (`PUT /v1/agents/{agentId}/changes/viewed`), and with Settings' Done until on changes reviewed (the default) the agent stays in Done until every file it changed is viewed. A note on a line is typed into the agent's terminal with the file and line, never while a prompt or question waits on it. The inspector gives way to the diff |
| New agent | 4 | A dialog over the Board. Images drop in or paste. No command preview |
| Approvals | 4 | The push review, with a commits checklist, the git command it will run, every file's diff stacked and foldable (side by side or inline, as Changes draws it) beside the file list, and a gate until every file is ticked Viewed, which it can be once it has been on screen to its end, or all at once with All viewed, scrolled through or not. Viewed folds it and is shared with the proposing agent's Changes marks (`PUT /v1/proposals/{proposalId}/viewed`), as the file is at the push's head. An open's commits are read against its base (the worktree's `<remote>/<base>`) as it is now, each time it's opened and when the window regains focus. Reject, Push and Go to session |
| Monitors | 5 | Running in a master-detail layout, plus PRs (with an attach sheet), Pipelines and Logs. Kinds, events, pipeline and branch states are not colour-coded |
| Tickets | 6 | Unassigned and Mine lanes, and a drawer per ticket. Each role shows Open when its agent exists, and otherwise a start button |
| Todo, Diagrams | 6 | |
| Settings | 6 | The same 16 sections plus a Desktop section, with search. No changed-dots |
| Palette (Ctrl K) | 6 | Search and run. No key hints |

## Testing approach

| Level | What it proves |
|---|---|
| Unit (`ghostty/`, node:test) | Action functions after the move: launch plans, the proposal argv, stop and restart, translating snake_case to camelCase. They run against a temporary run and state directory, as today's agentd tests do |
| Contract | dominusd's real responses validate against `openapi.yaml`, for every endpoint, on fixture state. The desktop's typed client is generated from the same file, so a contract change that breaks it fails `npm run typecheck` |
| Integration | dominusd on a temporary socket with a fake `approval.py`: concurrent approvals give one `202` and one `409 running`, and a killed approval leaves `running` and then fails safely. An event stream reconnect gets a full snapshot. dominusd stays up while a socket is open |
| End to end (desktop) | Playwright drives Electron against dominusd serving fixture state. It covers Board to Session, starting an agent, and approving a push with the seen-all gate |
| Regression | The existing TUI golden tests and tray tests pass unchanged through stage 6, and again after each client moves onto the API |
| Theme | The colours contract test checks every generated copy against `theme/verdigris.json` |

## Stages

```mermaid
flowchart LR
  S1[1 Contract + theme] --> S2[2 dominusd serves state]
  S2 --> S3[3 Core actions]
  S2 --> S4[4 Desktop: core loop]
  S3 --> S4
  S4 --> S5[5 Monitors]
  S4 --> S6[6 Tickets, Todo,<br/>Diagrams, Settings, palette]
  S3 --> S7[7 Tray onto the API]
  S5 --> S8[8 TUI onto the API]
  S6 --> S8
  S7 --> S8
```

1. **Contract and theme.**
   - Move `openapi.yaml` into the repo (`docs/api/openapi.yaml`) and add `sockets.api` to `contract.json`.
   - Add `theme/verdigris.json` and its generator, and switch the colours test to it.
   - Nothing changes on screen.
2. **dominusd serves state.**
   - agentd gains the socket server: health, snapshot and events.
   - An open socket keeps it alive, and the sandbox denies the socket.
   - `state.json` was still written, so the TUI and tray didn't notice. Once every client moved, it went: the watch's state lives in dominusd's memory.
3. **Core actions.**
   - Move the action code down into `backend/agents/` and serve the stage-3 endpoints.
   - The tray and TUI still call those functions directly.
   - Can run alongside stage 4, which builds against fixtures until this lands.
4. **Desktop, core loop: the first release.**
   - Add `desktop/` (Electron, node-pty and xterm.js), the generated API client, and the sidebar, Board, Session, New agent and Approvals.
   - Add an optional `install.sh` part that runs `npm install` in `desktop/` and adds a `.desktop` launcher.
5. **Monitors.** Add the monitor, PR and pipeline endpoints and the Monitors, PRs, Pipelines and Logs screens.
6. **The rest of the screens.** Tickets, Todo, Diagrams, Settings and the palette, with their endpoints. Can run alongside stage 5.
7. **Tray onto the API.** `ghostty/tray` becomes a client: its actions call dominusd instead of running scripts itself. Can start after stage 3.
8. **TUI onto the API, one screen at a time.**
   - Order: Hub board, Alt+A, Alt+M, Alt+J, then Settings.
   - When the last screen moved, `state.json` and the heartbeat file went, and the remaining runtime files became dominusd's private storage (`docs/architecture.md`).

## Open questions

| Question | Who decides |
|---|---|
| Which renderer framework for `desktop/`: React with Vite, or plain TS with lit-html? Electron and the API don't depend on the choice. | juff17, before stage 4 |
| ~~Is denying `api.sock` in the sandbox enough?~~ Decided: every call needs a token, minted at each start beside the socket (mode 0600); settling a proposal needs a scope minted tokens never get. | juff17 |
| Does the Pipelines screen's Run or Skip on a manual gate go through a `manual` proposal, as agents propose them today, or call the forge directly? The spec assumes a proposal, so one path runs jobs. | juff17, before stage 5 |
| Where does the Session's transcript come from: the JSONL transcript parsed by dominusd (`backend/agents/transcript.ts`), or `claude` itself? The spec assumes the JSONL. | Whoever builds stage 3 |
