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
