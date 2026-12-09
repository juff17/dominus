# Spec: Dominus MCP server

**Owner:** juff17 · **Status:** Built (stages 1 to 7) · **Updated:** 2026-12-05
**Contract:** [openapi.yaml](openapi.yaml) (additions to `docs/api/openapi.yaml`)
**Replaces:** stage 10 of `.claude/docs/specs/desktop-app/backend-plan.md`, which sketched a read-mostly MCP server

## What we are building

Agents reach Dominus today through Python scripts in `hub-plugin/`. A skill proposes an action with its own `approval.py propose`, writes a tray note with `notify.sh`, and adds todos with `ghostty-todo`. Each of these writes a JSON file that dominusd picks up. dominusd then runs that skill's `approval.py approve` when the user approves.

We are building three things:

1. **`dominus-mcp`**: a stdio MCP server in the dominus plugin. It is the only way an agent reaches Dominus. Through it an agent reads state, proposes actions, writes notes and manages todos. It uses a token that can never approve.
2. **Proposals in dominusd**: creating and settling every proposal kind moves into `backend/services/proposals/` in TypeScript. dominusd becomes the only writer of proposal and note files.
3. **No Python in the plugin**: the watchers, the two PreToolUse hooks and the log helpers are ported to TypeScript. `hub-plugin/lib/py/` and every `scripts/*.py` are deleted.

## Goals

- Agents use typed MCP tools, not script paths, for everything they ask of Dominus.
- An agent approves only what you let it. Settings > Approvals gives each kind a new policy, `agent`, which lets the proposing agent approve its own proposals of that kind. It is off for every kind until you turn it on, and only you can: agents still can't change settings, answer, or start anything. dominusd, the token's scopes and the MCP tool allowlist each enforce it.
- An agent sees and changes only its own proposals and notes.
- One language and one copy of every rule: proposals, notes, forge calls and watchers share `backend/services/`.
- Sandboxed agents no longer need write access to the run directory. Today `sandbox.json` doesn't grant it, so `approval.py propose` and `notify.sh` can fail inside the sandbox.

## Non-goals

- **Pushing events into a conversation through MCP.** The watchers stay long-running commands under Claude Code's Monitor tool, because an MCP tool call answers once. They become TypeScript commands, not MCP tools.
- **Transcripts in the MCP.** An agent's own transcript is already its context, and reading another agent's is how injected instructions spread.
- **Starting agents or monitors, answering prompts, approving anything but its own proposals of an `agent` kind, settings writes, prompt files, gates, terminals and `go`.** None get MCP tools.
- **`desktop/src/main/ptybridge.py`.** It isn't agent-facing. Stage 11 of the backend plan moves it.
- **An MCP SDK.** The protocol is written by hand, so `ghostty/` keeps no runtime dependencies and no build step.
- **Remote MCP (HTTP transport).** stdio only. Stage 11's gateway can add it later without changing the tools.

## Context and scale

- **Brownfield.** dominusd (`backend/daemon/`) serves the API on `$XDG_RUNTIME_DIR/agent-hub/api.sock`. It has scoped tokens (`daemon/auth.ts`), idempotency keys and `?wait=true`. Proposals and notes are files in the run directory, read every second.
- **The Python being replaced** is about 5,000 lines:
  - the watchers `watch_pr.py` (718 lines), `watch_pipeline.py` (387) and `watch_logs.py` (557);
  - three `approval.py` files (624 lines together);
  - `agent_hub/` (about 1,500 lines);
  - the hooks `approval-guard.py` (706) and `ticket-guard.py` (268);
  - `change_markers.py` and `discover_link.py`.
- **TypeScript that already exists** and gets reused: the forge reads in `services/monitors/` (PRs, pipelines, gh/glab), `services/todos/`, the proposal readers in `agents/proposals.ts`, and `runGroup`'s process-group timeout.
- **Scale:**
  - one user on one machine;
  - 20 to 30 agents, each with its own `dominus-mcp` process;
  - about 10 proposals at a time.
  - Each MCP call is one request on a local socket, so load doesn't constrain the design.
- **Runtime:** type-stripped TypeScript on Node 26 through the `ghostty/bin` shims. System Node 22 can't run it. Hooks now start Node on every tool call, so stage 6 measures that.

