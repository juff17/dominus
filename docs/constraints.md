# Constraints

Traps the code can't show and no tool can check. `npm run constraints -- <files>` prints the ones for the files you are changing, and `npm run check` fails when a rule names a file that is gone.

A rule here is a warning, not a law. When its reason no longer holds, change the code and delete the rule in the same commit.

Before you add one, make it a type, a lint rule or a test if you can, with the reason in the message. Then it doesn't belong here. Otherwise write the mistake someone would make and why it hurts, and say when the other way is right, if it sometimes is. How the code works isn't a constraint, and neither is a number someone picked.

## Files agents can write

Sandboxed agents can write `~/.cache` and `~/.local/state/agent-hub`, except the paths under `denyWrite` in `backend/agents/sandbox.json`, and dominusd runs outside the sandbox. Treat what it reads from a writable path as hostile. A new state file that makes dominusd run something or use the user's login goes in a closed folder, such as `monitors`.

- `plugins/diagram-pane/render/draw.mjs`: the SVG or Mermaid text can come from anything an agent read, so it must not run script, read a local file or reach the network. The refusals in `checkSvg` are a text match and can miss a spelling. The page's CSP, the cancelled requests and `sandbox: true` are what hold, so keep all three. No test covers them.
- `backend/services/approval-history.ts`: agents can write this file, so use it to show or narrow things, never as proof that the user approved something. Check anything that will be sent or deleted against the forge first, as `backend/services/proposals/retract.ts` does.

## Logs

- `backend/services/logs/kube.ts`, `backend/services/logs/hub.ts`: dominusd runs kubectl with the user's login for any agent, sandboxed ones too. The functions in kube.ts don't check the context, so a new entry point calls `allowed()` first. Keep it to commands that only read.
- `backend/bin/lib/logs-wait.ts`, `backend/core/prompts/logs.ts`: a watcher waits with a background Bash command that exits when there is news. Claude Code's Monitor tool ends after 30 minutes at most, so a quiet watch would spend a turn each time to start it again. If that limit goes, Monitor is fine, but the logs gate must allow it.
- `backend/services/logs/watchers.ts`: close a live session before resuming it, because `claude --bg --resume` on a running session starts a second copy.

## Dictation

- `backend/services/dictation/`, `desktop/src/renderer/dictation/`: what someone says is private. Never write audio or words to disk, and never put them in an error message, because engine errors are logged and shown.
- `backend/services/dictation/engine.ts`: half a second of silence goes before every part, because without it the model drops or garbles the first word.
- `desktop/src/main/main.ts`, `desktop/src/main/permissions.ts`: Electron allows every permission request that has no handler, so keep both the request and the check handler. A feature that needs another permission adds it to `permissions.ts` with a test, for the app's own page only.

## Approvals, hooks and guards

- `backend/agents/proposals.ts`: `withProposalLock` is synchronous and goes stale after 2 seconds. Don't pass it an async function, take it again inside itself, or run an approval under it: each one loses the lock without an error. An outcome that can't get the lock is still saved, on purpose.
- `plugins/dominus/lib/ts/guard-searches.ts`, `plugins/dominus/lib/ts/guard-words.ts`: the guard reads a command's text, never the files it names, so `xargs cat < list` gets past it. Only the sandbox's read rules stop that, so never loosen those because the guard covers a path.

## Processes and ordering

- `backend/bin/dominus-watch-*`, `backend/services/watchers/shared.ts`: Claude Code's Monitor sends SIGTERM to the wrapper, so it must reach Node (`exec` does that), and the watcher must leave through `process.exit`, or its `onExit` cleanups, such as freeing its lock, never run.
- `backend/daemon/dominusd.ts`: on new code, the socket and pid file go before API requests drain, so the next copy can start at once. An idle stop drains first. With a session connected, dominusd doesn't stop for idleness, and after new code it starts the next copy itself, because an MCP call over HTTP can't. It runs from the home folder, since what it starts inherits its folder and the client's may be deleted.
- `backend/bin/dominus-term`: close the lock's file descriptor before any command that can start the tab server, or the server inherits it and holds the lock for its whole life.
- `backend/mcp/caller.ts`: find an Antigravity session by its process's program, not its session file: it can start the MCP server before its hook has written one.

## Claude Code and GitHub

- `backend/agents/launch.ts`: a changed rule doesn't reach an open conversation, even on `--resume`, until it's compacted, because Claude Code reuses the system prompt from its first request. To test new wording, start a new session or pass `--system-prompt-snapshot off`.
- `backend/core/prompts/shared.ts`, `backend/core/prompts/ticket.ts`: the user can swap the work skill, so a fixed rule here says only what Dominus needs with any skill: what must come out, and where. How to do the work goes in the skill. Advice the user may drop goes in `GENERAL`, which they can edit.
- `backend/agents/playwright.ts`, `backend/services/tickets/environment.ts`: stopping an MCP server doesn't restart it in a background or interactive session: Claude Code marks it failed and drops its tools. Only `claude -p` starts it again at the next call, so test MCP behavior with `--bg`. `/mcp reconnect` replaces a running server.
- `backend/services/proposals/forge.ts`: `uploads.github.com/user-attachments/assets` works but GitHub doesn't document it, so its docs won't confirm it. If uploads start failing, check whether it changed.

## Desktop app

