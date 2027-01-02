# Fuzzing

A fuzzer sends the real code large amounts of random and broken input, and watches for crashes, hangs, leaks and rules that don't hold. Nothing is fuzzed on a commit, a PR, a merge or a release. For an exact rule on small input, such as "what is saved reads back the same", write a [property-based test](../README.md#property-based-tests) instead.

| When | How much | Where |
|---|---|---|
| Every night | 10 minutes for each fuzzer | [`nightly.yml`](../.github/workflows/nightly.yml) on main, with the other [nightly tests](../README.md#nightly-tests) |
| By hand | the fuzzers you name, with the number of cases you give | the same workflow: Actions › nightly › Run workflow, or `gh workflow run nightly.yml -f tests=fuzz-forge -f cases=100000` |
| On your machine | a minute, or what you ask for | `npm run fuzz -- <fuzzer>` |

## Run one

```bash
npm run fuzz -- forge                  # a minute
npm run fuzz -- forge --cases=100000   # as many as a run by hand
npm run fuzz -- forge --seed=7 --at=42 # one case again, as a failure prints it
```

It exits 1 on a failure, or when it ran fewer cases than you asked for. The `api` fuzzer needs [uv](https://docs.astral.sh/uv) and, once per checkout, `npm run setup:fuzz`. A case there is one request.

Fix what a fuzzer finds, and pin it with a normal test that has fixed input, beside the code. `./test.sh fuzz` checks the fuzzers themselves: it takes a line out of the real code and expects the fuzzer to notice. It runs every night as `fuzz-gaps`, not with the other suites.

## What takes outside input

Each place that takes input Dominus doesn't control, with the fuzzer in [`tests/fuzz`](../tests/fuzz) that covers it, or why none does. A contract test fails when a command, a hook or a fuzzer is missing here.

| Surface | Fuzzer | What it checks, or why there is none |
|---|---|---|
| dominusd's API | `api` | Every operation in the spec, with four kinds of token: no `5xx`, no token in an answer, no route a token may not call, and answers as the spec says |
| The MCP server's tools and its port | `mcp` | Every tool, over HTTP too: answers are JSON-RPC, arguments a tool doesn't have are refused, and no route is called that a session's token may not |
| The approval guard, `approval-guard.ts`, run by `dominus-hook` | `guard` | Commands it allows run in bash, and none reads a token or changes Settings. The file tools are refused on protected files |
| The ticket guard, `ticket-guard.ts` | `hooks` | A ticket session never moves, edits or comments on its ticket, however the call is wrapped |
| Antigravity's guard, `tool-guard.ts` | `hooks` | The same protected files, through its own tool names |
| `fetch-before-worktree.sh` | `hooks` | A repo's own git config runs no program |
| `dominus-logs-gate`, `dominus-logs-context`, `dominus-session-hook`, `dominus-turn` | `hooks` | A logs session gets only its own tools, and a session is written only under its own process |
| PRs, pipelines, checks, comments and links from GitHub and GitLab, and git's diffs | `forge` | Answers broken in every place give known states, one-line events, and projects that stay inside their API path |
| Tickets, boards, fields and documents from Jira | `tickets` | Links are web links, and a fact line for an agent is one line |
| Docker's and kubectl's output, log lines, searches and places | `logs` | A log line can't close its fence, a place can't be read as a flag, and a secret never shows in a command's output |
| Transcripts of Claude Code and Antigravity | `transcripts` | Agents and monitors get known states, and nothing changes for the whole process |
| Files agents can write: approvals, notes, sessions, jobs, drafts, flags, todos, diagrams, Settings | `transcripts` | A broken file is skipped or read as empty, and never stops the snapshot |
| `dominus`, `dominus-todo`, `dominus-env`, `dominus-watch-pr`, `dominus-watch-logs` | `commands` | Any arguments end with a known exit code, and a listing changes nothing |
| `dominus-attach`, `dominus-term` | `commands` | An id is never run as shell or used to write elsewhere |
| The desktop app's IPC, permissions and navigation | `ipc` | Every channel `main.ts` has: no throw that stops the app, only absolute paths and web links reach the desktop, and only the microphone is allowed |
| Comments, descriptions, diffs, code and references the app shows | `render` | No crash or freeze, and every link shown is a web link |
| The updater: `latest.json`, the changelog, release tarballs, and `install/get.sh` | `update` | Nothing is written outside the versions folder, and a download with a wrong checksum never runs |
| `install.sh` and its walkthrough | `update` | Its parsers only. The rest asks the person at the keyboard and runs `npm`, `apt` and `claude`, which `tests/contract/install.test.mjs` covers with fakes |
| `dominusd`, `dominus-mcp`, `dominus-claude-start`, `dominus-lib.sh` | none | They take no input: they find Node and start a program that is fuzzed above |
| `dominus-mcp-headers` | none | It reads only what dominusd answers it, which `api` holds to the spec |
| Diagrams an agent draws, `plugins/diagram-pane` | none | Mermaid and Chromium parse them, in a sandboxed window that can't load anything and has no calls to the app. `register.test.tsx` covers the refusals. An outline is parsed by `hooks/layout/spec.ts`, which `tests/contract/diagram-layout.test.mjs` covers |
| What a terminal shows, `ptybridge.py` and xterm.js | none | The bridge copies bytes both ways and never reads them, and xterm.js is a library that parses what any program prints |
| Dictated audio | none | It's the user's own microphone, handed as numbers to a speech model in a process of its own |
| Settings and tokens the user types | `api` | They come in through the API |
