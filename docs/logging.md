# Logging

Every part of Dominus (dominusd, the desktop app's main process, the tray,
the bin scripts, and the watchers, plugin hooks and MCP server that feed
them) logs the same way, to files you can search with `grep` and `jq`. The owner's global
`CLAUDE.md` (its Logging section, kept in the jstack repo as
`config/CLAUDE.md`) has the rules in short; this page is how they apply here.

## The line

```
2026-11-09T21:14:03.120Z INFO tray: approval ran {"id":"1794-retry","kind":"retry","ok":false,"exit":1,"ms":312}
```

`<UTC time> <LEVEL> <component>: <message> <json>`, one event per line:

- **time**: UTC, ISO 8601 with milliseconds.
- **LEVEL**: `DEBUG`, `INFO`, `WARN` or `ERROR`.
- **component**: which program wrote it, the same as the log file's name
  (`dominusd`, `tray`, `desktop`, `watch`, `client`, `todo`, `term`, `approvals`, `mcp`,
  `watch_pr`, `watch_pipeline`, `watch_logs`, `approval_guard`, `ticket_guard`, …).
- **message**: fixed text saying what happened. No values and no `{`.
- **json**: one object with every value, always last on the line. `{}` when
  there's nothing to add.

### Field names

Use these for the same thing everywhere:

| Key | What |
|---|---|
| `ms` | how long it took, in milliseconds |
| `ok` | whether it worked |
| `err` | the error's message |
| `stack` | the error's stack, at `error` level |
| `exit` | a process's exit code |
| `cmd` | an argv, as an array |
| `id` | the agent, proposal, todo or job acted on |
| `pid` | a process id |
| `path` | a file or folder |
| `key` | a setting or key binding |
| `claude_session` | the Claude session the program runs under (`$CLAUDE_CODE_SESSION_ID`), added to every line by all three loggers when it's set; named as in proposals, notes and watch state files, which record it too |

Anything else is camelCase.

## Levels

| Level | When | Example |
|---|---|---|
| `error` | Something failed that the user will notice | an approval didn't run, a view crashed |
| `warn` | Something failed but fell back or will retry | a settings file didn't parse, an API call will be retried |
| `info` | An action or a change of state | an agent started, a monitor stopped, a push was approved |
| `debug` | Detail, off by default | each tick, each poll, the start of every operation |

Logs at `info` and above are always written. `debug` is written only when
`AGENT_HUB_DEBUG=1`, or `AGENT_HUB_LOG_LEVEL=debug`, is set for the program.
`AGENT_HUB_LOG_LEVEL` can also raise the bar (`warn`, `error`).

## Entry and exit

Wrap operations worth tracing in a span. It logs the start at `debug`, the
end at `info` (or the level you give) with `ms`, and a failure at `error`
with `err` and `stack`, then rethrows:

```js
await log.span('approval run', { id: p.id, kind: p.kind }, () => kind.run(p, cx))
```

On paths that run every second or more often (the watch's tick, the tray's
snapshot, a watcher's poll), use `level: 'debug'` so the
span costs one comparison when debug is off. A caller that logs the failure
itself, at the level it deserves (a poll that's retried is a `warn`), passes
`failLevel: 'debug'` so it isn't also logged as an error.

## Where logs go

`$XDG_STATE_HOME/agent-hub/logs/<component>.log` (`~/.local/state/…`), or
`$AGENT_HUB_LOG_DIR` when set. A sandboxed agent may not write that folder:
its own scripts fall back to `$AGENT_HUB_SANDBOX_LOG_DIR` (`…/agent-hub/sandbox-logs`,
set by `agents/sandbox.ts`) when it refuses them, so nothing outside the
sandbox ever writes a folder an agent could fill with links. Only a plain
file is appended to, never a link or a FIFO. A file past 1 MB is renamed to
`<component>.log.1`, replacing the one before, so each component keeps at
most about 2 MB.

Logs never go to stdout or stderr: the desktop's terminals draw on them, a watcher's
stdout lines become Monitor events in Claude's conversation, a hook's output
goes into Claude's context, and the tray reads the tray command's stdout as
JSON. A logger that can't write its file stays quiet rather than break the
program.

## The loggers

| Part | Module | Use |
|---|---|---|
| Node | `backend/core/log.ts` | `const log = logger('tray'); log.info('approval ran', { id, ok, ms })` |
| The plugin's hooks | `plugins/dominus/lib/ts/log.ts` | `const LOG = logger('approval_guard'); LOG.warn('contract unreadable', { err: e })` |
| Bash | `backend/bin/lib/log.sh` | `ah_log warn tray "poll failed" exit "$?"` |

The plugin keeps a logger of its own because Claude Code runs the hooks
from a copy of the plugin's folder, which can't import `backend/`. All three
write the same line, and `tests/contract/log-format.test.mjs` checks that
they do. The Ghostty workspace (`ghostty/bin/lib/workspace.sh`) writes the
same line too, from its own shell, to `~/.local/state/ghostty-layout/logs/`.

## Reading them

```bash
tail -f ~/.local/state/agent-hub/logs/*.log                  # everything, live
grep -h ' ERROR ' ~/.local/state/agent-hub/logs/*.log         # every error
grep -h 'approval ran' ~/.local/state/agent-hub/logs/tray.log | sed 's/^[^{]*//' | jq 'select(.ok == false)'
```

## Never log

Tokens, environment values, auth headers, or the body of a file that may hold
secrets. Log that something was missing (`{"var":"GITHUB_TOKEN","set":false}`),
never its value.
