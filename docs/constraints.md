# Constraints

Traps in the code that no check can hold yet, each with its reason. Most rules once kept here are now tests or lint rules, and their failure messages say why. Before adding a rule, try to make it a check: a test name or an assertion message that says why keeps the reason beside the code it guards. A rule that stays names the test that pins it, if one does. Each rule starts with the files it covers, so `npm run constraints -- <files>` prints the ones for the files you are changing, and `npm run check` fails when a rule names a file that is gone.

## Secrets and tokens

- `install/walkthrough/probe.ts`, `install/walkthrough/logins.ts`: the gh and glab login check reads only the exit code of `auth status`, because its output shows part of the token. An exported GH_TOKEN, GITHUB_TOKEN or GITLAB_TOKEN is named, never shown. Test: `install/walkthrough/logins.test.ts`.
- `backend/daemon/mcp-sessions.ts`, `backend/mcp/http.ts`: mcp.token never crosses the MCP port, because it can act as any session. A session's token is sealed to its process and start time, and dominusd hands one out only while it holds the port, so no other program on that port gets one. Test: `backend/daemon/mcp-sessions.test.ts`.

## Files agents can write

Sandboxed agents can write the cache and state folders, and dominusd runs outside the sandbox. Anything read or written there is treated as hostile.

- `plugins/diagram-pane/render/draw.mjs`: diagrams draw in Dominus's own Electron through `~/.local/share/dominus/current`, never the system's Chrome, with Chromium's sandbox on, so Ubuntu needs the AppArmor profile even without the desktop app. Every request but data:, about: and devtools: is cancelled, and an SVG with a script, foreignObject, on* handler or outside link is refused before it loads. Test: `plugins/diagram-pane/hooks/register.test.tsx`.
- `backend/services/approval-history.ts`, `backend/services/proposals/retract.ts`: the approval history sits in the state folder, which agents can write, so nothing is approved, sent or run from it. It only narrows which PR comments an agent may propose to take back: the author, the text and the replies are read from the forge, and the user always approves. Test: `backend/services/approval-history.test.ts`.

## Logs

- `backend/services/logs/place.ts`, `backend/services/logs/kube.ts`: dominusd runs kubectl for any agent, sandboxed ones too, so the contexts Settings allows are the only limit on which clusters they read. Workload and pod names go as plain arguments, safe only because the name check refuses a leading dash, and only `get`, `logs` and `config get-contexts` ever run. Test: `backend/services/logs/place.test.ts`.
- `backend/services/logs/follow-kube.ts`, `backend/services/logs/kube.ts`: `kubectl logs -f` never follows a new pod or a restarted container, so the stream starts again from a little before the newest line. kube.ts passes `--ignore-errors`, or one pod that hasn't started ends the stream for all. Test: `tests/e2e/logs-follow.test.mjs`.
- `backend/bin/lib/logs-context.ts`: Claude Code runs UserPromptSubmit when a background task wakes the session too, so the hook prints nothing for a task-notification prompt. It always exits 0, so a Dominus that is down never holds up a message. Test: `tests/e2e/logs.test.mjs`.
- `backend/bin/lib/logs-wait.ts`: a watcher waits with a background Bash command, not the Monitor tool, because a Monitor ends after 30 minutes and arming it again costs a turn. The command ends when it has something to say, which is what wakes the agent.
- `backend/services/logs/follow-kube.ts`, `backend/services/logs/kube.ts`: only the pods table is polled, so a pod made again under the same name shows only as an age that went down. READY leaves init containers out but `--all-containers` opens them, so `--max-log-requests` is far above what is followed, and with `--ignore-errors` kubectl prints `error: …` among the lines and still exits 0. Test: `tests/e2e/logs-follow.test.mjs`.
- `backend/services/logs/follow-kube.ts`, `backend/services/logs/follow-docker.ts`: lines a killed process still had in its pipe are thrown away, because the next process reads them again, and letting them in ends the replay early and doubles everything after. A problem clears only when a line arrives, the process stays up or nothing is running, never because the pod list could be read. Test: `tests/e2e/logs-follow.test.mjs`.
- `backend/services/logs/follow-docker.ts`: a running container always reports exit 0, so a crash that Docker restarted is told by its restart count. Test: `tests/e2e/logs-hub.test.mjs`.
- `backend/services/logs/watchers.ts`: a live session is not a watching one, so an idle agent with no waiting command is stopped and resumed, and every end the user didn't ask for leaves a note. It is stopped first, because `--resume` on a running session starts a copy. Test: `backend/services/logs/watchers.test.ts`.
- `backend/bin/dominus-logs-gate`, `backend/bin/lib/logs-gate.ts`: allow rules in the user's or a project's settings are merged with ours, so a PreToolUse hook refuses every tool not on the logs agent's list and fails closed. A resume passes every launch flag again, because Claude Code doesn't keep them. Test: `backend/agents/shared-settings.test.ts`.

