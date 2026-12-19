# Constraints

Rules the code depends on that it can't show by itself. Each one is easy to break by tidying a line that looks removable. Files are named so you can find the code a rule applies to.

## Secrets and tokens

- `backend/services/tickets/jira.ts`, `backend/services/proposals/jira.ts`: the Jira token goes only in a request header. It is never logged, thrown, returned or spread into log fields.
- `backend/services/tickets/jira.ts`: Jira calls use `redirect: 'manual'`, because following a redirect would send the token to another host and turn a POST into a GET.
- `backend/services/proposals/jira.ts`: comments go only to ticket links on the hub's own site, because the token may only ever be sent there.
- `backend/mcp/logs.ts`: KIBANA_API_KEY goes only to an https Kibana, redirects fail, and the request is never returned or logged.
- `backend/settings/env.ts`, `backend/daemon/tickets.ts`, `install/walkthrough/`: tracker credentials live only in .env (written 0600), never in settings.json, install.json, argv or a log. The API and UI show the site, email and token kind, and only whether a token is set: the token is write-only.
- `backend/settings/environments.ts`, `backend/daemon/environments.ts`: a test environment's secrets live in the keyring, or in a 0600 file when there is none. They are write-only: the API never returns one, and turning a secret back into a plain value needs a new value. `environments.json` sits in `~/.config/dominus`, which the sandbox can't write, because changing a URL there would send a password elsewhere.
- `backend/agents/test-env.ts`, `backend/agents/launch.ts`: a tester's settings and prompt carry only the folder its values are in, never a value, because other programs can read the command line. The folder is under the runtime dir, 0700, and goes once its agent is no longer listed.
- `backend/core/redact.ts`, `backend/bin/lib/env-cli.ts`: text is held back only while it could still become a secret, so one split across writes is caught and a prompt or log line isn't delayed. Output is handled as latin1, so bytes that aren't text pass unchanged.
- `backend/services/tickets/service.ts`: picking an environment turns the sandbox off for that tester, because the sandbox can't read the values. It never overrides Settings › General › Sandbox set to every agent: that start is refused.
- `install/walkthrough/logins.ts`: the gh and glab check reads only exit codes (`gh auth status` prints a masked token), and only tests whether GH_TOKEN, GITHUB_TOKEN and GITLAB_TOKEN are set.
- `backend/bin/lib/core.sh`: the .env made from .env.example is created 0600, because it will hold keys.
- `backend/core/token.ts`: errors reading api.token log only its path and the reason, never the token.
- `backend/core/forge.ts`: forge calls never read a token. gh and glab use their own login.
- `backend/daemon/auth.ts`: api.token and mcp.token stay in the sandbox's read-deny list, and the approval guard keeps denying commands that name them or the socket. Agents must never hold the user's token.
- `backend/daemon/mcp-sessions.ts`, `backend/mcp/http.ts`: mcp.token never crosses the MCP port, because it can act as any session. A session's own token names its process and that process's start time, sealed with a secret each dominusd makes, so it can't name another session or outlive its own. dominusd gives one out only while it holds the port, so no other program on that port is sent one.
- `backend/mcp/http.ts`: a request with an Origin, or a Host that isn't this machine, is refused, so no web page can reach the MCP server.
- `backend/agents/locate.ts`: execFile's error message stays out of the log when stderr is empty, because that message is the whole command, prompt included.

## Git and argv

- `backend/services/diff.ts`, `backend/services/changes.ts`: refs from a request or a proposal file go after `--end-of-options`, because a ref starting with `-` would be read as an option such as `--output=<file>`.
- `backend/daemon/changes.ts`, `backend/daemon/proposals.ts`: a requested base or commit id is checked so git can't read it as an option or a range.
- `backend/services/changes.ts`, `backend/daemon/changes.ts`: git on an agent's worktree runs with hooks off and every repo or worktree filter blanked, so the agent's config can't run code in dominusd.
- `backend/services/diff.ts`: diffs of a proposal's worktree turn off fsmonitor and textconv, because the agent controls that repo's config.
- `backend/services/proposals/forge.ts`: approval-time git runs outside the sandbox, so fsmonitor, hooks such as pre-push, and `ext::` transports stay disabled.
- `backend/agents/worktree.ts`: the fetch and `remote set-head` before a new worktree run in the user's checkout with fsmonitor, hooks, `ext::` and a custom upload-pack disabled, and the new branch is made with `--no-track` so a bare `git push` can't go to the default branch.
- `plugins/dominus/hooks/fetch-before-worktree.sh`: the fetch runs outside the sandbox in a repo the agent can write, so it disables everything repo config can launch (fsmonitor, hooks, `ext::`, a custom upload-pack).
- `backend/services/diff.ts`: read-only git runs with `GIT_OPTIONAL_LOCKS=0`, so it never takes the index lock and fails an agent's commit running at the same time.
- `backend/services/monitors/checkout.ts`: the clone finder only reads config files and folder listings. It never runs git in a clone it finds.
- `backend/services/proposals/babysit.ts`: remotes are accepted only as plain names, commits only as shas and job ids only in their own form, so nothing an agent writes reaches git's argv or an API path as an option.
- `backend/services/proposals/babysit.ts`: the approved push sends the proposed sha with the lease and pins tags and submodules off, so it pushes exactly the commits shown.
- `backend/services/proposals/babysit.ts`: LFS objects are pushed before the branch, because SAFE_GIT disables the pre-push hook that would upload them.
- `backend/services/changes.ts`, `backend/daemon/changes.ts`: a file's diff and its Viewed mark are served only for a path the base already lists.
- `backend/mcp/logs.ts`: `git diff` gets explicit options, so the user's diff config (noprefix, mnemonicPrefix, relative, color, external tools) can't change what the parser reads.

