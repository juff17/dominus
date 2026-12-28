# Constraints

Lasting rules about safety and policy that no tool can check. `npm run constraints -- <files>` prints the ones for the files you are changing.

A rule here is a warning, not a law. When its reason no longer holds, change the code and delete the rule in the same commit.

This page stays short, because a rule nobody tests goes stale. Before you add one, make it a type, a lint rule or a test, with the reason in the message. How the code works today, what an outside tool does this month, a known bug and a number someone picked don't belong here. `npm run check` fails past 15 rules, or when a rule names a file or a piece of code that is gone.

## Files agents can write

Sandboxed agents can write their own working folder, git config included, and the paths under `allowWrite` in `backend/agents/sandbox.json`. dominusd runs outside the sandbox, so treat what it reads from any of them as hostile. State that makes dominusd run something, or use the user's login, goes in a folder `denyWrite` closes.

- `plugins/diagram-pane/render/draw.mjs`: the drawing can come from anything an agent read, so it must not run script, read a local file or reach the network. The text match in `checkSvg` can miss a spelling, so the page's own limits and Chromium's sandbox have to hold without it.
- `backend/services/approval-history.ts`: agents can write this file, so use it to show or narrow things, never as proof that the user approved something. Check anything that will be sent or deleted against the forge first.

## Privacy and permissions

- `backend/services/logs/kube.ts`, `backend/services/logs/hub.ts`: kubectl runs with the user's login for any agent, sandboxed ones too. Only run commands that read, and call `allowed()` first in a new entry point, because nothing below it checks the context.
- `backend/services/dictation/`, `desktop/src/renderer/dictation/`: what someone says is private. Never write audio or words to disk, and never put them in an error message, because errors are logged and shown.
- `desktop/src/main/main.ts`, `desktop/src/main/permissions.ts`: Electron allows every permission request that has no handler. A feature that needs another permission allows it for the app's own page only, with a test.
- `desktop/src/main/popaddress.ts`, `desktop/src/main/windows.ts`: a window opens only an address built from a fixed list, never a URL, a path or a hash a page sends, because any page it loads can call the main process.
- `plugins/dominus/lib/ts/guard-searches.ts`, `plugins/dominus/lib/ts/guard-words.ts`: the guard reads a command's text, never the files it names. Only the sandbox's read rules cover those, so never loosen them because the guard covers a path.

## Approvals and prompts

- `backend/agents/proposals.ts`: `withProposalLock` works only for short, synchronous work. Give it an async function, take it again inside itself, or run an approval under it, and the lock is lost without an error.
- `backend/core/prompts/shared.ts`, `backend/core/prompts/ticket.ts`: the user can swap the work skill, so a fixed rule here says only what must come out, and where. How to do the work goes in the skill, and advice the user may drop goes in `GENERAL`, which they can edit.

## Waiting for a test

- `install/get.sh`: under curl | bash, stdin is the script itself, so install.sh must take its answers from the terminal.
- `backend/bin/dominus-watch-*`, `backend/services/watchers/shared.ts`: stopping a watcher must reach Node and leave through its `onExit` cleanups, or its lock stays behind.

## Tests

- `tests/e2e/`, `desktop/tests/`: add todos to a running world with `addTodos`, never by writing the file. The filer is its own process, and its next write drops an item added without the store's lock.
- `tests/fuzz/`: fuzzers run the real code, and commands the guard allows really run. Start them only through run.mjs, never with your own environment. A new way to start a program, open a link or reach a socket needs a stand-in first, or the fuzzer uses the real one.