## Dictation

- `backend/services/dictation/session.ts`, `desktop/src/renderer/dictation/`: what someone says is private, so audio stays in memory and is dropped once heard. Only lengths and times are logged, never audio or words, and no error message may quote them. Test: `backend/services/dictation/session.test.ts`.
- `backend/services/dictation/engine.ts`: half a second of silence goes before every part, because without it the model drops or garbles the first word.
- `desktop/src/main/main.ts`, `desktop/src/main/permissions.ts`: with no permission handler Electron allows every request, so both handlers refuse everything but the microphone, for the app's own page, while dictation is on. Test: `desktop/src/main/permissions.test.ts`.

## Approvals

- `backend/agents/proposals.ts`, `backend/services/proposals/engine.ts`, `backend/services/watchers/babysit.ts`, `backend/agents/orphans.ts`: dominusd and the watchers are separate processes, so every read-then-write or removal of a proposal holds `withProposalLock`, which one caller can't take twice and which is never held while an approval runs. Each outcome is told before its proposal is removed, so a watcher stopped in between tells it again. Test: `backend/services/proposals/engine.test.ts`.

## Hooks and guards

- `plugins/dominus/lib/ts/guard-searches.ts`, `plugins/dominus/lib/ts/guard-words.ts`: a path counts wherever bash would read it: in the words, in text fed to `xargs`, through a variable set earlier in the same command or group, in a wildcard `find` folder, and with doubled or `./` slashes. It can't see into a file's contents (`xargs cat < list`), so the sandbox stays the guard's backstop. Test: `plugins/dominus/tests/approval-guard.test.ts`.
- `plugins/dominus/hooks/approval-guard.ts`, `backend/bin/dominus-hook`: a hook that fails lets Claude Code run the command, so an error inside the guard prints a deny and a crash exits 2. stdout carries only the decision, and the rules load at run time so a copy missing lib/ still refuses. Test: `plugins/dominus/tests/approval-guard.test.ts`.
- `plugins/dominus/lib/ts/bash.ts`, `plugins/dominus/lib/ts/guard-commands.ts`: the lexer stops past 40 levels of nesting, and the guard follows at most 8 shells inside each other. Anything deeper is refused, because what is left unread is only searched for the protected files' literal names, and a wildcard would get past. Test: `plugins/dominus/tests/approval-guard.test.ts`.
- `backend/bin/dominus-claude-start`: the SessionStart hook prints nothing, because Claude Code adds what it prints to the session's context. The saved claude path stays the unresolved link, because an update removes the versioned file it points at.
- `backend/agents/trust.ts`, `backend/daemon/agents.ts`: trusting a repo lets its hooks and MCP servers run, so only a click trusts one, never an agent or a rule. The trust routes and `trustFolder` need the `spawn` scope, which the MCP server's token doesn't have. Test: `backend/daemon/auth.test.ts`.

## stdout as a protocol

- `backend/mcp/http.ts`: every tool call is answered as a stream, because Claude Code drops a plain reply after 60 seconds. Test: `backend/mcp/http.test.ts`.
- `backend/services/watchers/shared.ts`, `backend/bin/dominus-watch-*`: Claude Code's Monitor turns each stdout line into an event, so every event is written whole as one line, with line breaks in forge-supplied names flattened. The wrappers exec Node so the Monitor's SIGTERM reaches the watcher, which exits through `process.exit` so cleanups run. Test: `backend/services/watchers/shared.test.ts`.