## Files agents can write

Sandboxed agents can write the cache and state folders, and dominusd runs outside the sandbox. Anything read or written there is treated as hostile.

- `backend/core/log.ts`, `backend/bin/lib/log.sh`, `plugins/dominus/lib/ts/log.ts`: loggers open only a plain file, never through a link, with O_NONBLOCK, so a planted link or FIFO can't redirect or hang them.
- `backend/services/watchers/shared.ts`: watcher lock files live under ~/.cache, so a link or FIFO at the path is removed and never opened.
- `backend/services/logs/store.ts`: the logs screen's saved data (chats, selections, comments, watchers, reports) sits in `log-center`, which the sandbox can't write. A file that can't be read is kept as `.broken` before a new one replaces it.
- `backend/services/diagrams.ts`: a diagram id used as a file name has no slash and no dots. Close requests never write through a link and are never removed by path afterwards.
- `plugins/diagram-pane/hooks/pane.tsx`: only close requests named for a diagram id are taken, and they are removed by the folder's device and inode, so a link to ~/.ssh can't get files deleted. Pane files are read only if they are plain files.
- `plugins/diagram-pane/hooks/mermaid.ts`: each render writes in its own scratch folder on the same filesystem and moves finished files in by rename, which replaces a planted link and stays atomic.
- `backend/daemon/diagrams.ts`: a diagram is served, or copied to keep, only when it's a PNG or SVG in the mod's own folder.
- `backend/services/diagram-store.ts`: kept diagrams live in the state folder, because ~/.cache may be cleared. A session or diagram id is used in a path only when it's a plain name, and nothing is written into, read from or deleted through a linked folder. A removed id is remembered before its files go, so no pane file or reopened session brings it back. File names stay under 143 bytes, eCryptfs's limit.
- `plugins/diagram-pane/render/draw.mjs`: diagrams draw in Dominus's own Electron, found through `~/.local/share/dominus/current`, never the system's Chrome. The window keeps Chromium's sandbox (so Ubuntu needs the AppArmor profile even without the desktop app), cancels every request but data: and about:, and an SVG with a script, foreignObject, on* handler or outside link is refused before it loads.
- `desktop/src/renderer/screens/diagrams.tsx`: the Diagrams screen draws each diagram from the source dominusd gives, Mermaid with mermaid.js in strict mode, and shows the SVG as an image, so nothing in it runs or loads.
- `backend/daemon/proposals.ts`, `backend/services/proposals/jira.ts`: Jira screenshots upload only when they are real pictures from the test-run folders or the images store, and are served from dominusd's own copy, never a path the proposal names.
- `backend/services/proposals/babysit.ts`: babysit notes are read only from a plain file and only for known string keys.
- `backend/agents/proposals.ts`, `backend/agents/orphans.ts`, `backend/services/watchers/babysit.ts`: a proposal id must be a plain name, and a file whose name isn't its id is skipped, so a dismiss or sweep can't remove another file.
- `backend/agents/proposals.ts`: a proposal field of the wrong type is dropped, because one bad file would otherwise throw in every snapshot and crash dominusd.
- `backend/services/hub/store.ts`, `backend/services/hub/layout.ts`: hub.json sits beside settings.json, which agents can write, so reading keeps only widget-shaped fields, and a widget's id and option must be plain names before the app uses them. A file that can't be parsed is renamed to `hub.json.broken-<time>` before a save or reset replaces it, and only a fixed reason is logged, never the parser's message, because a planted link would put the start of another file in the log. Nothing is approved or run because of what it holds.
- `backend/services/approval-history.ts`: the approval history is only ever shown. Nothing is approved, sent or run from it, fields of the wrong type are dropped, and it is rewritten whole through a rename, never appended to, so a planted link can't redirect the write.
- `backend/services/viewed.ts`: the marks map has no prototype, so any path is only ever a key.
- `backend/agents/sandbox.ts`: agent settings go as one JSON `--settings` value on the command line, never a file, so nothing an agent writes is read by the next agent's claude.
- `backend/agents/sandbox.json`, `backend/agents/claude-settings.json`: no `.env` rule starts with `~/**`. Claude Code expands a denyRead glob, and every `Read()` deny it turns into one, by walking the folder under it before each sandboxed command, so a home-wide glob made commands take a minute on slower machines. The `**/` rules are joined to the agent's folder at launch, and a worktree's main checkout is searched once then, its `.env` files denied by path.
- `ghostty/bin/lib/workspace.sh`: layout.env is read as data, never sourced.

## Logs

