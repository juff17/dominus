# Plan: dominusd as the one backend

**Owner:** juff17 · **Status:** Built through stage 9; 10 and 11 are design only · **Updated:** 2026-12-03

Follows `spec.md`, whose stages 1 to 6 are built. This plan finishes stage 3,
reshapes stages 7 and 8, and adds stages 9 to 11 for tokens, an MCP server and
remote clients.

## Where the code is today

- **Stage 3 is half done.** dominusd doesn't call shared action code. It runs
  the apps' own screen code with nothing drawn, then reads the result back:
  - `daemon/agents.ts` builds a fake hub (`actionsOf` with a recording
    `say`), then maps the note's colour to success (`resultOf`).
  - `daemon/proposals.ts`, `monitors.ts`, `tickets.ts` and `todos.ts` build
    the popups' state and effects with no-op `draw`/`quit` and read `s.note`.
  - `docs/architecture.md` puts `daemon/` above every layer, and
    `layers.test.mjs` gives it level 6.
- **Some actions exist twice.**

  | Action | First copy | Second copy |
  |---|---|---|
  | Answer a prompt | `hub/actions.ts` (with double-press guards) | `tray/permission.ts` (no guards) |
  | Approve | `tray/tray.ts` `actOnApproval` | `viewer/approvals/effects.ts` |
  | Start a background agent | `hub/actions.ts` `start` | `viewer/shared/background.ts` |

- **The tray has routes but doesn't use them.** `/v1/tray*` exist. The
  plasmoid runs `ghostty-hub tray <cmd>` through Plasma's executable engine and
  polls (`reply.js`). `/v1/tray/act` drops the `raise` field the widget needs.
- **Agents can reach the approve routes.** Monitors run outside the sandbox,
  and so do sessions you start yourself and agents with
  `sandbox.localSockets` on. `approval-guard.py` blocks `approval.py approve`
  but not `curl --unix-socket … /v1/proposals/x/approve`. The same holds for:
  - `POST /v1/agents/{id}/answer`;
  - `PATCH /v1/settings` with `approvals.push=auto`;
  - `PUT /v1/prompts/{id}`;
  - `POST /v1/tray/act` with approve verbs;
  - running a pipeline gate.

  This must be closed before merging (stage 9).
- **The spec has drifted from the code:**
  - transport: the spec says WebSocket, the code serves SSE;
  - routes: the spec says `/focus` and `/stop`, the code serves `/go` and
    `/close`;
  - processes: the spec says agentd grows into dominusd, but they are two
    processes, with dominusd following agentd.

## Stages, in build order

### 3b. A services layer (before 7 and 8)

- **What it adds:** `backend/services/` as a new layer 5. Apps move to 6, and
  `bin`/`daemon` to 7.
- **Imports:** services import `core`, `settings` and `agents`, never `tui`.
- **Results:** every function returns `{isOk, tone, message, code?, data?}`.
- **Actions that ask first** split into a pure `check`, which returns the
  question or why it refuses, and an `act`, which checks again. The client asks
  the question. The hub keeps a three-line adapter to its notes.