## Concurrency and ordering

- `backend/daemon/dominusd.ts`: dominusd stays up while a connected session runs, and after an update it starts its own next copy, because a session's MCP calls can't start it. Before a stop, waits end with a word to call again, and calls under way get 2 seconds. Test: `backend/mcp/http.test.ts`.
- `backend/daemon/dominusd.ts`: when new code takes over, the socket and pid file go before requests drain, so the next copy can start at once, and an idle stop drains first. dominusd chdirs home, because the processes it starts inherit its folder and the starting client's may be deleted. Test: `backend/agents/agentd-parts.test.ts`.
- `backend/services/monitors/mine.ts`: neither forge lists one user's pipelines across projects, so both are asked project by project. GitHub's `actor` filter goes by who first triggered a run, so a run of someone else's that you re-ran is not found, as on GitLab. Test: `backend/services/monitors/autowatch.test.ts`.
- `backend/services/monitors/resume.ts`: the hub keeps its own list of running monitors, because Claude Code's job list reads the same after a reboot and after `claude stop`. Test: `backend/services/monitors/resume.test.ts`.
- `backend/services/carry-on.ts`, `backend/agents/classify.ts`: Claude Code and `claude respawn` reopen a cut session but never go on with its turn, so dominusd tells it to carry on from what the transcript shows. Only a session it saw working is told, or one the user left cut off would start by itself. Test: `backend/services/carry-on.test.ts`.
- `backend/services/nudge.ts`: a running background session takes a message only from a client with a terminal (`claude --resume <id> <prompt>`), so a hidden tmux gives it one. `--bg --resume` would start a copy. Test: `backend/services/nudge.test.ts`.
- `backend/services/login-start.ts`: a login entry that exists is never rewritten, because a desktop turns an entry off inside the same file. Only the installed dominusd writes it. Test: `backend/services/login-start.test.ts`.
- `backend/bin/dominus-term`: the lock fd is closed before anything that can start the tab server, or the server would hold the lock for its whole life. destroy-unattached is turned off in the same new-session command, because tmux.conf turns it on for every session and a detached one would die at once. Test: `tests/contract/term.test.mjs`.
- `ghostty/bin/ghostty-surface`: reading and claiming a window number happen under one lock, so two new windows never take the same number. A layout session with a client belongs to a live window and is never killed.

## Other coding agents

- `backend/agents/coders/antigravity.ts`: a line of its transcript is turned into the entries Claude Code would have written, so everything after reads one format. A tool's answer names no call, but the calls of step n are answered by the steps right after it, in order. Test: `backend/agents/coders/antigravity.test.ts`.
- `backend/agents/coders/record.ts`, `backend/agents/sessions.ts`: the session files sit in the runtime folder, which sandboxed agents can't write. A file counts only while its pid runs that agent's program, and never when it names a Claude session's id or pid, or one session could pass for another. Test: `backend/agents/coders/record.test.ts`.
- `plugins/shared/tool-guard.ts`, `plugins/antigravity/hooks.json`: Antigravity runs the tool when a hook fails, so the hook's command prints the refusal itself when the guard can't run. An MCP call goes on instead, as with Claude Code. Text sent to a running command (`manage_task`) is guarded as a command. Test: `plugins/shared/tool-guard.test.ts`.
- `backend/mcp/caller.ts`: Antigravity can start the MCP server before its hook has written a session file, so its process is known by its program. dominusd still answers only for a pid it watches. Test: `tests/e2e/coders.test.mjs`.
- `backend/bin/dominus-session-hook`: it always prints `{}` and exits 0, because Antigravity reads its stdout as a decision. Test: `tests/e2e/coders.test.mjs`.
- `backend/agents/coders/host.ts`, `backend/agents/coders/jobs.ts`: new hosted agents run on a separate hidden tmux server (`dominus-jobs`) with one job record per agent in `state/jobs`, while legacy `claude --bg` jobs finish on the old path. Long rules, settings and prompts go through files inside the job's folder so tmux never hits a command-length limit, and `launch.sh` unsets `TMUX` so bare `tmux` commands can't reach the hidden server. Test: `backend/agents/coders/host.test.ts`.

## Claude Code quirks

