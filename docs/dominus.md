# What Dominus does

Dominus keeps track of your Claude Code agents. One backend, `dominusd`
(`backend/`), watches every Claude session on the machine and serves what it
knows over an API on a Unix socket (`docs/api/openapi.yaml`). Two clients
draw it:

- **The desktop app** (`desktop/`, Electron): every agent by lane on its
  Board, each one's live terminal, shell, diagrams and changes in its Session,
  your PRs, pipelines and log watchers in Monitors, what agents propose in
  Approvals, your Jira sprint in Tickets, your todo list, and Settings.
- **The Agents widget** (`plasmoid/`, KDE Plasma 6 only): a chip in the panel
  that counts what needs you, with an inbox to answer it.

Claude's tabs run in **the Ghostty workspace** (`ghostty/`): each Ghostty window
is btop above a row of tmux tabs, on a tmux server of its own. dominusd finds
the Claude sessions in those tabs, marks each tab with its agent's state, and
the desktop app attaches to them. The workspace needs nothing else of
Dominus's, and is described in [`ghostty/README.md`](../ghostty/README.md).

What Dominus needs from Claude Code is one plugin, `dominus` ([below](#the-plugin)).

## Agents

dominusd's agent watch (`backend/daemon/watch.ts`) reads, once a second, Claude
Code's session files, the new lines of each transcript and the tab server's
panes. It sorts each agent into a lane: **Needs you** (a permission prompt, a
question, or a monitor that raised something), **Working**, **Done** (finished,
and until every file it changed is ticked Viewed in the Session's Changes tab,
as each file is now; one with nothing changed to review, until you look at it.
Settings › Agents › Done until set to opened goes back to looking alone) and
**Idle**, and gives every client the same
snapshot on `/v1/events`.

- **Where an agent runs:** in a tab of the Ghostty workspace, or in the
  background (`claude --bg`). New agent in the desktop app starts background
  agents; a Claude you start in a tab shows too.
- **Tab glyphs:** a tab running Claude carries its state's glyph and colour in
  the tab bar (▲ needs you, ✻ working, ✓ done, ○ idle, ◉ watching), which
  dominusd sets as the tab's `@agent` and `@agent_fg`.
- **Show in Ghostty:** for a tab agent, the desktop app's Session and the
  widget's Go switch the Ghostty window to its tab. The widget also brings that
  window to the front. A background agent opens in the desktop app instead.
- **Terminal and Shell:** the Session's Terminal tab attaches to the agent (a
  tab's session grouped with its tab, or `claude attach` for a background
  job, through `backend/bin/dominus-attach`). Its Shell tab is the agent's own
  shell, a session `term-<agent>` on the tab server (`backend/bin/dominus-term`)
  that outlives the view, so leaving the tab and coming back finds the same
  shell; closing the agent ends it.
- **Stopped agents:** a background agent left with no process (after a reboot)
  shows as stopped in Idle. Settings › Agents › Restart stopped agents restarts
  each once per login.
- **Changes:** the Session's Changes tab shows the agent's diff against main,
  uncommitted or one commit at a time, with notes on lines, and opens a file
  in the editor at a line (`dominus-editor --file <file> --line <n>`).

## Agents widget

A Plasma panel widget puts your agents beside the clock. It is the only alert:
Claude sends no desktop pop-ups (Ghostty's `desktop-notifications` is off).

- **In the panel:** a glyph and count per kind: ▲ needs you, ✗ broke (a monitor
  saw a failed job, an error, a crash or a conflict), ✻ working, ◉ watching (◌
  gone quiet) and ✓ done; ○ when nothing runs. Settings › Tray › Count picks
  which kinds it counts. A new ▲ or ✗ fills it with its colour for two seconds,
  and a ring stays around it until you open the inbox. Settings › Tray can also
  pop up a KDE notification (`notify-send`) and play a freedesktop sound, or a
  sound file of yours, for a new ▲ or ✗. When the tray command fails three
  times in a row, a red ! leads the counts, and the tooltip and the inbox say
  why and since when.
- **The inbox** (click it, or the shortcut you give it): every item in those
  sections, needs-you first, each with its buttons. **Allow** and **Deny**
  answer a permission prompt, only while it's on screen; **Go** takes you to
  the agent (above); **Open Dominus ↗** opens the desktop app. A row about
  something on GitHub or GitLab ends with a ↗ link that opens it in the
  browser. `j` / `k` move, `↵` presses the first button, `1` / `2` / `3` the
  first three, `o` the link, `x` dismisses an item until it changes.
- **Notes:** a session can post something only it knows needs you, a fix
  ready to push or a finished rebase, as a ▲ item: the agent leaves it with the
  dominus MCP tool `add_note`, which dominusd writes to
  `$XDG_RUNTIME_DIR/agent-hub/notes/` (`backend/services/notes.ts`), and the
  watchers write theirs there too. Go or `x` clears it, and it's dropped after
  a day.
- **Babysit proposals:** anything a babysitter wants to do under your name
  waits as a row with its own buttons: a reply **Post**, **Edit** and **Skip**;
  a push **Push**, **Review** and **Go**; a manual job **Run** and **Skip**; a
  flaky job, under ✗ broke, **Retry** and **Go**. Edit and Review open the
  desktop app's Approvals. A proposal that failed when it ran stays as a ✗ row
  to **Try again**, Go to, or dismiss. See [Approvals](#approvals).
- It reads and acts through `plasmoid/tray/dominus-tray` (`plasmoid/tray/tray.ts`),
  a client of dominusd's API (`GET /v1/tray`, `POST /v1/tray/act`,
  `POST /v1/desktop/open`), so handling an item in one client clears it in the
  other. Its polls keep dominusd running; when dominusd won't start within 5 s
  the widget says it's down.

### Setting the widget up

`./install.sh --links` links the widget's folder, `plasmoid/dev.dotfiles.agents/`,
to `~/.local/share/plasma/plasmoids/dev.dotfiles.agents` as one link
(`install/links.sh`), when the walkthrough's KDE tray widget box is ticked.
Plasma refuses a widget whose files are links that lead outside its folder, so
it is one link to the folder. Check that Plasma sees it:

```bash
kpackagetool6 --type Plasma/Applet --show dev.dotfiles.agents
```

Then put it in the panel, once:

1. Right-click an empty part of the panel and choose **Add Widgets…**.
2. Type **Agents** in its search box.
3. Drag the **Agents** card onto the panel, left of the system tray. It shows
   as a small dark chip: `✻2` with two agents working, `○` with none.
4. Give it its shortcut: right-click the chip, **Configure Agents…**,
   **Keyboard Shortcuts**, set **Meta+A**. Set it there rather than over
   D-Bus, which can crash KWin.

Plasma loads the widget's files when its panel starts, so after changing them,
restart the panel: `systemctl --user restart plasma-plasmashell` (windows stay
open). Each snapshot starts Node, so the widget asks for one at Settings ›
Tray's poll interval (2 s) only while its inbox is open, something needs you or
a button's act is settling, and every 10 s otherwise.

If the chip shows **"Sorry! There was an error loading dev.dotfiles.agents …
package does not exist"**, the folder isn't one link: run `./install.sh
--links`, then restart the panel.

## Approvals

An agent the hub starts, a PR babysitter (`/pr-babysit`), a pipeline watcher
(`/pipeline-watch`) or a ticket agent (`/dominus:ticket-work`), never sends
anything under your name itself. It
proposes, dominusd runs exactly what it proposed once you approve, and anything
that goes wrong goes back to the agent:

1. **The agent proposes.** It calls a dominus MCP tool: `propose_reply`,
   `propose_push`, `propose_retry`, `propose_manual`, `propose_deploy` or
   `propose_move`, ticket-work's `propose_open` (push the ticket's branch and
   open its PR or MR), review's `propose_comment` (on a line) and
   `propose_general_comment` (on the whole PR or MR), test's `propose_jira`, or a
   pipeline watcher's `propose_notice` (a failure it can't fix or retry, which
   you read and dismiss). A retry, a manual job or a deployment names a PR, or
   a pipeline outside one.
   dominusd (`backend/services/proposals/`) reads from the forge or git what
   will run and writes one JSON file to `$XDG_RUNTIME_DIR/agent-hub/approvals/`
   with the whole action. A newer proposal of the same thing from the same
   agent replaces the older one.
2. **You approve** in the desktop app's Approvals or the widget, after editing
   a reply if you like, or dropping commits from a push. A review comment
   shows its context under it, for you only and never posted: why the agent
   makes it, with each `path:line` it names opening on the forge at the
   commit the comment was read on.
3. **dominusd runs it** (`POST /v1/proposals/{id}/approve`): one `gh api` /
   `glab api` POST for a reply, a retry, a manual job or a deployment, and for
   a push, a check that the worktree is still where it was proposed and that
   the remote branch is still at the lease (`git ls-remote`), then `git push
   --force-with-lease`. Opening a PR or MR is that push, the branch new or only
   moved forward, then one `gh api` / `glab api` POST against the default
   branch; a push the remote rejects opens nothing. A Jira comment dominusd
   posts with the token in `.env`.
   Every step runs in a process group that the approval's deadline stops whole,
   and nothing that sends starts with under 90 s left.
4. **The babysitter hears about it.** `dominus-watch-pr` prints an `[approval]`
   event for each settled proposal of its session: approved (with the reply as
   you edited it), rejected, failed and why, or handed back. An agent with no
   watcher (a reviewer, a tester) waits with the `wait_for_proposal` tool.
   Dropping commits from a push, and moving commits onto a head someone else
   pushed, are always handed back. A proposal whose session has ended goes a
   minute later (`backend/agents/orphans.ts`).

Nothing is approved that you weren't shown. The widget offers Post only for a
reply short enough for its preview, and Push only for a push that takes
nothing off the branch; anything else opens in the desktop app's Approvals
first. `approve` checks again before it runs: a push that the worktree, the
lease or the commits it removes no longer match is refused; a job whose commit
is no longer the PR's head isn't run.

Settings › Approvals says which kinds run without asking: a retry (once per
job), moving commits after a push, a GitLab manual job (never one whose name or
stage says deploy, release or prod), a push, opening a ticket's PR or MR, and
replies. Each can also be set
to `agent`: the agent that proposed one may then approve it itself with the
`approve_my_proposal` tool. A job that deploys, a push that takes commits off
the branch, a GitHub deployment, a review comment and a Jira comment always
ask.

### Pipelines you start

While Settings › Pipelines' Watch every one is on, dominusd looks every two
minutes for the pipelines and Actions runs you triggered (a push, a tag, a
merge or a manual run, never a scheduled one) on the forges switched on in
Settings › PRs, in the projects Settings names, those of your open PRs and
those you have a clone of (`backend/services/monitors/autowatch.ts`). Each one
still running and under half an hour old gets a `pipeline-watch` monitor,
once: a watcher you stop isn't started again, and a PR's pipeline whose PR a
babysitter watches is left to the babysitter.

The watcher reads each failed job's log and sorts it. A flaky or infra
failure is retried without asking, once per job, while Retry flaky jobs is on,
and proposed for you when it's off or the job fails again. A code failure on a
branch with an open PR becomes a local fix commit and a proposed push. A code
failure in merged or released code, and one that isn't code (a setting, a CI
variable or secret, a permission, a quota), become a notice in Approvals with
the job, its link, the log line and the suggested fix. Manual jobs and
deployments wait in Approvals and never run on their own.

## Review agents

With Settings › PRs › Start on review requests on (off by default), each PR
refresh starts one review agent, `/dominus:review <PR> --feedback`, on every
open PR or MR on a switched-on forge that you're asked to review. Each PR gets
one, once: `review-agents.json` in the monitors folder remembers which, and a
new push doesn't start another. dominusd fetches the PR's head into your clone
and puts a detached worktree on it, under `.claude/worktrees/review-…`, and
the agent starts there with Tickets' reviewer's model, effort and mode.

The agent is read-only, by its settings and not only its prompt
(`backend/agents/read-only.ts`): the file tools are denied, its shell runs in
the sandbox with the clone closed to writes, and the git, gh and glab
commands that commit, push, check out or post are denied. Its findings reach
the PR only as proposals: a `comment` on a line, or a `general` comment on
the PR or MR as a whole. Both always ask.

A PR or MR with no clone on this machine gets no agent; its row in Monitors
says so, and it's looked at again each refresh.

## Images

The desktop app's New agent, Todo and Monitors fields an agent reads take
pasted images. Each is saved under `~/.local/state/agent-hub/images/`, in
`agent/` or `todo/` (`backend/core/images.ts`), and the prompt shows it as
`[Image #n]`. `claude`'s command line can't attach an image, so the agent's
prompt ends with each image's path and asks it to read them with its Read tool.
A todo keeps its images in the store; `dominus-todo file --image <path>…` takes
them from the command line. dominusd removes an agent's images a month after,
and a todo's once no todo names them for a day, as it starts.

## Diagrams

Diagrams come from the diagram-pane mod (`plugins/diagram-pane/`, the
`diagram-pane@dominus` plugin that `./install.sh` installs), which renders each
one to a PNG and writes each session's diagrams to a file for its tmux pane, or
for its job when it runs in the background, under
`~/.cache/claude-diagram-pane/panes/`. dominusd reads those files
(`backend/services/diagrams.ts`) for the desktop app's Diagrams screen; the
format is in the mod's README.

## Install

`./install.sh` sets it all up. Its walkthrough (`install/walkthrough/main.ts`)
asks five pages the first time: What to install (the desktop app, and the KDE
tray widget, which only Plasma 6 can tick), Editor (only with the desktop
app), Restart stopped agents, Default folder and Sandbox (whether the agents
Dominus starts run in Claude Code's sandbox, which adds `bubblewrap` and
`socat`). It saves them to Settings and `~/.config/dominus/install.json`, and
asks again only with `--reconfigure` or when a question was added since. Then
it lists what's missing the way apt does: `tmux`, `jq` and `imagemagick`
always, Claude Code, the plugin, the `diagram-pane` plugin, and the desktop
app (`install/walkthrough/plan.ts`). It installs nothing until you approve.

The desktop app is built in the checkout (`npm ci` in `desktop/`, a build
into `desktop/dist`) and installed as a copy outside it, in
`~/.local/share/dominus-desktop`: `npm pack` of `desktop/` and Electron's
binary folder, one folder per version, with `current` naming the one in use.
`~/.local/share/applications/dominus.desktop` runs that copy, so editing
`desktop/` or switching branch changes nothing until the next update. Once its
packages are current, a later run only builds and installs it again, with
nothing to approve; unticked, its launcher and the installed copy are taken
away. `./install.sh --desktop` does the desktop app alone, and is how to
update it: it prints the version it replaced and the one it installed. A
failed build leaves the version in use as it was. An open window keeps
running its version (the one replaced is kept); the new one starts at the
next launch.

`./install.sh --links` makes the links (`install/links.sh`):

- `~/.local/share/dominus` to this checkout, one link, through which the
  plugin, its skills and the widget run the backend's scripts
  (`~/.local/share/dominus/backend/bin/…`);
- the widget's folder (above).

A folder already in the way is moved to
`~/.local/state/dominus/backups/<timestamp>/`, outside the checkout. The
Ghostty workspace isn't installed from here: see
[`ghostty/README.md`](../ghostty/README.md#install).

## The plugin

What Dominus needs from Claude Code is one plugin, `dominus` in `plugins/dominus/`:
the `pr-babysit`, `pipeline-watch`, `log-watcher`, `todo`, `ticket-work`,
`review` and `test` skills, the references they share
(`plugins/dominus/references/`), the hooks below (`plugins/dominus/hooks/hooks.json`,
with the code they share in `plugins/dominus/lib/ts/`), and the `dominus` MCP
server. The plugin's manifest (`plugins/dominus/.claude-plugin/plugin.json`,
`mcpServers`) starts the server for each session as
`~/.local/share/dominus/backend/bin/dominus-mcp` (`backend/mcp/`), and it is
how an agent reaches Dominus (`docs/architecture.md`).

The hooks:

- **SessionStart:** `dominus-claude-start` saves where Node.js and `claude`
  are, for the scripts a desktop's own PATH leaves without them.
- **Stop** and the `permission_prompt` notification: `dominus-claude-ping`
  rings the tab's bell, which turns the tab red if you're on another, unless
  Settings › Tray › Tab bell is off.
- **PreToolUse** (EnterWorktree, and Bash running `git worktree add`):
  `plugins/dominus/hooks/fetch-before-worktree.sh` fetches the remote first, unless
  Settings › New agent › Fetch before a worktree is off.
- **PreToolUse** (Bash and the file tools): `plugins/dominus/hooks/approval-guard.ts`
  (run on Node 26 through `dominus-hook`, which refuses the call when it can't
  run) keeps agents off dominusd's API socket and its tokens, off writing the
  store of minted tokens and Settings, and off reading the `.env` that holds
  the Jira token, so only you approve a proposal.
- **PreToolUse** (the Jira tools that move, edit or comment):
  `plugins/dominus/hooks/ticket-guard.ts` holds a ticket, review or test session to
  its skill's tracker rules.

As plugin skills, Dominus starts them as `/dominus:pr-babysit` and so on
(`backend/core/hub-skills.ts`); what reads a prompt back also knows the bare
`/pr-babysit` of sessions started before the plugin. After a pull that changes
`plugins/dominus/`, run `./install.sh` again, which updates Claude Code's copy, then
`/reload-plugins`.

## Trying a worktree's changes

`~/.local/share/dominus` points at the main checkout, so the plugin and the
widget run the main checkout's backend. To try a worktree's:

- **dominusd:** stop it (`kill "$(cat "$XDG_RUNTIME_DIR/agent-hub/dominusd.pid")"`)
  and start the worktree's, `<worktree>/backend/bin/dominusd`. Clients use
  whichever answers on the socket. Stop it again when you're done, and the
  next client starts the main checkout's.
- **The desktop app:** run it from the worktree's `desktop/` (`npm start`),
  with `DOMINUS_REPO=<worktree>` so it starts and finds that worktree's
  scripts.
- **The Ghostty workspace:** see [`ghostty/README.md`](../ghostty/README.md).

## Limits

- **Answering a prompt** works for tab agents, and only while the prompt is on
  screen. A background agent's prompt is answered in its session.
- **Go in the Agents widget** brings the Ghostty window whose title names the
  tab's window to the front; Wayland lets no app raise another's window, so it
  asks KWin.
- **Sessions outside the tab server** (Claude in another terminal or another
  tmux) show in the desktop app, but have no terminal there.