## Glossary

| Term | Meaning | _Avoid_ |
|---|---|---|
| **dominus-mcp** | The stdio MCP server Claude Code starts for each session from the dominus plugin | Dominus MCP tool server |
| **Caller** | The agent a `dominus-mcp` serves, identified by its Claude Code process's pid | client (a client is the TUI, the tray or the desktop app) |
| **Caller-bound token** | `mcp.token`. It holds `read`, `act` and `propose`, and every request made with it must name a caller | agent token |
| **`propose` scope** | Creating a proposal or a note, and withdrawing one's own | |
| **Proposal** | An action an agent asks the user to approve, stored as one file in `approvals/` | approval (in code), request |
| **Kind** | What a proposal does: `reply`, `push`, `retry`, `manual`, `deploy`, `move`, `comment`, `jira` | type |
| **Policy** | Settings > Approvals for a kind: `ask`, `agent`, `auto` or `off` | mode |
| **Self-approval** | The proposing agent approves its own proposal, allowed only for a kind whose policy is `agent`. Recorded as `approved_by: agent` | auto-approve (that's `auto`) |
| **Hand-back** | A proposal approved but done by its session (`move`, or a `push` with commits left out), with status `handed` | |
| **Withdraw** | The proposing agent removes its own proposal. Nothing is sent | dismiss (that's the user's) |
| **Note** | A "needs you" row in the Agents tray, one file in `notes/` | notification |
| **Watcher** | A long-running command an agent runs under Monitor: `dominus-watch-pr`, `-pipeline`, `-logs` | monitor (that's the running task) |

## Architecture

```mermaid
flowchart LR
  subgraph Session[Claude Code session]
    A[Agent]
    W[Watchers<br/>under Monitor]
    H[PreToolUse hooks]
  end
  M[dominus-mcp<br/>backend/mcp, stdio]
  subgraph D[dominusd]
    R[API routes]
    S[services/proposals<br/>services/notes]
  end
  F[(approvals/, notes/)]
  G[gh, glab, git]
  U[TUI, tray, desktop]

  A -- MCP tools --> M
  M -- HTTP on api.sock<br/>mcp.token + Dominus-Caller --> R
  U -- api.token --> R
  R --> S
  S --> F
  S -- on approve --> G
  W -- read --> F
  W -- notes --> S
  W -- read-only forge calls --> G
```

- **dominus-mcp.**
  - It is `backend/mcp/`, a new app-level layer beside `daemon/`.
  - The dominus plugin lists it in its `plugin.json` `mcpServers` as `${HOME}/.local/share/dominus/backend/bin/dominus-mcp`. It lives in `ghostty/` rather than the plugin folder, because the plugin's cached copy can't import `ghostty/`. The hooks already call `ghostty/bin` this way.
  - It speaks JSON-RPC 2.0 over stdio, handling `initialize`, `ping`, `tools/list` and `tools/call` and nothing more.
  - It finds its caller from its parent process (Claude Code) and sends that pid as `Dominus-Caller` on every request.
  - It reads `mcp.token` for each call, so it survives a dominusd restart. It starts dominusd through `core/api.ts`'s `ensureApi`.
- **The token.**
  - dominusd writes `mcp.token` beside `api.token` at each start, mode 0600.
  - The sandbox denies reading it, and `approval-guard` denies commands that name it.
  - MCP servers run outside the Bash sandbox, so `dominus-mcp` can read it.
- **Caller check.** For a caller-bound token, dominusd resolves the pid against the agents it tracks (`/proc`, the same table the Board draws from). An unknown pid is `403 unknown-caller`. Reads of proposals, notes and the snapshot are filtered to the caller's session, and another agent's proposal or note is a `404`.
- **Watchers.**
  - They are TypeScript commands in `ghostty/bin/`. Their `[tag]` lines are byte for byte what the Python printed, so skills and the Monitors view don't change.
  - Like every monitor, they run outside the sandbox. They read proposal files to tell `[approval]` outcomes, and they write notes through `services/notes`, the same code `POST /v1/notes` runs.
- **Hooks.** `approval-guard` and `ticket-guard` become TypeScript in `hub-plugin/hooks/`, run through the shim. Their rules are unchanged, plus denying `mcp.token`.

## API

Full contract: [openapi.yaml](openapi.yaml). Merged into `docs/api/openapi.yaml` in stage 1.

| Endpoint | Purpose | New / changed |
|---|---|---|
| `POST /v1/proposals` | Propose an action of any kind. dominusd gathers what it will run and applies the policy | New (`propose`) |
| `POST /v1/proposals/{proposalId}/withdraw` | The proposing agent removes its own proposal, or takes a hand-back | New (`propose`) |
| `POST /v1/proposals/{proposalId}/self-approve` | The proposing agent approves its own proposal, if the kind's policy is `agent` | New (`propose`) |
| `POST /v1/notes` | A tray note for the calling agent | New (`propose`) |
| `DELETE /v1/notes/{noteId}` | Own notes only, for a caller-bound token | Changed |
| `GET /v1/proposals`, `GET /v1/proposals/{proposalId}`, `GET /v1/snapshot` | Own proposals and notes only, for a caller-bound token | Changed |
| `POST /v1/proposals/{proposalId}/approve` | Same contract. dominusd runs the kind's action itself | Changed (behaviour) |

Choices a reader might question:

- **One `POST /v1/proposals` with a `kind` discriminator.** Every kind shares the store, the replacement rule, the policy and the caller check. The MCP splits it into one tool per kind, because models fill a flat schema more reliably than a `oneOf`.
- **No route for waiting on a proposal.** `wait_for_proposal` polls `GET /v1/proposals/{proposalId}` every 2 s inside `dominus-mcp`. That adds about one request per second per waiting agent, which is negligible here.
- **Withdraw is not dismiss.** `DELETE /v1/proposals/{proposalId}` stays the user's (`approve` scope). An agent withdraws only its own.
- **A new `propose` scope rather than `act`.** A proposal makes nothing happen without the user, but it does put words in front of them. Keeping it separate lets a future token read and act without proposing.

## Data

Nothing new on disk except `mcp.token`, which is added to `contract.json` `files` (run directory). Proposal files keep their shape, with two changes:

| Field | Change |
|---|---|
| `script` | No longer written. A file that still has one and no kind dominusd knows fails on approve with "proposed by an older version" |
| `claude_session`, `pane`, `tmux` | Filled in by dominusd from the caller's agent record, no longer from the proposer's environment |
| `withdrawn` | No field. A withdrawn proposal's file is deleted, as a dismissed one's is |

Note files keep `title`, `message`, `at`, `session`, `pane` and `tmux`. dominusd fills the last three.

The proposal lifecycle gains `withdraw`:

```mermaid
stateDiagram-v2
  [*] --> pending: POST /v1/proposals
  pending --> done: approved (or policy auto), and the action succeeds
  pending --> failed: approved, and it fails or is cut off
  failed --> done: approved again, and it succeeds
  failed --> failed: approved again, and it fails
  pending --> rejected: the user rejects it
  pending --> handed: approved, and the kind is done by its session (move, a trimmed push)
  pending --> [*]: dismissed by the user, withdrawn by its agent, or replaced
  failed --> [*]: dismissed, withdrawn or replaced
  handed --> [*]: withdrawn by its agent once done, or dismissed
  done --> [*]
  rejected --> [*]
```

A proposal can't be withdrawn or replaced while an approval of it runs (`409 running`). A crash mid-approval leaves the `running` marker, and the next approval fails it as cut off, as today.

## Flows

### Propose a reply, and the user approves it

```mermaid
sequenceDiagram
  participant A as Agent
  participant M as dominus-mcp
  participant S as dominusd
  participant F as Forge
  participant U as User (tray, Alt+A, desktop)
  A->>M: propose_reply(prUrl, threadId, body)
  M->>S: POST /v1/proposals {kind: reply} + Dominus-Caller
  alt caller unknown
    S-->>M: 403 unknown-caller
  else kind off, bad field, or comment unreadable
    S-->>M: 422
  else older one being approved
    S-->>M: 409 running
  else
    S->>F: read the comment the reply answers
    S->>S: write approvals/<id>.json, replacing an older one
    S-->>M: 201 {id, policy}
    M-->>A: proposed, waiting in Alt+A and the tray
    U->>S: POST /v1/proposals/{id}/approve
    S->>F: post the reply (deadline 180 s)
    S->>S: status done or failed, result saved
  end
  A->>M: wait_for_proposal(id) or the watcher's [approval] event
  M->>S: GET /v1/proposals/{id} every 2 s
  S-->>M: done, with the result
```

### Caller check on every caller-bound request

```mermaid
flowchart TD
  R[Request] --> T{Token}
  T -- api.token --> OK[Handle, unfiltered]
  T -- unknown --> E401[401]
  T -- mcp.token --> Sc{Route's scope in read, act, propose?}
  Sc -- no --> E403[403 forbidden]
  Sc -- yes --> H{Dominus-Caller pid is a tracked agent?}
  H -- no --> E403b[403 unknown-caller]
  H -- yes --> O{Touches a proposal or note?}
  O -- no --> OK2[Handle]
  O -- yes --> Own{Its session is the caller's?}
  Own -- yes --> OK2
  Own -- no --> E404[404, or left out of a list]
```

### Approve-time rules carried over from approval.py

- Approving runs exactly what the file holds. The reply text or comment may be edited, and commits may be dropped from a push.
- One approval runs at a time per proposal, guarded by a lock plus the `running` marker. Every git or gh child runs in a process group that the 180 s deadline stops whole.
- A step that sends something doesn't start with under 90 s left, so nothing goes out after the tray says it stopped.
- `deploy`, and a manual job named or staged for deploy, release or prod, always ask: Settings offers neither `agent` nor `auto` for them, and dominusd refuses self-approval of them whatever the setting says.
- A push uses `--force-with-lease` against the lease recorded at propose time.

## MCP tools

One allowlist in `backend/mcp/tools.ts`. Each tool names the operationId it calls, and a contract test fails if any of those operations needs a scope other than `read`, `act` or `propose`.

| Group | Tools | Calls |
|---|---|---|
| Read | `list_agents`, `list_monitors`, `list_prs`, `list_pipelines`, `list_tickets`, `list_todos`, `get_settings` | The existing GET routes |
| Proposals | `propose_reply`, `propose_push`, `propose_retry`, `propose_manual`, `propose_deploy`, `propose_move`, `propose_comment`, `propose_general_comment`, `propose_jira` | `POST /v1/proposals` |
| | `list_my_proposals`, `get_proposal`, `wait_for_proposal` (up to 600 s), `withdraw_proposal`, `approve_my_proposal` | `GET`, `POST .../withdraw`, `POST .../self-approve` |
| Notes | `add_note`, `dismiss_note` | `POST /v1/notes`, `DELETE /v1/notes/{noteId}` |
| Todos | `add_todo`, `edit_todo`, `finish_todo` | The existing todo routes |
| Forge | `refresh_prs` | `POST /v1/prs/refresh` |
| Logs | `log_change_markers`, `kibana_discover_link` | No route. They run in `dominus-mcp` (git diff, the Kibana URL). The API key is read from the environment and never returned |

`ghostty-todo` stays for the user's own shell. The todo skill switches to the MCP tools.

## Testing approach

| Level | What it proves |
|---|---|
| Unit | Each kind's propose validation and its approve plan, run against a fake forge and git runner. The policy table. The replacement rule. Deadline and lease handling. The caller filter |
| Parity (before any Python is deleted) | Run the Python and TypeScript side by side on recorded forge fixtures. Proposal files must match field for field, ignoring `script`, `id` and `at`. Watcher `[tag]` lines must match byte for byte. Hooks must give the same decision for a table of commands |
| Contract | dominusd's responses validate against `docs/api/openapi.yaml`. Every MCP tool's operation is `read`, `act` or `propose`. `tools/list` matches the allowlist |
| Integration | dominusd on a temporary socket. A caller-bound token gets 403 on every `approve`, `admin`, `spawn`, `local` and `terminal` route, 403 `unknown-caller` without a tracked pid, and 404 for another agent's proposal. Propose, approve, done. A killed approval fails as cut off. Two proposes of the same thing during an approval give `409 running` |
| MCP framing | `dominus-mcp` over a pipe: `initialize`, `tools/list`, a call, a malformed line (JSON-RPC error, server keeps running), and dominusd down (a tool error saying so, not a crash) |
| Hooks | p95 start-to-decision under 150 ms on the shim's Node 26. Measured, and reported if over |
| End to end (by hand) | A sandboxed hub agent with the plugin proposes a reply. It appears in the tray, is approved there and posts |

## Stages

```mermaid
flowchart LR
  S1[1 Scope, token, caller check] --> S2[2 Proposals in TS]
  S1 --> S3[3 Notes route]
  S1 --> S4[4 dominus-mcp]
  S2 --> S5[5 Skills use the MCP]
  S3 --> S5
  S4 --> S5
  S3 --> S6[6 Watchers and hooks in TS]
  S5 --> S7[7 Delete the Python]
  S6 --> S7
```

1. **Scope, token and caller check.**
   - Add the `propose` scope and `mcp.token` (minted at each start, mode 0600, in `contract.json`).
   - Add the `Dominus-Caller` resolution and the own-only filter on proposals, notes and the snapshot.
   - Add `mcp.token` to the sandbox deny list and to `approval-guard.py`.
   - Merge `openapi.yaml` into `docs/api/openapi.yaml`.
2. **Proposals in TypeScript.**
   - `services/proposals/` gets the store, the lock, the deadline and the policy, plus each of the eight kinds' propose and approve.
   - Add `POST /v1/proposals`, `.../withdraw` and `.../self-approve`, and the `agent` policy in Settings > Approvals. The approve route runs the TypeScript kinds.
   - A proposal with a `script` still runs through `runApproval` until stage 7, so Python skills keep working meanwhile.
   - Parity tests against the Python.
3. **Notes.** `services/notes` and `POST /v1/notes`, plus the own-only `DELETE`. Can run alongside stage 2.
4. **dominus-mcp.**
   - Add `backend/mcp/` (framing, caller discovery, the tool allowlist, every tool) and the `ghostty/bin` shim.
   - Add the server to the plugin's `plugin.json` (`mcpServers`), and allow `mcp__plugin_dominus_dominus__*` in `sandbox.json`.
   - Builds against a fake dominusd until stages 2 and 3 land.
5. **Skills use the MCP.** Rewrite the SKILL.md files of pr-babysit, review, test, todo, log-watcher and pipeline-watch to call the tools. `notify.sh` and every `approval.py propose` call go.
6. **Watchers and hooks in TypeScript.**
   - `dominus-watch-pr`, `-pipeline` and `-logs` use `services/monitors` and `services/notes`, with `[tag]` parity.
   - `approval-guard` and `ticket-guard` move to TypeScript, with the latency check.
   - Can run alongside stages 2 to 5 once stage 3 lands.
7. **Delete the Python.**
   - Delete `hub-plugin/lib/py/`, every `skills/*/scripts/*.py`, `notify.sh`, `hub-plugin/tests/*.py`, `runApproval`, `trustedScript` and the `approval.py approve` guard rule.
   - Update `docs/architecture.md` and `docs/ghostty.md`, and mark backend-plan stage 10 as replaced by this spec.

## Open questions

| Question | Who decides |
|---|---|
| Does Claude Code give an MCP server its session id (`CLAUDE_CODE_SESSION_ID`), or is the parent pid the only handle? The pid works either way. The session id would let a session survive Claude Code re-execing itself | Whoever builds stage 1 |
| `mcp.token` holds all of `act`, so anything that steals it could close another agent's tab, although the MCP's allowlist never calls those routes. Should dominusd hold caller-bound tokens to an allowlist of `act` routes instead? | juff17, before stage 1 |
| `list_agents` shows every agent's name, lane and folder. Is that fine, or should it also be own-only? Transcripts and proposals already are | juff17, before stage 4 |
| Which kinds should Settings offer `agent` for? `retry` and `comment` are low-stakes; `push` and `reply` go out under your name. Should a self-approval also leave a tray note so you see it happened? | juff17, before stage 2 |
| Does anything other than the agent parse the watchers' `[tag]` lines (the Monitors view, tests)? Parity covers it either way, but a reader would let the format change later | Whoever builds stage 6 |