- `backend/agents/tick.ts`: only `claude agents --json --all` lists a job that died mid-turn.
- `backend/agents/tail.ts`: a background subagent's prompt is only in its own transcript, in the session's `subagents` folder. Test: `backend/agents/agentd-parts.test.ts`.
- `backend/services/monitors/resume.ts`: `claude respawn` brings a session back idle with its Monitor gone, so monitors come back through `claude --bg --resume <id> <prompt>`. A shutdown can end a Monitor as `stopped` or `script failed`, so only `stream ended`, or the agent's own TaskStop, counts as a watch that finished. Test: `backend/services/monitors/resume.test.ts`.
- `backend/agents/launch.ts`: Claude Code records the system prompt on a conversation's first request and reuses it until the conversation is compacted, so a changed rule reaches an open session only then.
- `backend/agents/worktree.ts`: a sandboxed agent's worktree is made by the hub before it starts, because the sandbox closes .git/worktrees.
- `backend/settings/catalog.ts`, `backend/agents/sandbox.ts`: Allow local sockets is all or nothing, because Claude Code on Linux can't allow sockets by path, tmux servers included. Test: `backend/agents/sandbox.test.ts`.
- `backend/agents/sandbox-host.ts`: whether the sandbox can run is tried by making a user namespace inside bwrap, as Claude Code's seccomp helper does, never read from `apparmor_restrict_unprivileged_userns`. Ubuntu's `bwrap-userns-restrict` profile blocks the system bwrap even with that sysctl at 0, as on Kubuntu 26.04. Test: `backend/agents/sandbox-host.test.ts`.
- `backend/core/prompts/shared.ts`, `backend/core/prompts/ticket.ts`: the rules in the system prompt hold only what Dominus needs to work with any skill: what must come out and where. How the work is done belongs in the skill, and a suggestion the user may drop belongs in `GENERAL`.
- `backend/agents/test-env.ts`, `backend/services/launch.ts`: Playwright reads its secrets file once, when it starts, and won't start without it. So every unsandboxed agent is started with an empty file of its own in the state folder, which survives a restart of the computer, and an environment only links it to the secrets in the runtime folder. The secrets themselves never go in the state folder. Test: `backend/agents/test-env.test.ts`.
- `backend/agents/playwright.ts`, `backend/services/tickets/environment.ts`: Claude Code starts an MCP server that stopped again at its next call, so a session's Playwright is stopped to load a new environment. When it can't be, the agent is told not to type secret names, or one environment's password would go into another's page. Test: `backend/services/tickets/environment.test.ts`.
- `plugins/diagram-pane/hooks/pane.tsx`: a /clear goes on under a new session id with no session.start, and `claude -p` inherits TMUX_PANE, so a session with no tabs leaves the pane file alone. A session that ends leaves its diagrams in an `ended-` file, because dominusd may not be running then. Test: `plugins/diagram-pane/hooks/register.test.tsx`.
- `backend/daemon/diagrams.ts`: with diagrams.removeOnClose on, a closed session's diagrams are hidden at once but deleted only after 10 minutes off the board, because jobs are listed late after a start and a scan can miss one. Test: `backend/daemon/diagrams.test.ts`.
- `desktop/src/renderer/drawing.ts`: a diagram is copied through a data: URL, because Chromium taints a canvas drawn from a blob: SVG that holds a foreignObject, as Mermaid's labels do. It is drawn on the app's background, because its text is light and the PNG on disk is transparent.
- `backend/agents/trust.ts`: `.claude.json` is changed only under Claude Code's own lock, the `.claude.json.lock` folder, which counts as stale after 10 s. Without it a running session could lose its own write.

## Forges and other tools

