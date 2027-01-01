# Rules every skill shares

These hold in every skill that links here. The skill's own page adds what
is particular to it.

## Logins

Every `gh` and `glab` call uses the CLI's own login for the host, which the
user makes in a terminal with `gh auth login` or `glab auth login`. When a
call fails on auth, or a watcher ends with `[auth]`, pass on the command it
names (`gh auth login --hostname <host>` or `glab auth login --hostname <host>`)
and wait until the user says they have logged in.

- Never run `gh auth login`, `glab auth login`, `gh auth token`,
  `gh auth status` or `glab auth status` yourself.
- Never print a token, read a file that holds one, or ask the user to paste
  one.

## Session ids

A watcher remembers what it already told per session. It takes this
session's own id (`$CLAUDE_CODE_SESSION_ID`) by itself, the same id
Dominus gives the session's proposals and notes, so don't pass one. A new
session starts clean and tells everything again.

## Monitor stops after 30 minutes

Monitor ends a command after 30 minutes (`timeout_ms: 1800000`). When it
does, re-arm the same command. The watcher picks up where it stopped, so
nothing is lost or told twice. It may print a `[watch] resumed` line, or
nothing until there is news. Say nothing in the chat about either.

Keep re-arming until the skill's own last event, `[unwatched]`, or the user
says stop. A watch that runs for hours is fine. After `[unwatched]`, never
re-arm: the user stopped the watch from the desktop app's Monitors.

## Never `git stash`

The stash is shared by every worktree of the repo, so another session can
pop your changes, or you theirs. Set work aside with a commit instead.