- `backend/services/logs/place.ts`, `backend/services/logs/kube.ts`: agents name places, and dominusd runs kubectl for them outside their sandbox. A context must be one kubectl lists and Settings allows, every other name must be in Kubernetes' own format, and each goes to kubectl as `--flag=value`, so nothing an agent writes becomes an option. Any agent may search logs and read status this way, sandboxed ones too, so the contexts Settings allows are the only limit on which clusters they read. Only `get` and `logs` reach a cluster. `kubectl config` is only ever read: the context goes with each command and `use-context` is never run.
- `backend/services/logs/docker.ts`: `docker logs` and `docker inspect` get the container's id from dominusd's own listing, never the name a request gave.
- `backend/services/logs/say.ts`, `backend/services/logs/context.ts`, `backend/mcp/log-tools.ts`, `backend/bin/lib/logs-wait.ts`: anyone who can reach a service can write to its logs. Lines reach an agent only inside a block with a random id, with the block's name taken out of the text so a line can't close it.
- `backend/agents/shared-settings.ts`: a logs chat or watcher runs with `dontAsk`, only the read tools, the logs MCP tools and, for a watcher, its one waiting command. Adding a tool here gives it to an agent that reads untrusted text all day.
- `backend/agents/launch.ts`: logs agents get their own system prompt, without the general one, because it tells agents to ask questions and a watcher never may.
- `backend/services/logs/search.ts`: a regex from an agent runs in a `vm` with a time limit, or one line could hang dominusd. A wake rule whose regex hits the limit is switched off.
- `backend/services/logs/stamp.ts`: lines are dropped as repeats only after a stream restarts. Live ones may be twins or slightly out of order, and all are kept.
- `backend/services/logs/follow-kube.ts`: `kubectl logs -f` never follows a new pod or a restarted container, so the stream starts again from a little before the newest line. `--ignore-errors` stays, or one pod that hasn't started ends the stream for all.
- `backend/bin/lib/logs-context.ts`: the hook always exits 0, and prints nothing when a background task wakes the session. Claude Code runs UserPromptSubmit then too.
- `backend/bin/lib/logs-wait.ts`: a watcher waits with a background Bash command and not the Monitor tool, because a Monitor ends after 30 minutes and arming it again costs a turn. The command ends when it has something to say, which is what wakes the agent.
- `backend/daemon/http.ts`, `backend/daemon/dominusd.ts`: a reply that streams leaves the in-flight count at once, or a restart for new code would wait for it forever. It still counts as an open stream, so a waiting watcher keeps dominusd up.
- `backend/services/logs/follow-kube.ts`: the pods table is all it polls, so a pod made again under the same name shows only as an age that went down. READY leaves init containers out but `kubectl logs --all-containers` opens them, so `--max-log-requests` is far above what is followed. With `--ignore-errors` kubectl prints `error: …` among the lines and still exits 0.
- `backend/services/logs/follow-kube.ts`, `backend/services/logs/follow-docker.ts`: what a killed process still had in its pipe is thrown away, because the next one reads it again. Letting it in ends the replay early and doubles everything after it. A problem clears only when a line arrives or the process stays up, never because the pod list could be read.
- `backend/services/logs/follow-docker.ts`: a running container always reports exit 0, so a crash that Docker restarted is told by its restart count.
- `backend/services/logs/wake.ts`: each place has its own mark of how far it was read, and an event nobody has taken holds the mark back. One mark for all loses what a slow place says late.
- `backend/services/logs/watchers.ts`: a live session is not a watching one. An idle agent with no waiting command is stopped and resumed, and every end the user didn't ask for leaves a note. It is stopped first, because `--resume` on a running session starts a copy.
- `backend/bin/dominus-logs-gate`: a PreToolUse hook refuses every tool not on the logs agent's list, because allow rules in the user's or a project's settings are merged with ours. It fails closed. A resume passes every launch flag again, because Claude Code doesn't keep them.
- `desktop/src/renderer/screens/logs/chat.tsx`: text for a chat waits in a queue for its own environment, outside the screen, because starting a chat takes seconds and the user may be elsewhere by then.

## Dictation

- `backend/services/dictation/engine-process.ts`: the speech engine is native code, so it runs in its own process. A crash ends one dictation and never dominusd. It gets a short list of environment variables, so no token reaches it.
- `backend/services/dictation/session.ts`, `desktop/src/renderer/dictation/`: audio stays in memory and is dropped once heard. Neither audio nor words are ever logged, only lengths and times, and an error's message must never quote them.
- `backend/services/dictation/session.ts`: speech is heard in parts of at most 20 seconds, cut at the quietest moment, so the last part is quick however long someone talks. Cutting at a fixed time splits words.
- `backend/services/dictation/engine.ts`: half a second of silence goes before every part. Without it the model drops or garbles the first word.
- `backend/services/dictation/model.ts`: the model is unpacked only after its sha256 matches, beside its final folder, and moved in by rename, so a broken download is never loaded.
- `desktop/src/main/main.ts`, `desktop/src/main/permissions.ts`: the window's permission handler refuses everything but the microphone, for the app's own page, while dictation is on. With no handler Electron allows every request.
- `desktop/src/renderer/dictation/dictation.ts`: newer words replace only the stretch dictation wrote itself. If that stretch was edited, dictation stops, because replacing it would undo what the user typed.

## Approvals