- `backend/core/forge.ts`, `backend/services/monitors/forge.ts`: a failed call keeps its stdout, because `gh api graphql` exits 1 when its answer holds errors beside data. A host keeps its port, because `--hostname` needs it. Test: `backend/services/monitors/forge.test.ts`.
- `backend/services/watchers/pr-forge.ts`, `backend/services/watchers/pr-lock.ts`: GitHub's combined status lists only 30, so a commit with more is paged, and GraphQL logins lack REST's `[bot]` suffix. The lock files `<base>.lock` and `<base>.lock-holder` must not end in `.json`, or `stateFiles` counts them as a session's state. Test: `backend/services/watchers/pr.test.ts`.
- `backend/services/proposals/attachments.ts`, `backend/services/proposals/forge.ts`: a GitHub picture goes to `uploads.github.com/user-attachments/assets`, the endpoint `gh --attach` uses, which GitHub doesn't document. It takes pictures up to 10 MB, wants write access to the repo and isn't on Enterprise Server, so elsewhere pictures are only shown in Approvals. A comment with any other file always asks, because an upload can't be taken back. Test: `backend/services/proposals/attachments.test.ts`.
- `backend/services/proposals/babysit.ts`: a reply to any comment in a GitHub thread goes to the thread's first comment, because GitHub takes a reply only there. Test: `backend/services/proposals/babysit.test.ts`.
- `backend/services/proposals/review.ts`: a GitLab diff comment on a kept line names both the old and the new line, because GitLab needs both for it. Test: `backend/services/proposals/review.test.ts`.
- `backend/services/monitors/forge.ts`: GitLab approvals are read again after 5 minutes even on an unchanged PR, because an approval may not touch `updated_at`. Test: `backend/services/monitors/forge.test.ts`.
- `backend/services/watchers/logs-k8s.ts`: `kubectl logs -l` never picks up new pods, so the stream restarts when the pod set changes. `--tail=-1` stays, because with a selector kubectl shows only the last 10 lines.

## Desktop app

- `desktop/src/main/popaddress.ts`, `desktop/src/main/windows.ts`: `win:popOut` and `win:showMain` take only an address or route built from a fixed list, and at most 12 pop-outs are open at once. Never let them take a URL, a path or a hash, because any page they load gets the preload's calls. Test: `desktop/src/main/popaddress.test.ts`.
- `desktop/src/main/windows.ts`: GNOME ignores `focus()` on a window that isn't in front, so one still without the focus after 400 ms is hidden and shown again, which keeps its page and terminals. Nothing relies on window position or keep-on-top, because Wayland has neither. Test: `desktop/src/main/windows.test.ts`.
- `desktop/src/main/holds.ts`, `desktop/src/main/windows.ts`, `desktop/src/renderer/windows.ts`: an agent's terminal is drawn in one window at a time, because every view of a tmux session shares one size. A reload is a `did-start-navigation` to another document, not `did-start-loading`, which a pop-out's new hash fires too. Test: `desktop/src/main/holds.test.ts`.
- `desktop/src/renderer/api.ts`, `desktop/src/renderer/screens/logs/state.ts`: `go()` in a pop-out opens anything but its own page or session in the main window, so a pop-out keeps showing what it was opened for. Only the main window saves the Logs view, because every window shares one localStorage and a pop-out would overwrite it. Test: `desktop/tests/popout.test.mjs`.
- `desktop/src/main/main.ts`: IPC open handlers take only absolute paths, so a page can't name a file relative to the app's folder, and clipboard text is capped at 1 MB. The single-instance lock stays, so starting Dominus again only brings the main window back, even when only pop-outs are left. Test: `desktop/src/main/windows.test.ts`.
- `backend/agents/sandbox-host.ts`, `install.sh`: on Ubuntu, Claude Code's seccomp helper needs bwrap outside `bwrap-userns-restrict`, so the sandbox uses a root-owned bwrap copy with its own AppArmor profile, named by `sandbox.bwrapPath` in managed settings, the only place Claude Code takes it from. A sandboxed start is refused while that's missing and local sockets are closed, because every command would fail. Test: `backend/agents/sandbox-host.test.ts`.
- `desktop/src/main/pty.ts`, `desktop/src/main/ptybridge.py`: the bridge runs with `python3 -I`, so the user's PYTHONPATH and user site packages can't change what it imports, and its child closes fd 3 before exec so the program never holds the resize pipe. Every stream has an error handler, because an unhandled EPIPE from a closed terminal would crash the main process.
- `desktop/src/renderer/screens/terminal.tsx`: terminal ids carry a per-page prefix, so a reloaded page never takes output meant for the page before it. OSC 8 links use the custom handler, because xterm.js's own asks with confirm() and opens with window.open, which the app denies, and typed text waits for the program to stop drawing, or it lands before the prompt is ready.
- `desktop/src/renderer/mouse.ts`: tmux's mouse-mode bursts are collapsed and held until whole, or xterm.js leaves tmux in copy mode. Test: `desktop/src/renderer/mouse.test.ts`.
- `desktop/src/renderer/main.tsx`: `import 'preact/compat'` stays, because Preact 11 adds `px` to numeric style values only through compat.
- `desktop/src/renderer/ui.tsx`: clipboard images are read before the first await, because the paste event's clipboardData is empty once the handler yields. The scrim listens for keys in a layout effect, so it hears a key pressed as soon as its dialog is drawn.
- `desktop/src/renderer/ui.tsx`: Escape inside an open dropdown only closes its list. The list is part of the page, so the dialog around it hears the key too and has to ignore it. Test: `desktop/tests/newagent.test.mjs`.
- `desktop/src/renderer/screens/folderfield.tsx`: the list is a popover, or the dialog around it clips it. Tab goes into a folder only while one is highlighted, or a keyboard user could never leave the field, and a press on the list never takes focus, because losing focus closes it.
- `desktop/src/renderer/toasts.ts`: setTimeout and clearTimeout are called bare, never as `timers.set()`, because Chromium throws "Illegal invocation" when they run with another `this`.
- `desktop/src/renderer/screens/approvals.tsx`: each pushed file's diff is fetched on its own, because `backend/services/diff.ts` cuts the whole diff at 1 MB. A new head clears the files marked seen, so a file changed again is looked at again.

