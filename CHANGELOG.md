# Changelog

Every change adds a line under `## [Unreleased]`. `scripts/release.sh` turns it into the
release's version and date, and uses the section as the GitHub Release's notes.

## [Unreleased]

- Opening an older version of a ticket draft shows its notes as they stood at that version: v1 has
  only the agent's first comment, v2 adds your note and the reply that made it. Sending a note from
  an older version takes you back to the latest.
- Settings › Approvals has View every file before a push, on. Turned off, a push or a new PR or MR
  can be approved right away, without ticking every changed file Viewed.
- Write draft in Create ticket now takes you to the Drafts board, where the new draft shows as a
  card. It no longer opens the draft's panel.
- The Submit to Jira button on a ticket draft centers its label.
- Settings › Agents has Close ticket writers once their ticket is filed, off. Submitting a draft to
  Jira then closes the session that wrote it, as soon as it's idle.
- The Todo screen always lists every repo's todos: the All repos / This repo switch is gone. Group by
  repo still splits the list up.
- Approvals groups what waits for you by repo, then by the work it belongs to, so one MR's
  proposals sit together whichever agent raised them. Each group is named by its MR, ticket or
  branch, in the order set in Settings › Approvals › Name groups by, with the next name under it.
  A proposal's title bar shows the repo and that name above it, and its MR, ticket, branch,
  worktree and agent below it.
- Notes from your agents in Approvals open in the main pane when clicked, like a proposal, with the
  whole message, who sent it and Go to session, Dismiss and a link. Rows show two lines of the
  message. A note can now carry a detail line and a link (`add_note` takes `detail` and `url`), and
  pipeline watch notes fill them in with the run's summary and its page.
- A test server that can't start its socket now fails at once instead of waiting forever. The
  daemon log's `settings changed` line now records the new value of each switch, choice and
  number, so a setting turned off in the app can be traced to when it happened.
- When a ticket's worker starts, the hub assigns the ticket to you and moves it to the started
  column itself, and every ticket session gets the hub's own instructions for the facts, Approvals
  and proposals. A skill you pick for the worker, reviewer or tester in place of Dominus's is now
  held to the same ticket guards, so the README's checklist for those skills is gone.
- The known-repos list is served at `GET /v1/repos`, the source for every repo picker.
  `GET /v1/todos/repos` is gone.
- Start in a ticket's drawer now opens a short sheet where you can write a note for the agent. The
  note goes into its prompt after the ticket's facts. For a reviewer or tester, "+ Worker's session"
  adds a line that points the agent at the worker's Claude session transcript to read.
- Pre-commit runs only the lint, type check, `unit` and `hub` hooks. The `contract`, `api` and
  `mods` suites need tmux, Unix sockets or the `claude` CLI, so they failed in Claude Code's
  sandbox and slowed every commit. CI still runs them on every PR.
- The agent list's "Show N more" and "Show N older" toggles are muted gray instead of green, so
  they no longer pull the eye from the agent names. They brighten on hover.
- `./test.sh unit` passes inside Claude Code's sandbox, so sandboxed agents can commit. The 9
  tests that need Unix sockets are skipped there, with the reason, and every test now times out
  after 60 seconds instead of hanging.
- Sessions has a Monitors panel on the right that lists every monitor across your agents, grouped
  by what needs you. A click opens the monitor's session, × stops it, and the panel folds to a
  narrow bar that still shows how many are running. It opens by default on wide windows, starts folded on others, and is hidden on narrow ones.
- The Board's Working lane lists agents by title, A to Z, so cards stay put while they work. Before,
  each tool call moved that agent to the top.
- A ticket card keeps what happened after its session closes. Once its branch has a PR, the card
  shows that PR's worst fact (failed checks, changes asked, running checks, behind) or how many
  approvals it has, then merged or closed. Without a PR it says how the last session ended and
  when. The ticket drawer gets a Pull request section with its checks, reviews, branch and any
  attached monitors, and Reopen on an agent whose session closed resumes it in its worktree.
- Sandboxed commands no longer search your whole home folder for `.env` files before each one runs,
  which on a slower computer could make a 1 second command take a minute. The sandbox now hides
  `.env` files in the agent's folder, in its repo's main checkout and Dominus's own Jira login file.
  `.env` files in your other repos stay readable.

## [0.1.0] - 2026-12-13

- When `~/.local/bin` isn't on your PATH, the installer ends by saying so and how to add it, since
  `dominus` and `claude` aren't found until it is. On a new Ubuntu machine that's until your next
  login.
- The install review and README say what the installer changes in your Claude settings: it adds
  its plugins to `enabledPlugins`, and nothing else.