- `backend/services/proposals/types.ts`: settings may make a kind ask but never skip asking. Deploy-like jobs, pushes that drop commits, briefed replies and repeated auto-retries always ask.
- `backend/services/proposals/types.ts`, `backend/services/proposals/engine.ts`: no step that sends something starts with under 90 s left of the 180 s approval, so nothing goes out after the desktop app says it stopped.
- `backend/agents/proposals.ts`: the approval limit stays longer than its slowest step (a two-minute push). An approval runs in its own process group, and the whole group is killed on timeout, so a push can't land late and run twice on retry.
- `backend/services/proposals/engine.ts`: an approval found with a stale `running` marker is never rerun blind, because it may already have posted.
- `backend/agents/proposals.ts`, `backend/services/proposals/engine.ts`, `backend/services/watchers/babysit.ts`, `backend/agents/orphans.ts`: dominusd and the watchers are separate processes, so every read-then-write or removal of a proposal holds `withProposalLock`. The lock is never held while an approval runs: the `running` marker, checked under the lock, covers that. The lock can't be taken twice by one caller. Each outcome is told before its proposal is removed, so a watcher stopped in between tells it again.
- `backend/agents/orphans.ts`: the orphan sweep is skipped when the sessions folder exists but can't be read, and leaves a proposal alone while its approval runs.
- `backend/core/api.ts`, `desktop/src/main/api.ts`: client timeouts for `?wait=true` calls stay longer than the action (3 min approval, 90 s locate), or the client reports a failure that succeeded.

## Hooks and guards

- `plugins/dominus/hooks/approval-guard.ts`, `backend/bin/dominus-hook`: stdout carries only the decision. Any error of the hook's own denies (exit 2), because a hook that fails lets Claude Code run the command. The rules module loads at run time, so a copy missing lib/ still refuses.
- `plugins/dominus/lib/ts/approval-guard.ts`: sed, awk and xxd stay off the read-only list, because their scripts can write files.
- `plugins/dominus/lib/ts/fnmatch.ts`, `plugins/dominus/lib/ts/approval-guard.ts`: globs are matched by walking the pattern, never a backtracking RegExp, and on disk only for patterns with few wildcard folders, so agent input can't stall the hook until Claude Code times it out and allows the command.
- `plugins/dominus/lib/ts/bash.ts`: the lexer caps nesting depth and the guard denies anything deeper.
- `plugins/dominus/lib/ts/contract.ts`, `plugins/dominus/lib/ts/pypath.ts`: paths are joined like os.path.join without collapsing `..`, and the path helpers copy Python's exact behaviour, because the guard resolves links afterwards and its decisions depend on it. A removed working folder resolves to /.
- `plugins/dominus/lib/ts/ticket-guard.ts`: a ticket session is known by `DOMINUS_TICKET_ROLE` in the settings env the hub launches it with, and, for a session resumed without it, by a Dominus skill name or the hub's facts in its first message (`Ticket:` with `Role:`, or with the `From the hub:` line older sessions have), so it covers any skill. The hub moves the ticket itself, so every move is denied. executeWrite and executeDestructive are unwrapped, because they can run the move, edit and comment tools by name. Arguments passed as a JSON string are parsed first.
- `backend/bin/dominus-claude-start`: the SessionStart hook prints nothing, because Claude Code adds what it prints to the session's context. The saved claude path stays the unresolved link, because an update removes the versioned target.

- `backend/agents/trust.ts`, `backend/daemon/agents.ts`: only a click trusts a repo, never an agent or a rule, because trusting lets the repo's hooks and MCP servers run. The routes need the `spawn` scope, which the MCP server's token doesn't have.

## stdout as a protocol

- `backend/mcp/http.ts`, `backend/daemon/dominusd.ts`: every session shares one MCP server on 127.0.0.1. A bad token is 403, never 401: on 403 Claude Code runs the header script again and repeats the call, and on 401 it looks for an OAuth login and every later call fails. Every tool call is answered as a stream, because Claude Code drops a plain reply after 60 seconds.
- `backend/bin/dominus-mcp-headers`: stdout is the headers as one JSON object. Claude Code gives it 10 seconds, so it gives up after 8.
- `backend/mcp/server.ts`, `backend/bin/dominus-mcp`: the stdio server is only for sessions whose copy of the plugin is older than 0.3.6. Its stdout is JSON-RPC only, each reply whole on its own line. Logs go to mcp.log. dominus-mcp execs the server so Claude Code stays its parent.
- `backend/bin/lib/mcp-bundle.sh`, `backend/bin/dominus-mcp`: the server runs as one JavaScript file because each Claude session starts its own, and loading the TypeScript takes about 42 MB against 16 MB. A bundle older than any backend source is rebuilt, and without esbuild the source runs. It stays one folder below `backend/`, because `core/paths.ts` finds `bin/` from there, and its time is when the build started, so an edit during the build counts as newer.
- `backend/services/watchers/shared.ts`, `backend/bin/dominus-watch-*`: watcher stdout belongs to Claude Code's Monitor. Each event goes to the fd as one whole line, line breaks in forge-supplied names are flattened, and the wrappers exec Node so the Monitor can signal the watcher. SIGTERM exits through `process.exit` so cleanups run.
- `ghostty/bin/lib/workspace.sh`, `plugins/dominus/lib/ts/log.ts`: logs never go to stdout or stderr there, because those belong to the terminal or the hook decision.
- `backend/core/crash.ts`: crash logging uses uncaughtExceptionMonitor, so Node's own stderr and exit code stay as the bin/ scripts expect.

## Concurrency and ordering