## Ghostty and tmux

- `ghostty/bin/ghostty-surface`: run_top copies btop.conf into a scratch folder before each btop start. btop writes its settings back to its config when it quits.
- `ghostty/config.ghostty`: `shell-integration = zsh` names the shell, because the command is ghostty-surface and Ghostty adds its shell features only when it sees a shell as the command. It is zsh whatever `$SHELL` is, so a bash user gets none.
- `ghostty/layout.conf`: destroy-unattached is turned on by the client-attached hook, not set at start. Layout sessions are built detached, so it would end each one before its window attached.

## Installer, tests and CI

- `install/get.sh`: the unpacked install.sh is run with stdin from `/dev/tty` when there is one. Under `curl | bash` stdin is the script itself.
- `backend/release/cli.ts`, `backend/agents/shared-settings.ts`: the dominus marketplace is the `current` link, and an update adds it again instead of updating it. Claude Code saves the path a session's `--settings` names, so a version's own folder there would keep `claude plugin update` on that version. Test: `backend/agents/shared-settings.test.ts`.
- `scripts/release.sh`: the GitHub Release is made as a draft with every file and published only after. Published at once, `releases/latest` could name a release whose files are still uploading.
- `test.sh`: the variables a git hook exports, such as GIT_DIR, are unset, or tests that run git in a temp folder would act on this repo. CLAUDE_CODE_SESSION_ID is unset and logs go to a temp folder, so test runs never tag or fill your real logs.
- `desktop/tests/harness.mjs`: after the app closes, what is left of Electron's process group is killed. A crashed Electron leaves zygotes that hold stderr open, and the test file would never end.
- `desktop/tests/xvfb.sh`: Xvfb picks its own display number with `-displayfd`. When the script guessed one, two runs at once could share a server, and the first to end closed the other's app.
- `tests/fuzz/api.mjs`, `tests/fuzz/offline.mjs`: the requests carry the user's own token, so they start agents, approve proposals and change Settings. The world they run in is what keeps them off the real machine: `offline.mjs` refuses every connection but the fake Jira's, git takes only file remotes, and each program dominusd could start is a fake or a stub that fails. A new program dominusd starts goes on `STUBS`.
- `tests/fuzz/guard.mjs`: a command runs in bash only after the guard allowed it, in a folder of its own with a fake token, so a gap shows as the token in its output. Never point it at a real home folder.
- `ruff.toml`: target-version is py310 because `desktop/src/main/ptybridge.py` runs on the first python3 on PATH, which is 3.10 on Ubuntu 22.04. The rules are listed one by one so a newer Ruff's default set changes nothing.