- With the sandbox on, the installer sets up its own bwrap whenever the system's can't make the
  user namespace Claude Code's sandbox needs. Before, it went by
  `apparmor_restrict_unprivileged_userns` alone, so on Kubuntu 26.04, where that's 0 but Ubuntu's
  bwrap profile still blocks it, every sandboxed command failed. The installer then checks its
  copy can, and the hub's check before a sandboxed agent starts tries both the same way.
- The install walkthrough asks whether you use GitHub, GitLab or both, and turns on Settings ›
  GitHub and Settings › GitLab to match. The review then checks only those logins.
- Settings › GitLab's hosts start with gitlab.com, as GitHub's start with github.com. GitLab is
  still off until you turn it on.
- The install review checks the gh or glab login only for GitHub or GitLab when it's turned on, so
  a new install no longer warns that glab is missing.
- Messages that say to run the installer name `~/.local/share/dominus/current/install.sh`, which
  is there in a release too, in place of `./install.sh` in a checkout.
- Settings › Agents has Close sessions once their PRs merge, and Settings › PRs has Remove the
  worktree after a merge, both off. Once a PR or MR is confirmed merged, the first closes each idle
  session whose every PR merged, and the second removes the babysit worktree and its branch when
  nothing in it is unsaved, or leaves a note in Approvals saying what would be lost.
- Settings › Agents has Delete a session's worktree when it closes, off. Closing a session in its
  own worktree, by hand or once its PRs merge, deletes the worktree and its branch. With unsaved
  work it asks in Approvals first: Delete removes it, Keep leaves it. Settings › Approvals' Delete a
  worktree with unsaved work can do it without asking.
- Settings › PRs' Start a PR monitor on new PRs has an Opened by list of usernames, with yours
  added when you turn it on. Add a bot like renovate[bot] or a teammate to start monitors on their
  PRs in the repos you work in. Taking away the last name turns it off with a warning.
- Settings has an Integrations group with a page each for GitHub, GitLab and Jira, in place of
  GitHub and GitLab under App and Tracker. Tracker's one-choice row is gone.
- Settings › GitHub and GitLab show each host's login: ✓ with the account and where its token is
  kept, or ✗ with the reason, with Re-check. Log in runs the gh or glab login in the terminal
  panel and checks again when it ends. An exported token in use, and a classic GitHub token
  missing `repo` or `read:org` (with Add scopes), are called out.
- Monitors' failed-host banner says what's wrong in words, with Log in or Install where that helps.
- A host that rate-limits Monitors isn't read again until the limit resets (GitHub's reset time,
  or 5 minutes for GitLab), and its last PRs and pipelines stay on screen.
- The Jira token is kept in the system keyring through `secret-tool` when it can be reached, with
  `JIRA_TOKEN_STORE=keyring` in `.env`. Without one it stays in `.env`, and Settings › Jira says so.
  Move to keyring moves a token saved before the keyring was there. Install adds libsecret-tools.
- Every login hint uses the same command as install, `glab auth login --use-keyring` for GitLab,
  and points at Log in in Settings.
- The Chrome option is gone: New agent has no Chrome switch, and testers no longer start with
  Claude in Chrome. Agents test in a browser through the Playwright plugin.
- The diagram-pane mod no longer draws its own pane inside Claude Code, and `/diagram-pane` is gone:
  diagrams show only in the desktop app's Diagrams.
- Settings › Editor offers VS Code, Cursor, VSCodium, Zed and Sublime Text, each opened at the
  line with its own flags, or any other editor by its command. Editors and terminals come from one
  list in `backend/settings/apps.ts`.
- Settings › Editor's Open setting is gone: the editor always opens the repo or worktree, or
  outside git the folder.
- Choice bars that don't fit turn into a menu instead of wrapping onto a second line.
- Settings › New agent's Recent folders shown is a dropdown.
- Rank folders by says most used instead of z.sh frecency, and its description says where it comes from.
- Settings › Tickets drops Team, which nothing read, and marks Team id and Cloud id optional.
- Settings › Todo and Settings › New agent have Before merging into main: ask, never merge, or
  open a PR or MR for you to approve. It applies to agents in their own worktree.
- Settings shows each number's unit beside it (seconds, minutes, hours, days), and Todo's filing
  limit and Keep done items for say what they measure.
- Settings › Repo finder moves into Settings › Tickets, the only screen that uses it.
- Settings › Approvals picks each action's mode with radio buttons.
- Settings shows a choice of up to 4 as radio buttons, and model, permission mode, effort and any
  longer list as a dropdown.