- `backend/services/todos/store.ts`, `install/walkthrough/answers.ts`: shared JSON files are changed under a lock and written whole through a rename.
- `backend/core/versions.ts`: every writer of a versioned resource renames a new file into place, because versions come from inode, size and mtime only.
- `backend/services/todos/store.ts`: a broken store throws instead of reading as empty, so the next write can't overwrite it. The old-store migration runs from the programs that open the store, never on import.
- `backend/services/todos/store.ts`, `backend/bin/lib/todo-cli.ts`: a recorded pid is signalled only after its command line shows it is still a filer, and the filer writes its final record without its pid.
- `backend/daemon/dominusd.ts`: dominusd stays up while a connected session runs, and after an update starts its own next copy, because a session's calls can't start it. Before a stop, waits are ended with a word to call again, and calls under way get 2 seconds.
- `backend/daemon/dominusd.ts`: only one dominusd starts at a time, and a stale pid file blocks only while that pid is still a dominusd. On a stop the socket and pid file go before in-flight work drains. dominusd chdirs out of the starting client's folder.
- `backend/daemon/watch.ts`, `install/links.sh`: an old agentd or dominusd is stopped only while that pid is still one, and never in a dry run.
- `backend/daemon/context.ts`: snapshot versions carry an id unique to each run. publish never throws, because a throw from its timer ends dominusd.
- `backend/services/monitors/model.ts`, `backend/agents/respawn.ts`: one start runs per monitor key and one `claude respawn` per job at a time.
- `backend/daemon/monitors.ts`: a PR gets at most one babysitter, counting every spelling of its link, because two would push against each other.
- `backend/services/monitors/autowatch.ts`: a pipeline is recorded as started before its watcher starts.
- `backend/services/monitors/mine.ts`: neither forge lists one user's pipelines across projects, so both are asked project by project. GitHub's `actor` filter goes by who first triggered a run, so a run of someone else's that you re-ran is not found, as on GitLab.
- `backend/services/watchers/pr-after.ts`, `backend/services/monitors/follows.ts`: after a merge the PR's own watcher saves the merge commit as `follows` in its notes, and dominusd starts no second monitor for a run of that commit. The note outlives the watch, so a run the user said no to gets none either.
- `backend/services/monitors/resume.ts`: the hub keeps its own list of running monitors, because Claude Code's job list reads the same after a reboot and after `claude stop`. A session leaves the list only after two minutes without its monitor, since a shutdown ends sessions before dominusd. A new login is seen by the `login` file missing from the runtime dir. Jobs to resume are claimed in `restarted` before the first tick, so agentd doesn't respawn them too.
- `backend/services/carry-on.ts`, `backend/agents/classify.ts`: the one place that carries agents on after sleep, lost internet, a crash or a restart. It goes by what the transcript shows, never by sleep, unlock or login events, so every cause and every kind of agent is covered: a new kind needs nothing added. Only a session dominusd saw working is told to carry on, or an old one the user left cut off would start by itself. Claude Code and `claude respawn` open a cut session again but never go on with its turn.
- `backend/services/carry-on.ts`: a try is saved before the message goes out, so a dominusd that stops in between can't repeat it without limit. dominusd stays up while an agent waits to carry on.
- `backend/services/nudge.ts`: a running background session takes a message only from a client with a terminal (`claude --resume <id> <prompt>`), so a hidden tmux gives it one. `--bg --resume` would start a copy. A tab gets keys only while its prompt box is empty, or a draft would be sent.
- `backend/services/login-start.ts`: only the installed dominusd writes the login entry, and one that exists is never rewritten, because a desktop turns an entry off inside the same file.
- `backend/services/review.ts`: the change stamp is taken before the marks are read.
- `backend/bin/dominus-term`: one dominus-term runs per terminal. The lock fd is closed before anything that can start the tab server, and destroy-unattached is turned off in the same new-session command.
- `ghostty/bin/ghostty-surface`: reading and claiming a window number happen under one lock. A layout session with a client belongs to a live window and is left alone.
- `backend/agents/tick.ts`, `backend/daemon/agents.ts`: every tmux and `claude stop` call has a time limit. One agent per session id, preferring the one in a tab.
- `backend/services/agents.ts`: keys go to an agent's pane only while Claude waits and the dialog matches the card's tool call. A second press while the first is checking is refused.

## Claude Code quirks

