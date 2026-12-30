# Constraints

Lasting rules about safety and policy that no tool can check. `npm run constraints -- <files>` prints the ones for the files you are changing.

A rule here is a warning, not a law. When its reason no longer holds, change the code and delete the rule in the same commit.

This page stays short, because a rule nobody tests goes stale. Before you add one, make it a type, a lint rule or a test, with the reason in the message. How the code works today, what an outside tool does this month, a known bug and a number someone picked don't belong here. `npm run check` fails past 15 rules, or when a rule names a file or a piece of code that is gone.

## Files agents can write

Agents run as the user, with no sandbox. Deny rules and the approval guard read a command's text, so a script can write any file the user can, git config and Dominus's own state included. Treat what dominusd reads from a repo or its state folders as hostile, most of all where it makes dominusd run something or use the user's login.

- `backend/services/browser/chrome.ts`: dominusd runs this program outside the sandbox, on pages an agent picked. Only run one from a folder a sandboxed agent can't write, keep Chrome's own sandbox on, and drive it over the pipe, never a TCP port. Keep it away from the user's screen, session bus and desktop tools, or a page can open their mail app.
- `plugins/diagram-pane/render/draw.mjs`: the drawing can come from anything an agent read, so it must not run script, read a local file or reach the network. The text match in `checkSvg` can miss a spelling, so the page's own limits and Chromium's sandbox have to hold without it.
- `backend/services/approvals/history.ts`: agents can write this file, so use it to show or narrow things, never as proof that the user approved something. Check anything that will be sent or deleted against the forge first.
- `backend/services/data/late.ts`, `backend/services/data/import.ts`: versions before the database still write the old files, and the user may go back to one. Never delete, move or change those files, except in a rollback, or to answer a watcher from before the update.

## What Dominus watches

- `backend/agents/job-changes.ts`, `backend/agents/stopped.ts`: Claude Code is asked for its jobs only when a session comes or goes, or when one of the fields `markOf` compares changes in a job's file. A new field read from the list or the file goes there too, or its changes show up to 30 seconds late.

## Privacy and permissions

- `backend/services/logs/kube.ts`, `backend/services/logs/hub.ts`: kubectl runs with the user's login for any agent. Only run commands that read, and call `allowed()` first in a new entry point, because nothing below it checks the context.
- `backend/services/workspace/dictation/`, `desktop/src/renderer/dictation/`: what someone says is private. Never write audio or words to disk, and never put them in an error message, because errors are logged and shown.
- `desktop/src/main/main.ts`, `desktop/src/main/permissions.ts`: Electron allows every permission request that has no handler. A feature that needs another permission allows it for the app's own page only, with a test.
- `desktop/src/main/popaddress.ts`, `desktop/src/main/windows.ts`: a window opens only an address built from a fixed list, never a URL, a path or a hash a page sends, because any page it loads can call the main process.
- `plugins/dominus/lib/ts/guard-searches.ts`, `plugins/dominus/lib/ts/guard-words.ts`: the guard reads a command's text, never the files it names. Only the `Read()` deny rules in `backend/agents/claude-settings.json` cover those, so never loosen them because the guard covers a path.

## Approvals and prompts

- `backend/agents/proposals.ts`: `withProposalLock` works only for short, synchronous work. Give it an async function, take it again inside itself, or run an approval under it, and the lock is lost without an error.
- `backend/core/prompts/shared.ts`, `backend/core/prompts/ticket.ts`: the user can swap the work skill, so a fixed rule here says only what must come out, and where. How to do the work goes in the skill, and advice the user may drop goes in `GENERAL`, which they can edit.

## What a page remembers

- `desktop/src/renderer/endpoints.ts`: `useGotLast` can show an answer the backend has already said is out of date. Never fill a form, offer a choice or enable a button from it: use `useGotCurrent`, or `useGot` when even a change nobody has announced yet would do harm.

## Tests

- `tests/e2e/`, `desktop/tests/`: add todos to a running world with `addTodos`, never by writing the file. The filer is its own process, and its next write drops an item added without the store's lock.
- `tests/fuzz/`: fuzzers run the real code, and commands the guard allows really run. Start them only through run.mjs, never with your own environment. A new way to start a program, open a link or reach a socket needs a stand-in first, or the fuzzer uses the real one.