- The Tab bell is gone: Claude stopping or asking no longer rings the Ghostty tab's bell, and
  General › Tab bell and `dominus-claude-ping` are removed.
- American spelling: color, not colour, everywhere. The Code colors setting keeps what you
  saved under its old key.
- Settings descriptions start with a capital letter, and end with a period only when they have
  more than one sentence.
- Radio buttons that don't fit on one line stack into a column instead of wrapping.
- Settings › Tickets shows the board by name, with Pick a board… to search for another; its id
  stays hidden. The name is saved when a board is picked or read.
- Settings descriptions can put each case on its own line, and On and Off switches say what each
  does in bold.
- Setup steps, such as running ./install.sh after turning on the sandbox, show in a note under
  the description.
- Settings descriptions no longer name keys from the old terminal UI or command-line flags.
- Settings descriptions use no semicolons: they split into sentences or lines.
- Settings headings can carry a description: Repo finder's says it is a read-only agent, and its
  Model row no longer names the command it runs.
- The board picker reads every board once and filters as you type, so only a real board can be
  picked. Settings › Tickets loads the list ahead, and a name it doesn't have is looked up in Jira.
- Settings › Tickets has one Run in the sandbox switch for the worker, reviewer and tester, in
  place of one each. The worker's old switch carries over.
- Settings › Tickets splits Agents, the settings every ticket agent shares, from Ticket worker,
  the worker's model, mode, effort and instructions.
- Settings lists such as Environments, Protected and the forge hosts show each entry as a chip with
  × to remove it, and + Add to type a new one, in place of a comma-separated text box.
- Forms use the same controls as Settings: radio buttons for short lists, and dropdowns for model,
  mode, effort and lists of 5 or more. That covers New agent, Logs, the attach drawer, the todo form
  and the Jira login. View toggles stay segmented bars.
- Settings › GitHub and GitLab is its own section under App, out of PRs.
- Settings › Tracker, under App, holds the Jira login and board, out of Tickets.
- Settings › PRs drops Act on its own: those four choices live only in Settings › Approvals.
- Settings › Logs drops Protected: the Logs form no longer marks environments red or asks again
  before watching one.
- Settings › Pipelines' Retry flaky jobs moves to Approvals as Retry a flaky job in a watched
  pipeline, with ask me, agent decides or automatically. Approvals' other retry row is now Retry a
  flaky job on a PR. A switch turned off carries over as ask me.
- Settings › PRs gathers Start on review requests and Start a PR monitor on everything you open
  under one Automation heading.
- Settings › PRs puts Auto-fix review comments and the comment rules together under Review
  comments, after Automation.
- Log watchers and PR monitors no longer have a Chrome setting: they never start with Claude in
  Chrome.
- Settings › Logs › Longest line can be empty for no limit, and is by default.
- Settings › Pipelines › Keep finished is a number of minutes, 5 by default, and empty keeps them.
  A saved 6h, 24h, 3d, 7d or always carries over.
- Notes expire after is in minutes, 30 by default. A saved number of hours carries over.
- Settings › Approvals explains each action in plain words, and its modes read never, ask me,
  agent decides and automatically.
- Settings › Monitors drops Count as needing you: a monitor is marked needs you on every event
  that needs you (failed, manual, stuck, conflict, error, crash, auth, setup, blocked).
- Settings edits your instructions like any other setting: the text box saves when you leave it,
  a prompt file exists only while it differs from the default, and Reset to default removes it.
  Install no longer copies blank `prompts/*.md` files and removes the ones older installs left.
- Diagrams draw with Dominus's own Electron instead of Google Chrome: diagram-pane needs only
  `mermaid` from npm, the desktop app's Diagrams draws each one from its source, and Electron (with
  its AppArmor profile on Ubuntu) is set up even when the desktop app is unticked.
- Releases: one tarball per version on GitHub Releases, with Node 24 and Electron, installed by
  `curl -fsSL https://github.com/juff17/dominus/releases/latest/download/install.sh | bash`.
- The `dominus` command opens the app after checking for an update, and updates, restarts, rolls
  back and switches between releases and a checkout (`dominus --help`).
- `~/.local/share/dominus` is a folder of versions with `current` naming the one in use; a
  checkout runs as `versions/dev`. An old link to a checkout moves over on the next `./install.sh`.
- The desktop app shows when a new release is out, and when it and dominusd, or Claude Code's
  plugin, run different versions. `/v1/health` reports dominusd's `build`.
- `scripts/release.sh` makes a release in one command, publishing the GitHub Release last.
- One version for the whole of Dominus: the desktop app and both plugins restart at 0.0.1, and the first release is 0.1.0.