- `backend/agents/stopped.ts`, `backend/services/agents.ts`: only `claude agents --json --all` lists a job that died mid-turn, and `claude stop` leaves it failed, so `claude rm` follows.
- `backend/agents/tail.ts`: a transcript moves to the worktree's project folder when the session enters one. Background subagents' prompts are only in their own transcripts.
- `backend/services/monitors/resume.ts`: `claude respawn` brings a session back idle, with its Monitor gone, so monitors come back through `claude --bg --resume <id> <prompt>`, which keeps the session id, job and saved options. On a session that is still running, that starts a copy instead, so it runs only once the session is gone. A shutdown can write a Monitor's end into the transcript as `stopped` or `script failed`, so only `stream ended`, or the agent's own TaskStop, counts as a watch that finished.
- `backend/agents/tick.ts`: a new background session is listed about a second before its transcript exists, so until then its first prompt comes from `intent` in Claude Code's `jobs/<id>/state.json`. Without it a monitor shows in Working.
- `backend/agents/transcript.ts`: a Monitor's task id is taken only from Claude Code's "Monitor started" result text.
- `backend/agents/launch.ts`: every agent gets its rules through `--append-system-prompt`, so its chat opens with what the user typed or the ticket's facts, and a session with no prompt still has them. `ticketSessionOf` reads a ticket session's role back from its first prompt, so reopening it gives it that role's rules and the guard's env again. Claude records the system prompt on a conversation's first request and reuses it until the conversation is compacted, so a changed rule reaches an open session only then. A prompt starting with `-` gets a leading space. A `claude --bg` run that times out is left running.
- `backend/agents/locate.ts`, `backend/bin/lib/todo-cli.ts`: single-value options and the prompt go before or after multi-value flags (`--tools`, `--allowedTools`) so those don't swallow them.
- `backend/agents/sessions.ts`: a session file's last good read is reused for a few seconds after a failed read, because Claude Code rewrites it in place.
- `backend/agents/worktree.ts`: a sandboxed agent's worktree is made by the hub before it starts, because the sandbox closes .git/worktrees.
- `backend/settings/catalog.ts`: Allow local sockets is all or nothing, because Claude Code on Linux can't allow sockets by path, tmux servers included.
- `backend/agents/sandbox-host.ts`: whether the sandbox can run is tried, by making a user namespace inside bwrap as Claude Code's seccomp helper does when Unix sockets are blocked. It is never read from `apparmor_restrict_unprivileged_userns`, because Ubuntu's `bwrap-userns-restrict` profile blocks the system bwrap with that sysctl at 0, as on Kubuntu 26.04. With no bwrap or unshare to try it with, any AppArmor counts as blocked: the copy is harmless where it isn't needed, and without it every sandboxed command fails where it is. The copy is tried too, so a profile on disk that AppArmor didn't load doesn't count. A result is kept for 30 seconds, so a burst of starts tries once and a rerun of the installer counts without restarting dominusd.
- `backend/core/proc.ts`: run() closes stdin, because `claude -p` waits on a stdin that isn't a terminal.
- `backend/core/prompts/shared.ts`: the images line stays on one line, because a tab agent's command is typed into a shell. `ROLE_LINE.test` names the runs folder because `propose_jira` refuses screenshots from elsewhere. The sandbox prompt keeps excluded commands unchained and agents off `git add -A`. `GENERAL` is the general prompt's default: until the user saves `general.md`, `launch()` gives it to every agent it starts, monitors included but not the logs agents, just before the user's own instructions, and Settings opens with it. The rules that go in the system prompt name "the user", never "me", because the user isn't the one speaking there. They hold only what Dominus needs to work with any skill: what must come out and where. How the work is done belongs in the skill, and a suggestion the user may drop belongs in `GENERAL`.
- `plugins/diagram-pane/hooks/pane.tsx`: a /clear continues under a new session id without session.start. A session with no tabs leaves the pane file alone, because `claude -p` inherits TMUX_PANE. A session that ends leaves its diagrams in an `ended-` file, because dominusd may not be running then. dominusd deletes it once it has kept them.
- `backend/daemon/diagrams.ts`: with diagrams.removeOnClose on, a closed session's diagrams are hidden at once but deleted only after 10 minutes off the board, because jobs are listed late after a start and a scan can miss one.
- `desktop/src/renderer/drawing.ts`: a diagram is copied through a data: URL, because Chromium taints a canvas drawn from a blob: SVG that holds a foreignObject, as Mermaid's labels do. It gets the app's background, because its text is light and the PNG on disk is transparent.
- `desktop/src/main/main.ts`: the clipboard and the folder go through Electron (the file manager's D-Bus service, else xdg-open), so no distro needs xclip, wl-clipboard or a given file manager.

- `backend/agents/trust.ts`: Claude Code checks trust on the main repo folder, which covers its subfolders and worktrees. A trusted parent doesn't cover a repo inside it, and a trusted worktree doesn't cover its repo, so Dominus always records the main folder.
- `backend/agents/trust.ts`: `.claude.json` is changed only under Claude Code's own lock, the `.claude.json.lock` folder, which counts as stale after 10 s. Without it a running session could lose its own write.
- `backend/services/launch.ts`: every background agent starts here, and each caller passes `again`, which does the whole start over with its bookkeeping. That is what lets an agent of any kind wait for its repo to be trusted.

## Forges and other tools

- `backend/core/forge.ts`: a failed gh call keeps its stdout, because `gh api graphql` exits 1 on errors with data. A host keeps its port for `--hostname`.
- `backend/core/cli.ts`: it has no imports, because the desktop renderer bundles it through settings/scopes.ts for the browser, where node:* modules do not resolve.
- `backend/services/watchers/pr.ts`: GitHub's combined status returns only 30, so a commit with more is read whole. GraphQL logins lack REST's `[bot]` suffix. The PR lock file must not end in `.json`.
- `backend/services/watchers/forge.ts`: GitHub sets `started_at` on queued jobs, so it alone doesn't mean started.
- `backend/services/proposals/babysit.ts`: GitHub takes a reply only to a thread's first comment.
- `backend/services/proposals/review.ts`: GitLab diff comments on a kept line need both the old and new line.
- `backend/services/monitors/forge.ts`: GitLab approvals are re-read on a timer, because an approval may not touch `updated_at`.
- `backend/services/tickets/jira.ts`: a 400 from a Kanban board's sprint call means "no active sprint".
- `backend/services/watchers/logs.ts`: `kubectl logs -l` never picks up new pods, so the stream restarts when the pod set changes, and `--tail=-1` stays.
- `backend/core/procfs.ts`: /proc/<pid>/stat is split at the last `)`.
- `backend/core/plain.ts`: control stripping covers C1 too, because some terminals read U+009B as ESC [.
- `backend/settings/settings.ts`: settings.json stays a flat object of non-default values, because Python reads it too. Sizes stay whole numbers for tmux.

## Contracts between parts

- `backend/agents/client.ts`: stop requests are written whole, named `<session>.<task>`, in step with `plugins/dominus/lib/py/agent_hub/stops.py`.
- `backend/mcp/logs.ts`: markers are escaped the way Python's re.escape does.
- `backend/services/owner.ts`: pane ids are matched only on the tab server.
- `backend/core/prompts/monitor.ts`: every line of a handoff in a monitor's prompt starts with `> `, because a ticket session is known by lines like `Ticket:` in its first message, and everything under `Brief:` counts as the user's. Its `[handoff]` events are split into short lines, because Claude Code cuts a Monitor line at 500 characters.
- `backend/services/monitors/attach.ts`: the "Attach options:" line and prompt labels are parsed by the pr-babysit skill.
- `backend/settings/prompts.ts`: `typedPart` still strips the `From the hub:` header that tasks and hand-offs started with before their rules moved to the system prompt, so older sessions keep their titles. A prompt file exists only while its text differs from `defaultOf`: saving the default or resetting removes it. `drop_blank_prompts` removes only the five agent files older installs copied, never `general.md`, because an emptied general prompt means send nothing.
- `backend/services/navigate.ts`, `ghostty/layout.conf`: windows are found by a title holding `layout-<n>` as its own word.
- `backend/services/watchers/pipeline.ts`: pr-babysit's watch of a pipeline with no PR reads its "Warn after failed checks" too.

## Desktop app

- `desktop/src/main/main.ts`: every window is made by `createWindow`, which keeps `sandbox`, `contextIsolation` and no `nodeIntegration`. `window.open` is denied and only http(s) goes to the browser. Navigation is limited to the app's index.html.
- `desktop/src/main/popaddress.ts`, `desktop/src/main/windows.ts`: a page opens another window only through `win:popOut`, which takes an agent's id and tab or a page from a fixed list, and at most 12 at once. Never let it take a URL, a path or a hash.
- `desktop/src/main/windows.ts`: GNOME ignores `focus()` on a window that isn't in front, so one still without the focus after 400 ms is hidden and shown again. That keeps its page and terminals, which closing and reopening it would not. Nothing relies on window position or keep-on-top, because Wayland has neither.
- `desktop/src/main/holds.ts`, `desktop/src/renderer/windows.ts`: an agent's terminal is drawn in one window at a time, because every view of a tmux session shares one size. A shown terminal is taken over only by force, a hidden one by any window that shows it, and a closed or reloaded window lets go of all of its own. A reload is a `did-start-navigation` to another document, never `did-start-loading`, which a pop-out's new hash fires too. Text for an agent whose terminal is in another window is typed there.
- `desktop/src/renderer/api.ts`: `go()` in a pop-out opens anything but its own page or session in the main window, so a pop-out keeps showing what it was opened for. Only the main window saves the Logs view.
- `desktop/src/preload.ts`: the preload exposes only named calls, never ipcRenderer or a generic channel.
- `desktop/src/main/main.ts`: IPC open handlers take only absolute paths, `open:env` opens only `.env` or `DOMINUS_ENV_FILE`, clipboard writes are capped at 1 MB, and the single-instance lock stays. Starting Dominus again brings the main window back when only pop-outs are left.
- `desktop/src/main/owned.ts`: a terminal or log stream belongs to the window that opened it, and is kept under that window and its id together, so no other window can write to it or close it. A reload, crash or close of a window ends only that window's own. Quitting ends them all.
- `backend/services/navigate.ts`: only the installed desktop app is launched, because AppArmor lets only the installed Electron make its sandbox.
- `backend/agents/sandbox-host.ts`, `install.sh`: on Ubuntu, Claude Code's seccomp helper needs bwrap to run outside `bwrap-userns-restrict`, so the sandbox uses a root-owned copy of bwrap with its own AppArmor profile, named by the managed `sandbox.bwrapPath` (only managed settings may set it). A sandboxed start is refused while that's missing and local sockets are closed, because every command would fail.
- `desktop/src/main/api.ts`: the bundle stays two folders below the repo root.
- `desktop/src/main/pty.ts`, `desktop/src/main/ptybridge.py`: the bridge runs with `python3 -I`, streams have error handlers, output goes only to the terminal still holding the id, and the child closes fd 3 before exec.
- `desktop/src/renderer/screens/terminal.tsx`: terminal ids carry a per-page prefix, OSC 8 links use the custom handler, typed text waits for the program to settle, and a terminal doesn't take focus under a dialog.
- `desktop/src/renderer/mouse.ts`: tmux's mouse-mode bursts are collapsed and held until whole, or xterm.js leaves tmux in copy mode.
- `desktop/src/renderer/main.tsx`: `import 'preact/compat'` stays for numeric style values.
- `desktop/src/renderer/api.ts`: an unanswered start is resent with the same Idempotency-Key and body. The app never calls native confirm().
- `desktop/src/renderer/ui.tsx`: clipboard images are read before the first await, and the scrim listens for keys in a layout effect.
- `desktop/src/renderer/ui.tsx`: Escape inside an open dropdown only closes its list. The list is part of the page, so the dialog around it hears the key too and has to ignore it.
- `desktop/src/renderer/screens/folderfield.tsx`: the list is a popover, or the dialog around it clips it. Tab goes into a folder only while one is highlighted, or a keyboard user could never leave the field. A press on the list never takes focus, because losing focus closes it.
- `desktop/src/renderer/toasts.ts`: setTimeout is called bare, not as `timers.set()`, or Electron throws "Illegal invocation".
- `desktop/src/renderer/screens/approvals.tsx`: each push file's diff is fetched on its own, because the whole diff is cut at 1 MB. A new head resets the seen files.
- `desktop/src/renderer/screens/settings.tsx`: a number field never sends NaN.

## Ghostty and tmux

- `ghostty/tmux.conf`: the tab server has no prefix. Its session-closed hook stays even though run_tabs does the same. The × click range covers the spaces beside it, and mouse bindings pass window numbers through run-shell.
- `ghostty/bin/lib/workspace.sh`: tabs are looked up in the window list, not `display -t`, which falls back to the active window.
- `ghostty/bin/ghostty-surface`: btop gets a fresh btop.conf each start.
- `ghostty/config.ghostty`: the command names the user's shell, or Ghostty drops its shell features.
- `ghostty/layout.conf`: a detached layout session may end with its window only after it attached.

## Installer, tests and CI

- `install.sh`: backups go outside the checkout. The walkthrough's npm install includes dev tools. build_desktop is called inside `||`, where `set -e` doesn't apply, so each step returns on its own failure. npm scripts run for Electron. A release's AppArmor profile names a glob over every `versions/*`, so an update needs no sudo; a checkout gets its own profile, `dominus-dev`.
- `install.sh`: allow_bwrap_userns tries the copy right after setting it up, with the same namespace as `backend/agents/sandbox-host.ts`, so a profile AppArmor didn't take fails the install and not every sandboxed command. path_hint exists because Ubuntu's `~/.profile` puts `~/.local/bin` on PATH only when it's there at login, so on a new machine the terminal that ran the install can't find `dominus` or `claude`.
- `install/links.sh`: `~/.local/share/dominus/backend` stays a link (into `current`), because the plugin's hooks and skills, and a plugin copy Claude Code made before an install moved the layout, call that path. `current` switches by one rename.
- `install/get.sh`: setup reads `/dev/tty`, because under `curl | bash` stdin is the script.
- `backend/release/cli.ts`: a version is unpacked beside the others and renamed into place, so a half-unpacked one never looks installed. Pruning keeps the version in use and the newest other one, so a rollback keeps the release it left, and skips any version a running process still uses. The Claude Code marketplace is `~/.local/share/dominus/current`, so `claude plugin update` reads the version `current` names. `backend/agents/shared-settings.ts` names the same link for every agent, because Claude Code saves the path a session's `--settings` gives over the one it had: a version's own folder there kept `claude plugin update` on that version. An update adds the marketplace again instead of updating it, which puts back a path saved that way.
- `backend/core/build.ts`: a release dominusd stops for new code when `current` moves, as a checkout's does when its commit moves.
- `scripts/release.sh`: a new version must be newer than VERSION and both plugins' versions, because Claude Code keeps an installed plugin copy until its version changes. Versions were reset once, to 0.0.1, in the change that moved the marketplace to `current`: that move reinstalls both plugins, so their lower version is picked up. The GitHub Release stays a draft until every file is uploaded, so `releases/latest` never names a half-uploaded one.
- `backend/bin/lib/core.sh`: old prompt files are copied, never moved. A node's remembered fit is keyed on DOMINUS_NODE_MIN too, so a new minimum checks it again.
- `backend/bin/lib/node.sh`: DOMINUS_NODE_MIN is the one Node minimum, and `dominus-todo` reads it from there. It is 24.15 because `@inquirer/prompts` needs 24.15 on the 24 line. Node must also strip TypeScript itself, which Ubuntu's own nodejs package can't. package.json's engines, the README, install.sh's help and CI's matrix say the same. A release's own Node (`node/bin/node` beside `backend/`) is tried first, by `bundled_node`.
- `install/walkthrough/plan.ts`: packages apt has no candidate for stay off the apt-get line.
- `test.sh`: GIT_DIR and friends from a git hook, and Claude session variables, are unset, and logs go to a temp folder.
- `tests/fixtures/shell/lib.mjs`: on CI a missing program fails the test instead of skipping it.
- `desktop/tests/harness.mjs`: after the app closes, Electron's whole process group is killed.
- `.github/workflows/tests.yml`: apt lists are refreshed before installing.
- `scripts/ci-tested.sh`: it reads the commit an earlier run tested from that run's step name, `Pipeline for <sha>`, so the name in `tests.yml` and the script must match. A PR can change its own workflow and so lie in that name, which is why the script merges the old head again itself and compares the files. Any error means a full run. `docs/rebase-ci.md` has the reasons.
- `ruff.toml`: hook Python runs on 3.10, and the rule set is spelled out because pre-commit pins Ruff 0.17.4.