- `desktop/src/main/popaddress.ts`, `desktop/src/main/windows.ts`: `win:popOut` and `win:showMain` take only an address or route built from a fixed list. Add a new kind of window to that list, and never pass a URL, a path or a hash through, because any page a window loads gets the preload's calls.
- `desktop/src/main/windows.ts`: a window that `focus()` doesn't bring forward (seen on GNOME) is hidden and shown again, never closed and reopened, which would lose its page and terminals. Wayland lets an app set neither its position nor keep-on-top, so a feature can't depend on them.
- `desktop/src/main/holds.ts`, `desktop/src/renderer/windows.ts`: an agent's terminal is drawn in one window at a time, because every view of one session shares one size and a second would resize the first.
- `desktop/src/main/pty.ts`: every pipe the app writes to needs an `error` handler, because writing to a terminal that just closed fails with EPIPE, and unhandled that stops the whole app.
- `desktop/src/renderer/screens/terminal.tsx`: keep the page's own prefix in terminal ids, or a reloaded page can take output meant for the page before it. Keep `linkHandler`, because xterm.js's own asks with confirm() and then window.open, which the app denies. Text typed for the user waits until the program stops drawing, or it lands before the prompt is ready. Zoom keys call `preventDefault`, or Electron's menu could zoom the page too.
- `desktop/src/renderer/drawing.ts`: load a diagram into the canvas from a data: URL, not a blob: one. Chromium taints a canvas drawn from a blob: SVG with a foreignObject, which Mermaid's labels use, and then the copy fails.
- `desktop/src/renderer/ui.tsx`: in Seg and Radios the one-line version stays in the page, hidden, after it folds. Its width is what tells when the line fits again, so rendering only one of the two would leave it folded for good.
- `desktop/src/renderer/ui.tsx`: read every pasted image from `clipboardData` before the first await, because it is empty afterwards. Scrim and useEscape add their key listener in a layout effect, or a key pressed as the dialog opens is missed.
- `desktop/src/renderer/screens/folderfield.tsx`: the list is a popover, or the dialog around it clips it. Tab is taken only while a folder is highlighted, or a keyboard user could never leave the field. A press on the list must not move the focus, because losing it closes the list before the click lands.

## Ghostty and tmux

- `ghostty/config.ghostty`: `shell-integration` names a shell because Ghostty can't detect one behind ghostty-surface. `detect` would turn its shell features off. It is fixed to zsh, so a bash user gets none.
- `ghostty/layout.conf`: destroy-unattached is turned on by the client-attached hook, not set at start. Layout sessions are built detached, so it would end each one before its window attached.

## Installer

- `install.sh`, `backend/agents/sandbox-host.ts`: Ubuntu's AppArmor profile for bwrap blocks the user namespace Claude Code's seccomp helper needs, so the sandbox runs a root-owned copy with its own profile. Its path goes in managed settings, because Claude Code ignores `sandbox.bwrapPath` anywhere else. The path, the profile and the settings file are named in both files and must match.
- `install/get.sh`: install.sh gets its stdin from `/dev/tty`, because under `curl | bash` stdin is the script itself and the walkthrough would read that as answers.
- `scripts/release-test/machine.sh`: `apparmor_parser` is a stub, because a container shares the host's kernel. A release test that passes says nothing about AppArmor or the sandbox: check those by hand, as `docs/release-testing.md` says.
- `ruff.toml`: keep target-version at the oldest python3 a supported Ubuntu ships (3.10, on 22.04), not the one here, because `desktop/src/main/ptybridge.py` runs on the user's own.

## Tests

- `test.sh`: a variable a test needs from outside goes on the list at the top, or it is unset. Add only ones that can't change a result or reach the user's own files.
- `tests/e2e/`, `desktop/tests/`: add todos to a running world with `addTodos`, never by writing the file. The todo filer is its own process, and its next write drops an item added without the store's lock.
- `desktop/tests/harness.mjs`: keep the kill of Electron's process group after `app.close()`. A crashed Electron leaves zygotes that hold stderr open, and the test file would never end.
- `tests/fuzz/box.mjs`, `tests/fuzz/api.mjs`, `tests/fuzz/offline.mjs`: the API fuzzer starts agents, approves proposals and changes Settings, so only its made-up world keeps it off the real machine. A new program dominusd starts goes on `STUBS` in `tests/fuzz/box.mjs`, or the fuzzer runs the real one. `offline.mjs` blocks TCP but not Unix sockets, so never give the world the path of a real one.
- `tests/fuzz/hooks.py`: add the token and `Dominus-Caller` as the request is sent, never in `before_call`. Schemathesis takes a header changed there as part of the case and may stop counting the case as invalid.
- `tests/fuzz/hooks.py`: the spec Schemathesis reads differs from ours on purpose. `Dominus-Caller` is dropped, because dominusd ignores it with the user's token and a wrong one would count as an invalid request that worked. Optional body fields may be `null`, but responses stay strict.
- `tests/fuzz/schemathesis.toml`: leave `extra-data-sources.responses` off. With it on, Schemathesis never sent a `DELETE` for something that existed before the run. `tests/fuzz/hooks.py` reuses ids from answers instead.
- `tests/fuzz/targets/guard.mjs`: commands the guard allows really run in bash. Run it only through `tests/fuzz/run.mjs`, which gives it a temp home and a fake token, never with your own environment.
- `tests/fuzz/stubs/register.mjs`, `tests/fuzz/targets/ipc.mjs`: the app's real `main.ts` runs here, with stand-ins only for `electron` and `node:child_process`. Another module that opens links or starts programs needs a stand-in too, or the fuzzer uses the real one.