- **Slices, in order.** Each moves the code and its tests, repoints the app and
  dominusd at the new function, then deletes the old copy.
  1. Agents: answer, close, restart, restart all, start, stop a monitor, seen.
  2. Proposals: approve, reject, dismiss, approve always, the diff.
  3. The inbox (the tray's rows and their actions) and navigation.
  4. Diagram files, the keymap data and the snapshot helpers.
  5. Monitors, tickets and todos, each moving with its stage-8 screen.
     Tickets finished in the state audit: `services/tickets/service.ts`
     answers every action with a Result and keeps only the board's model;
     each client keeps its own screen.
- **Tests:**
  - `api.test.mjs` passes unchanged.
  - `layers.test.mjs` gains `services: 5` and "services never import `tui/`".
  - A ratchet test lets `daemon/` import only `core`, `settings`, `agents` and
    `services`. It starts from today's violations, which may only shrink.
  - `tray.test.ts` and `hub/actions.test.ts` move with their code.
- **Risks:**
  - The hub and the tray word the same action differently; pick one
    `text.json` key per action.
  - The answer guards only hold within one process until stage 8.

### 7. The tray onto the API (after 3b slices 1 to 3)

- `daemon/client.ts` moves to `core/api.ts`, and `tray/tray.ts` becomes its
  client:
  - snapshot is `GET /v1/tray`;
  - seen and act are the matching POSTs;
  - hub becomes a new local-only `POST /v1/layout/hub`.
- **Route fixes:**
  - `/v1/tray/act` returns `raise`;
  - `GET /v1/tray` is built from dominusd's state, cached once per publish;
  - review and edit open the popup detached and return straight away.
- **The plasmoid:**
  - Its QML doesn't change. It keeps polling, because Plasma's engine only
    returns output when the command exits.
  - The tray's polls, every 10 s or less, keep dominusd up; it exits after 60 s
    idle.
- **If dominusd won't start within 5 s,** the tray prints a snapshot with
  `stale` set and exits 0. `main.qml` already shows that.
- **Tests:**
  - `tray.test.ts` runs against a fake server on a temporary socket.
  - `widget.test.mjs` doesn't change.
  - `api.test.mjs` covers every tray action.

### 8. The TUI onto the API, one screen at a time

- **8a, hub board and rail:** `core/api.ts` gains an `events()` follower with
  backoff, and the board's keys call the API. When the API is down the board
  keeps its last snapshot and says so.
- **8b, Alt+A approvals:** acts through `?wait=true` and reads diffs from the
  API, and since the state audit the proposals themselves, whole, from
  `GET /v1/proposal-records`.
- **8c, Alt+M:** PRs, pipelines and log sources come from the API, so one forge
  cache serves every client. The forge code moves into `services/monitors/`.
- **8d, Alt+J:** Jira code moves into `services/tickets/`.
- **8e, Todo, New agent and Diagrams:** the todo store, hand-off and filing
  move into `services/todos/`.
- **8f, Settings:** writes go through `PATCH /v1/settings`. Reads stay on the
  file, because the shell, the hooks and the widget read it.
- **8g:** `state.json` and `tray.json` become dominusd's own. `settings.json`,
  `approvals/` and `notes/` can't, because the Python skills and hooks write
  them.
- **Stays local:** peek, overlays, the backdrop, pictures, tmux layout, the
  `$EDITOR` hand-off and Ghostty focus.

### 9. Tokens and scopes (can start now; before merging, and before 10 and 11)

- **Scopes:** every route declares one in `route()`, and openapi carries it as
  `x-scope`:

  | Scope | Covers |
  |---|---|
  | `read` | everything that only reads |
  | `act` | stopping and changing things, except below |
  | `spawn` | starting or restarting an agent, a monitor or a todo filer (added in the state audit: each runs Claude, a monitor unsandboxed) |
  | `approve` | approve, reject and dismiss a proposal; answer a prompt; tray act's approve verbs; running a gate |
  | `admin` | settings, prompts, the keymap |
  | `local` | terminal argv, `go`, layout |
  | `terminal` | a live terminal |

- **The user's token:** `$XDG_RUNTIME_DIR/agent-hub/api.token`, mode 0600, with
  every scope. It goes on the sandbox's deny lists. The TUI, the tray and the
  desktop send it as a bearer token.
- **The guard:** `approval-guard.py` also denies Bash commands that touch
  `api.sock` or `api.token`.
- **Tests:**
  - `openapi.mjs` requires `x-scope` on every operation.
  - A table-driven `api.test.mjs` calls every route with no token (401), with
    an agent token (403 on `approve`, `admin`, `local` and `terminal`), and
    with the user's token.

### 10. An MCP server (design)

Replaced by `.claude/docs/specs/dominus-mcp/spec.md`, which is built.

- **What it is:** `backend/mcp/`, a stdio server listed in the dominus
  plugin's `.mcp.json`. It uses an agent token: `read` plus a safe part of
  `act`.
- **Tools:**
  - read: agents, monitors, transcripts (paged), proposal summaries, PRs,
    pipelines, tickets, todos, settings;
  - act: todos, dismissing its own note, refreshing.
- **Left out:**
  - starting agents or monitors, because monitors run unsandboxed with your
    forge login;
  - answering, approving, settings, prompts, gates, terminals and `go`.
- **"Never approves" is enforced three ways:**
  1. dominusd refuses the agent token on `approve` and `admin` routes.
  2. The tool list is an allowlist of operationIds, and a contract test fails
     if one isn't `read` or `act`.
  3. No route mints a token with more scopes than the caller's own.

### 11. Remote clients (design only)

- **Transport:**
  - The socket stays the local door.
  - A separate `dominus-gateway` handles TLS and WebSockets and forwards
    requests with a device token. dominusd checks the scopes.
  - Tailscale first, a relay later.
- **Pairing:**
  - A QR code holds the host, the certificate fingerprint and a one-time code
    that lasts 5 minutes.
  - The paired device gets a device token. Devices can be revoked in
    Settings.
- **`local` routes** are marked `x-local-only`, and the gateway refuses them.
- **Terminal stream:** `GET /v1/agents/{id}/terminal/stream` as a WebSocket.
  `ptybridge.py` moves into `backend/core/`. There is a view-only mode.
- **Payload size:**
  - ETag/304 on the snapshot and the tray;
  - gzip at the gateway;
  - a slimmer events stream;
  - cursor paging on proposals;
  - per-file diffs.

## Changes to spec.md

- Stage 3 moves the code into `services/` (3b), not `agents/`.
- The API table changes to SSE, `/go` and `/close`.
- The goal of private storage covers only `state.json` and `tray.json`.
- Stages 9 to 11 are added. The non-goal "no phone client" lifts only once
  stage 11 is approved.

## Open questions

1. ~~Should the new layer be `services/`, or go inside `agents/`?~~ `services/`.
2. ~~Should agentd and dominusd stay two processes, or merge into one?~~ Merged: the agent watch runs inside dominusd.
3. ~~Should every caller need a token, the desktop app included?~~ Every caller.
4. Should a paired phone approve by default? Should it ever get a live
   terminal?
5. MCP: may an agent read other agents' transcripts and proposals, or only its
   own? Reading others' is a way for injected instructions to spread.
6. Remote access: Tailscale only, our own TLS listener, or a relay?
7. Write the WebSocket and MCP framing by hand, or allow `ghostty/` its first
   runtime dependency?
8. ~~When dominusd is down, should the TUI fall back to `state.json`?~~ No: it
   keeps the last snapshot and says dominusd is down. `state.json` is gone.
9. Containers: none. dominusd supervises host processes (`/proc`, tmux
   sockets, `claude`), so Docker would isolate nothing; see the note in
   `docs/architecture.md`.
