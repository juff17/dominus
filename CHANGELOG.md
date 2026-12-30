# Changelog

What changed in each release. Don't edit this file for a new change: add a file to `changelog.d/`
named for the change, such as `changelog.d/close-ticket-writers.md`, in the format the README's
Changelog section shows.
`scripts/release.sh` merges those files into the release's section here, uses the section as the
GitHub Release's notes, and deletes them. The app shows the section to users, without Internal.

## [0.5.0] - 2026-12-30

### New

- **Your agents on every page.** The sidebar lists them by what they need, with their question. Folded, it shows a count for each state, and a click opens that list.
- **Open the PR or ticket from Monitors.** A PR's card in the Running list has an arrow beside its number that opens it in your browser, and one beside its ticket that opens Jira.
- **Memory and CPU record.** Dominus notes every 5 minutes what it, your agents and what they start use. It stays on your computer for 30 days.
- **Pick the pages in your sidebar.** Click Edit under the pages to remove the ones you don’t use, or add others from More pages. Hub and Sessions now start there. Every page still opens from Ctrl K.
- **Tabs in the terminal panel.** Press + to open another terminal beside the ones you have. Each keeps running while it’s hidden, a login from Settings gets its own tab, and a list holds them all when they don’t fit.
- **Ask any session for a ticket.** It writes the draft itself and puts it in Tickets › Drafts for you to review and submit. Notes you send on the draft go back to that same session.
- **Dismiss messages.** The messages in the bottom right have an × that closes them at once.

### Improved

- **An approval says what it's about first.** Its title is the PR's or ticket's number and name, and what it will do is right under it. The Hub, Monitors and the scheduled and handed back lists match.
- **Diagrams match the app.** New diagrams agents draw use the Graphite greys, with blue for the part that matters. Older hand-drawn ones keep their colors.
- **More room for a monitor's chat.** Events start folded each time you pick a monitor, with the newest one on the line. Click it to open them.
- **Diffs open much faster.** Changes and Approvals read every file's diff at once, and Changes reads one again only when its file changed.
- **A new look.** The whole app is redrawn in Graphite: calmer greys, one rounded page, drawn icons in place of symbols, and color kept for what needs you.
- **More room on every page.** A page's name, counts and buttons now sit in the title bar.
- **Smaller windows work.** Dominus fits a quarter of a 1080p screen, and the sidebar opens over the page when the window is narrow.
- **The terminal workspace matches the app.** The Ghostty workspace is now in Graphite, with the same colors as the terminals inside Dominus.
- **A new icon.** The gear in the app launcher and the tray is white on a dark tile, easy to see on a dark or a light panel.
- **Idle agents cost less.** Dominus looks for new changes in a resting agent's folder once a minute instead of every 10 seconds, and still at once when the agent works again or you view a file.
- **Tickets are easier to tell apart.** Cards stand off their column, show Jira’s own type and priority icons, and give each epic a color.
- **A clearer ticket panel.** The agents and facts sit on a darker side, and code stands out in the text.
- **Logs agents always run on Claude Code.** On AGY they never got the lines you picked or their command limits.
- **Monitors use less memory.** A new monitor no longer starts a browser server it doesn't use, about 90 MB each. Monitors started before this update keep theirs.
- **Past starts closed.** The past chats in the sidebar are folded each time you start the app, even when you left them open.
- **Monitors stand out like the other groups.** In the sidebar they have a purple badge and a heading that stays as you scroll. The folded sidebar counts them too, and the Board has a button that hides or shows them.
- **Tabs work the same on every page.** The arrow keys, Home and End move between tabs, Enter opens one, and screen readers announce each as a tab.
- **A monitor in the sidebar opens the Monitors page.** Click one to see it there, with its events, its chat and what waits for your approval. The icon on its row goes to the session that runs it.
- **Ctrl K finds every page.** Type a page’s name to go there.
- **Tooltips match the app.** The text you see when you hover a button, a name or a badge now uses the Dominus look instead of your desktop's. It also shows when you move to a button with the keyboard.
- **A ticket shows its custom Jira fields.** Its assignee, the people on it and every custom field with a value are in Facts, under the names Jira gives them. Long text is under the description.
- **Tooltips wait longer.** One shows only after you stay on something for 1.5 seconds, so they no longer pop up as you move across the sidebar. The details you see over a card on the Board come up as fast as before.

### Fixed

- **The installer installs the AGY plugin.** It listed the plugin and said Done, but skipped it.
- **AGY monitors can be stopped.** Stop monitor now closes the session, and one lost in a reboot leaves a note.
- **AGY agents get their worktree.** Dominus makes it before the agent starts, so it doesn't work in your main checkout.
- **AGY is refused before anything changes.** When it can't run sandboxed, the ticket isn't claimed and no worktree is made.
- **Draft writers don't pile up.** Asking an AGY writer for changes closes the one before it.
- **Approvals stay until you answer.** The question about a closed session's unsaved worktree, and a retry you scheduled, no longer disappear a minute after the session ends.
- **Try again works after a cut-off push.** A push that had already landed is finished instead of being refused as someone else's.
- **Restarts wait for approvals.** An update no longer cuts off a push or comment that is being sent.
- **Removed pictures stay removed.** A pasted picture you took out after a failed post is no longer posted.
- **Approving from a list sends your edit.** The ✓ on a monitor's row posts the text and pictures you see.
- **Production jobs ask about what you see.** An open question closes when the job changes, so it can't cancel or run it twice.
- **Approvals and notes survive a reboot.** What waited for you, and retries you scheduled, were lost when the computer restarted.
- **Deleting a worktree is checked again.** An old question no longer deletes work from a session you reopened. If the folder changed or a session uses it, nothing is deleted.
- **Agents hear that a post went out.** Some were told an approved push or comment was gone, and could propose it again.
- **Comments aren't posted twice.** When a send gets no answer, only you can send it again, and Dominus says to check the PR first.
- **Failed scheduled retries stay.** One that failed after its agent closed left Approvals a minute later.
- **What you read stays put.** A new proposal no longer replaces the note you're looking at, so Dismiss can't turn into Approve.
- **The × on a diagram sits in the middle of its row.** It's the same small button other lists use. The stop button on an agent is centered too.
- **Antigravity monitors close by themselves too.** Dominus asks GitHub or GitLab whether the PR or pipeline is over, then closes the monitor once it has been idle for five minutes.
- **Finished monitors close by themselves.** One closes five idle minutes after its PR merged or its pipeline passed, whatever Close merged sessions is set to. After a failed pipeline, it waits until you've opened it.
- **Know when a link can’t open.** If your browser fails to start, Dominus now says so instead of doing nothing. This works on KDE.
- **Dominus uses less CPU with a long history.** Past agents whose transcript is gone were dropped from History and added back every 5 seconds, which also slowed the app down. Now they stay out.
- **Read an agent's whole last message in Monitors.** It stays on one line until you expand it or drag it taller, and then shows everything the agent wrote.
- **Code changes are easier to scan.** The line that opens each part of a file is violet again.
- **Links look like links again.** They are a soft blue on every page, and so are ticket keys and PR numbers.
- **Approvals icons have their colors back.** Orange waits for you, light blue is a note and blue went back to its session.
- **Stopped monitors can start again at once.** Adding one back within three minutes was refused.
- **Merging closes only your sessions.** Someone else's PR from a branch with the same name no longer closes them, and a session with something in Approvals stays open.
- **Merges aren't missed.** PRs that leave your list, or merge weeks apart, now close their sessions too.
- **Closed monitors stay closed.** One you closed just before a reboot no longer comes back.
- **A second pipeline isn't a new push.** On GitLab, another pipeline for the same commit no longer ends the watch.
- **Watched PRs keep up.** Merged ones no longer linger while a search fails.
- **Daily log checks aren't skipped.** One missed because the computer slept past midnight is made in the morning.
- **Dismissed notes stay dismissed.** Those from log reports no longer return with each update.
- **Reviewers start on their own.** Review new PRs and Review when I'm asked now act each time Dominus reads your PRs, not only when you press Refresh.
- **Monitors keep up after a retry or a restart.** A pipeline that fails again after a retry is reported again. After a reboot, the note about a failing main comes back, and so does the question about watching main after a merge.
- **One monitor per PR.** Adding a monitor to a PR right after one started no longer starts a second.
- **Page names fit their tiles.** The names in the sidebar are slightly smaller, so "Automations" no longer hangs over the edge of its background.
- **Past sessions show their real titles.** A session you started from Dominus was listed under the first words of its prompt, or as new-session. It now shows the title Claude gave it, and so do the ones already in the list.
- **Updates wait for a push being sent.** Dominus was ended five seconds in, which could cut one off.
- **Restarting from the app's terminal works.** The app closed and never opened again.
- **Two updates no longer collide.** The second says that one is already running.
- **A daemon restart starts it again.** With the app closed, open sessions lost Dominus's tools.
- **Log in works in pop-out windows.** Nothing happened when you clicked it.
- **A popped-out Hub opens the right logs.** The main window now gets the service and line you clicked.
- **Escape cancels a list entry.** In Settings, it added what you had typed.
- **Dictation says when it's full.** After 15 minutes it stops and keeps your words, instead of dropping new ones.
- **Shared worktrees are kept.** Closing a session no longer deletes a folder that a stopped session would restart in.
- **Quiet agents come back after a reboot.** One untouched for three days was hidden instead of restarted.
- **Closed agents stay closed.** One you closed while it waited to carry on could start again.
- **Failed deletes are said.** When a session's worktree can't be deleted, the message says so.
- **Branch names with a slash work.** Their worktrees get a flat folder, so cleanup and reopening find them.
- **Starts waiting for trust aren't lost quietly.** If Dominus restarts before you trust the folder, a note names what didn't start.
- **Sessions reopen in their own coding agent.** Changing the default no longer breaks reopening older ones.
- **History stays put.** Antigravity agents are listed, and a reopened session no longer shows its old folder.
- **Closed agents stay closed.** Reopening one no longer tells it to carry on by itself.
- **Restart works before the first message.** An agent that never started a conversation now starts.
- **Logs watchers tell you more.** A busy log can no longer push out a crash or a daily check, and an expired note comes back with news.
- **Panes recover after a reconnect.** Shell, past transcripts and diagrams read again instead of keeping the error.
- **Settings and hub widgets keep up.** A failed widget keeps retrying, and the plugin warning clears once you update.
- **Dominus's tools stay connected after an update.** With the app closed, Dominus could stop a minute after restarting itself, and your open sessions lost its tools.
- **Adding a project no longer changes Show.** In Settings › Pipelines, editing Projects or Branches and tags turned that list on or off by itself.
- **Reset all resets everything.** Values saved by an older version came back after a reset.
- **Diagrams drawn together all show.** When two were drawn at the same moment, one could go missing.
- **The same look on every computer.** Dominus now brings its own fonts, so text no longer wraps or cuts off differently when yours doesn't have them.
- **The Hub's Terminal widget opens its own session.** **Go to session** in its menu opened the last session you had open instead.
- **A ticket draft goes to its own board.** Choosing another board no longer changes where a draft you already have is submitted.
- **Submitting a draft says what really happened.** If the sprint or an image didn't make it, the draft names it. If Jira never answered, it says the ticket may already be there, so you don't make it twice.
- **Draft cards keep up.** Labels follow what the agent saves, text you type while a note is sending stays, and after a note from an older version you see the new one.
- **Starting a worker respects the board as it is now.** A ticket someone took or moved while Dominus looked for its repo is no longer reassigned or moved back.
- **Choose a board lists the right boards.** After you change the Jira login, it reads them again.
- **A ticket fits its panel.** A wide table wraps its text to the space there is, so the ticket no longer scrolls sideways. Drafts, notes and approvals do the same.
- **Duplicate tickets are still warned about.** The warning that a draft may already be in Jira stays until you submit again.
- **Starting never takes a teammate's ticket.** Dominus asks Jira who has it just before assigning it to you.
- **Tickets reach the sprint.** One failed read of the sprints no longer sends the next tickets to the backlog.
- **Scoped Jira tokens can add to a sprint.** The list of scopes now has write:sprint:jira-software. Add it to your token if adding to a sprint is refused.
- **Notes to a draft aren't doubled.** If the writer can't start, Dominus says your note is saved.
- **Check again checks again.** Setup asks for the Atlassian tools anew instead of using yesterday's answer.

### Internal

- **Fewer flaky tests in CI.** The fake Claude no longer loses jobs when agents restart together, desktop tests never ask GitHub for updates, and five tests wait for what they check.
- **Ticket cards use the shared parts.** Lifted cards, chips and link colors come from one place.

## [0.4.35] - 2026-12-29

### Fixed

- **Update notices show when you reopen Dominus.** Opening it from the tray now checks for a new release. It used to check only at startup and once a day.

### Internal

- **The auto-merge workflow is gone.** It was switched off, so nothing changes: every PR still waits for you to merge it.
- **The test for copied types no longer fails at random.** It sorts what it finds, because the search reads files at the same time and lists them in any order.

## [0.4.34] - 2026-12-28

### Improved

- **Comments show formatted before you post them.** Comments, replies and Jira comments in Approvals open as a preview, as PR descriptions do. Pick Markdown to edit one or paste a picture.

### Fixed

- **The More actions menu opens in full.** On a monitor with little to show, the menu was cut off and the pane got a scroll bar.
- **A ticket or comment with a very long run of spaces no longer hangs Dominus.** Headings, list items and code fences are read at once, in the app and in Jira comments.
- **The approval guard answers faster on commands of thousands of lines.** It looks each folder up on disk once for a command, not once for each line.
- **Markdown shows formatted in the Approvals history, notes from your agents and the reasons they give.** It showed as plain text with its marks.
- **More GitHub and GitLab formatting shows right.** Such as bold text with code or links in it, bare links, linked badges, strikethrough, divider lines, checklists, suggested changes and HTML in PR descriptions.

### Internal

- **A slow Ubuntu mirror no longer holds up CI.** Installs move to the next mirror after two minutes, and the window tests keep their packages between runs.
- **A release works from a checkout with worktrees in it.** `knip` read the tests in `.claude/worktrees` and refused the release's commit.
- **The hooks fuzzer judges the logs gate by what it was sent.** It broke the input, then reported the gate for the tool name from before.

## [0.4.32] - 2026-12-28

### New

- **See your Antigravity sessions.** Install Dominus's Antigravity plugin and the sessions you start in a terminal show on the Board with their chat. Starting them from Dominus comes later.
- **Antigravity gets the Dominus tools.** Its sessions can propose, leave notes and use your todos, under the same guards as Claude Code.
- **Hosted agents run on Dominus's own tmux server.** New Claude Code agents keep their own job record and run in a hidden tmux server. Existing `claude --bg` jobs finish on the old path.
- **Choose your coding agent in Settings.** Pick `Claude` or `AGY` under **General › Coding agent** to set the default agent Dominus starts.
- **Set an environment from an agent's chat.** Tell an agent "use QA" and it gets the URL, login and instructions from Dominus. An agent started before this update can log in only from scripts, not in its browser.
- **Workers can use an environment.** Pick one on the worker's card in a ticket, or on a worker rule in Automations.
- **Paste pictures into a comment before you post it.** In Approvals, paste a screenshot into a PR comment or reply, and it goes up with the comment.
- **Screenshots on inline comments and replies.** Agents can attach pictures to any PR comment, on GitLab and GitHub. GitHub needs your write access to the repo.
- **Files on GitLab comments.** Agents can attach a log or another file, and you can read it in Approvals before it’s posted.
- **Screenshots on the PR.** Approve an agent's new PR or push and its screenshots go up with it. Untick "Post them on the PR" to keep them to yourself. GitHub needs your write access to the repo.
- **Hear when main fails.** When a run you started fails on a repo's default branch, a note names the failed jobs and goes away once it passes. Turn it off in Automations › Tell me when main fails.
- **Approvals in a session's Work tree.** Each approval that waits shows under its agent in the side panel. Click one to open it where you approve it.
- **Agents take back their own PR comments.** A wrong comment nobody answered is deleted. One that no longer applies gets a reply and its thread resolved. Both wait in Approvals.
- **Zoom the terminal.** In any terminal in the app, Ctrl and + or - changes the text size and Ctrl+0 puts it back. It is saved, and **Settings › General › Terminal text size** sets it too.
- **One work skill for every agent.** New agents and todos now plan, test and review their own changes the way ticket workers do, with `dominus:work`. A question still just gets an answer.
- **Pick your own work skill.** Set it once in **Settings › Agents › Work skill**, or for one agent in New agent's Skill menu. A worker skill you had picked in Settings › Tickets carries over.

### Improved

- **Every unit test runs before a commit.** Contributors and agents used to run only the tests a change reached. All of them take about 30 seconds.
- **The tests' fake `gh`, `glab` and `docker` answers match the real ones.** For contributors: `npm run fakes` compares them with the real commands, and the contract tests fail when a fake drifts.
- **Screens no longer flash old state.** Switching a proposal, a session tab or a setting draws the new values at once, where the old ones could show for a frame.
- **New agent always shows its folder.** The Default folder choice is gone: pick a recent folder or type a path. The Default folder setting still covers New session, Logs, pipelines and todos.
- **PR descriptions start with the result.** Agents open with one sentence that says what the PR does, and a description without a required heading is sent back. Repos with their own PR template follow that.
- **Failures that used to be silent now show.** Logs says when it couldn’t read your saved view or send text to its agent, and Dominus logs links, transcripts and replies it couldn’t read.
- **Restarting a checkout updates its packages.** After a pull that changes a lockfile, `dominus restart` installs the new npm packages before it starts. If that fails, the old ones stay.
- **dominusd's API is fuzzed by Schemathesis.** It replaces our own request generator, sends about five times the requests, and gets a real answer from more routes.
- **Terminal text is slightly bigger.** It starts at 13 px, up from 12.5.
- **Reviews catch tests that prove nothing.** `dominus:check` now looks for mocked own modules, expected values worked out by the code under test, steps skipped when a button is missing, fixed waits, and new skips or longer timeouts.
- **Clearer flags on skipped tests.** The flag says whether a new skip has a ticket and a date, depends on a condition, or leaves the file's other tests off. A test given more time is flagged too.
- **Tickets show their epic.** Every card on the Tickets board and in the Hub's Ticket board widget names the ticket's parent, also when an agent or a PR is on it.
- **Reviews catch code that lies to the type checker.** They flag casts to `any`, `@ts-ignore`, `x!`, impossible mixes of optional fields and types written twice, each with what to do instead.
- **New agents and todos end by proposing a PR.** They used to ask whether to merge. To keep that, set **Before merging into main** to Ask in Settings.
- **Dominus's rules hold with any skill.** The ticket key in the PR title, a question before working on someone else's ticket, and showing what was left unfixed no longer depend on Dominus's own skill.

### Fixed

- **Limits on a log watcher's text count every character.** A prompt, comment or report a little over its limit was accepted when it began or ended with a blank.
- **Approving takes 20 pictures at most.** An approval sent with more was let through and could then fail to post. It's now refused, and still waits for you.
- **A copy that fails is written to the log.** The desktop app lost the error when text did not reach the clipboard, and when the app could not start.
- **Cleaning up a worktree no longer runs programs its git config names.** Dominus runs git there outside the sandbox, so an agent could have used that to get out of it.
- **Checking out a PR for review no longer runs the repo's git hooks.** The PR itself could have supplied one.
- **An approval cut off by a crash says so.** It went back to waiting as if nothing had happened, even when the push or comment had already gone out. Now it shows as failed and asks you to check the PR.
- **A full disk no longer turns a sent approval into a failed one.** You're told it went out, it's never sent twice, and its outcome is saved once there is room.
- **A `gh` or `glab` that won't stop can't block PRs for good.** It's killed 5 seconds after its time is up.
- **A broken answer from Jira no longer empties your board.** The tickets read before stay, with the error.
- **Dictation starts again after its speech engine dies.** The next dictation could still go to the dead engine and fail. Now it always gets a new one.
- **Monitors start right away on new PRs.** When Dominus opens a PR, its monitor now starts at once, not after about a minute.
- **Odd text in a PR comment no longer breaks its page.** A few rare characters could crash the comment view, and a very long run of symbols could freeze it.
- **A strange task name can't upset the Board.** One in an agent's transcript could change how every agent and monitor showed until Dominus restarted.
- **PR links that lead somewhere else are refused.** A crafted link could point a comment or a watch at another part of GitHub or GitLab.
- **Making a worktree runs nothing from the repo's own git settings.** The fetch before it skips programs named there, and still uses a plain `ssh -i` key.
- **An update can't write outside Dominus's own folder.** A release file with a wrong version is now refused.
- **A Jira name with a line break can't add instructions for an agent.** It's told each fact on one line.
- **A GitLab pipeline that is being canceled still shows.** While GitLab canceled a pipeline, or waited for an outside service to answer, the MR's row said it had no pipeline.
- **Claude agents on Dominus's own host work like background agents again.** Ticket drafts no longer end in "Draft gone", ticket agents stay tied to their ticket, log agents stay off the Board, and diagrams show in the app.
- **A resumed agent keeps its job and its settings.** Resuming one used to leave two jobs behind, and Stop could act on the old one.
- **/clear no longer splits an agent in two.** It used to leave one that worked forever and one you couldn't stop.
- **An agent that asks something before it starts shows in Needs.** One waiting on a repo's `.mcp.json` used to say it was working.
- **An agent's terminal takes Ctrl+B and Shift+Enter, copies text and opens links.** Opening one that isn't running now says so.
- **Notes and proposals from a hosted agent stay its own.** Some could land on an unrelated tab.
- **Records of ended agents are cleaned up.** They're removed after two weeks, and History keeps the conversation.
- **A sandboxed agent can't write job records.** They name the program Dominus runs outside the sandbox.
- **Reopened sessions keep their links.** PRs, tickets and monitors stay in a session's side panel after you stop and reopen it, even once they're merged, closed or ended. Older sessions get back what Dominus can still find.
- **The approval guard reads more commands the way bash does.** Scripts sourced with a dot, tabbed here-documents, variables built from others and extended globs could hide a file it protects.
- **The Jira login stays closed under another name.** The Read tool opened it through a link, or when its file isn't called `.env`.
- **Todo filing uses the newest models.** It stayed on Sonnet 5.5 after 5.6 came out. It now follows Claude Code's newest version, as your agents already do.
- **A comment with a code fence and a very long run of spaces no longer freezes the app.** Up to 60,000 spaces took several seconds to read.
- **The approval guard answers at once on very long paths.** It asked the disk about every folder below one that doesn't exist.
- **A number too large to be real is no longer shown as Infinity.** This was in a diff's line numbers and a ticket's points.
- **An agent keeps its browser when you name an environment in its chat.** Playwright used to disappear from the agent, so it could log in only from scripts. Now it reloads with the new login.
- **Every agent's PR has the same headings.** Only ticket agents used them. Now any agent that opens a PR through Dominus writes why, what changed, what could break and how it was checked.
- **PR reviewers get the environment you picked.** Reviewers a rule starts on a PR now receive its variables and secrets. Before, Playwright typed a secret's name instead of its value and logins failed.
- **A late release no longer frees someone else's lock.** When a stale lock was taken over, its old holder could delete the new one, and two programs could then write the same file.
- **A damaged Hub layout can't freeze Dominus.** A widget saved a huge way down the page used to hang it.
- **PR descriptions keep up with later changes.** When you ask an agent for more after its PR is open, the push now updates the description too, and Approvals shows the new text first.
- **Running the installer again from the version in use works.** `~/.local/share/dominus/current/install.sh --reconfigure`, as the README gives it, linked the version in use to itself and broke the install.
- **Picking a Jira board checks every field.** A board name or project of the wrong type is refused, also for a board dominusd already knows.
- **A log view's times must be whole milliseconds.** dominusd took a fraction, which its spec doesn't allow.
- **The bottom line of a terminal is no longer cut off.** The terminal panel and pop-outs now leave room for the space around the text.
- **Stopped agents stay on the Board.** When Claude Code's list of agents couldn't be read once, stopped background agents left the Board until the next read.
- **Approvals survive a slow start.** When that list couldn't be read right after Dominus started, a stopped agent's waiting approvals were deleted after a minute.

### Internal

- **The API fuzzer reaches more routes.** It takes ids from dominusd's own lists, so pipelines, agent changes, diagrams, proposal files and log search get past "not found".
- **Every API route is tested for what it does and what it refuses.** `./test.sh api` fails when an operation has no test for its normal case, or for an error the spec names.
- **The checks catch code that guesses about timing.** Lost promises, `async` in `forEach` or an unawaited `map`, fixed waits and `await` in loops fail the check. Old cases may only shrink.
- **The rules agents read are short and true.** `docs/constraints.md` holds 11 safety and policy rules where it had 104. The rest are tests, or gone, and the check fails when the page grows past 15 or names code that is gone.
- **Static checks see more.** Lint rules cover every script and test file, and new checks catch code only tests use and `git` run without its safe options.
- **Chaos tests.** `npm run chaos` kills dominusd, fills the disk, hangs `gh`, `glab` and Jira, and ends agents, then checks that each case fails without the code that recovers from it.
- **Tests use made-up names.** Repos, logins, ticket keys and environments no longer match real ones, and tests share them from one file.
- **Every place that takes outside input is fuzzed.** Eleven new or rebuilt fuzzers join the API's. They run nightly and by hand, never on a commit, a PR or a release.
- **Checks reject code that hides failures.** New rules catch unused errors, empty fallback values, failures the app's windows only log, `fetch` answers nobody checked and made-up defaults for secrets.
- **Mutation tests.** `npm run mutation` breaks the approval guard, the sandbox policy, proposals and redaction on purpose and fails when the tests notice less than before.
- **Two chaos tests no longer fail at random.** One now waits for the rest of dominusd's output when it exits at start, and the other for the first restart to finish.
- **The MCP fuzzer knows that HTTP drops the spaces around a header.** It no longer reports a known caller as a stranger.
- **One nightly run for every slow test.** `nightly.yml` runs the fuzzers, longer property-based runs, and the mutation, chaos and soak tests on the newest `main`, and shows each result on one page.
- **Property-based tests.** Rules that must always hold are checked against generated inputs with fast-check. `npm run property` tries many more on a random seed.
- **Less grandfathered debt.** The eight ratchet baselines TB-158 names drop from 371 entries to 33: no unused exports or code comments, and shared parts for colored text and dots.
- **GitHub builds, tests and publishes each release.** A version tag starts `release.yml`, the only way to publish. `scripts/release.sh` waits for it, and its `--local` is now `scripts/release-build.sh`.
- **Every release is installed, upgraded and rolled back before it's published.** `scripts/release-test.sh` does it in clean Ubuntu containers and checks that settings, todos and `.env` survive. It runs nightly too.
- **The old KDE widget's cleanup is gone.** The installer no longer looks for the widget's link, and tests and skills no longer name the maintainer's own setup.
- **The checks catch a type written twice.** A new type with the same three or more fields as another fails the check, whatever its name or their order. Old copies may only shrink.
- **Copied code and bad structure fail the checks.** New copies, barrel files, default exports, pages that reach Node or Electron, and main-process imports from the renderer each fail with how to fix them.
- **No test waits a fixed time any more.** About 50 waits now wait for the event itself, and `npm run check` refuses new ones in every test file, along with mocked modules, `button?.click()` and unconditional skips.
- **Releases need a green commit.** The release script asks for a full test run on the exact commit, names the tests that failed and picks a version past the plugins'.
- **Flaky tests are recorded.** A test that passes only on a rerun is named in an issue, and the last known flaky tests are fixed at the cause.
- **The check fails on a new `any`, `@ts-ignore` or `x!`.** `@ts-expect-error` needs a reason, tests may use `x!`, and the 29 uses in source today can only go down.
- **Unit tests that prove more.** About 60 weak tests now fail when what they name breaks, and the riskiest untested code has tests, such as updates, deleting worktrees and stopping monitors.
- **Checks for weak tests.** A test that waits a fixed time or limits itself by the clock is refused, and so is text put in the page as markup.
- **Desktop tests do whole tasks.** Every main task, such as answering an agent or submitting a ticket, is tested from start to finish.

## [0.4.13] - 2026-12-20

### New

- **Know when a test is out of date.** When a PR’s code changes after it was tested, its monitor leaves a note in Approvals. A plain rebase doesn’t count as a change.
- **A second check on your own PRs.** Set Automations › Review new PRs to test your own PRs, and the reviewer proposes its test proof, or each failed test, as a comment. On GitHub, you see its screenshots in Approvals.
- **Tell agents how to run your app.** Add `docs/run-app.md` to a repo and reviewers follow it to start and test the app. Ask an agent to write the page and it proposes a PR.
- **Choose where test proof goes.** Settings › Tickets › Post test proof to sends a passing test run’s results to Jira, the PR or both, each waiting in Approvals. GitLab shows the screenshots, GitHub gets text only.

### Improved

- **Declined review comments show why.** A PR monitor calls a comment wrong only with the line or the run that disproves it. Without that, or on security and data, it asks you.
- **Bug fixes show the bug first.** An agent working a bug ticket runs its test before the fix, and the PR shows it failing, then passing.
- **Unfixed findings come to you.** What a review leaves unfixed now shows in Approvals, as a PR comment to approve or a flag on the diff, instead of only in a report file.
- **Tests compare old and new.** When a change alters how something works, the reviewer tests the old version too, and its proof shows before and after.
- **PRs read the same way.** An agent’s PR now has the same headings each time: why, what changed, what could break and how it was checked. A repo’s own template still wins.
- **Blocking findings come with proof.** A reviewer now shows the command and output that prove a blocking finding, under the comment in Approvals, or says it isn’t proven and why.
- **Monitors says when PRs may be missing.** If part of a list couldn't be read, or it is too long, a note above your PRs tells you.

### Fixed

- **Reviewers close too.** Close merged sessions and Close unmerged sessions now also close a session that was started to review a PR, or a ticket's PR, not only the one that wrote it.
- **A failed copy in a terminal says so.** When a program asks to copy text that can't be read, the app now tells you instead of doing nothing.
- **More failures reach the logs.** A folder, lock, note or process Dominus can't read now leaves a line in its logs. A file that just isn't there yet still logs nothing.
- **Wrong requests to Dominus are refused, not half done.** A field or option with a wrong value gets a clear error instead of being ignored, and an odd folder path or agent id no longer causes an internal error.
- **PRs waiting in Approvals no longer vanish.** Close merged sessions keeps a session open while it still has a PR to open. Before, it closed after its first PRs merged and took the waiting ones with it.
- **Side panels close when you click away.** A click outside an open ticket in Tickets, a session’s Details or the Hub’s side panel now closes it, including a click in the sidebar.
- **Log chats notice when nothing changed.** On a busy machine, a slow status read no longer makes Dominus send the same view again with the status missing.
- **Dependabot PRs show under Reviewer.** Dependabot assigns you instead of asking for a review, so PRs assigned to you are now listed there, on GitHub and GitLab.

### Internal

- **One `.env` for every install.** A checkout and its worktrees now keep the Jira and Kibana settings in `~/.config/dominus/.env`, as a release does. An existing `.env` is moved, leaving a link.
- **Four tests no longer fail on a busy machine.** Log searches keep their full time limit in tests, and the others wait for what they check instead of assuming it's there.
- **dominusd's API is fuzzed against its spec.** Every operation gets generated requests with each token, for a few seconds on every PR and ten minutes every night.
- **The token is checked before the path.** An unknown path answers `401` or `403` to a token that may not use it.
- **A stopped release can be picked up.** `scripts/release.sh --resume vX.Y.Z` waits for the release PR's tests, merges, tags and publishes, and a tag is never pushed without its branch.
- **Release through a PR.** `scripts/release.sh` now opens a `release-vX.Y.Z` PR when run from `main`, waits for required checks, squash-merges it, and then tags and publishes from the merged commit.
- **Releases pass from a checkout with an `.env`.** The sandbox test no longer reads the checkout it runs in, so an `.env` there can't fail it.

## [0.4.6] - 2026-12-20

### New

- **Review and test in one run.** `/dominus:check` reviews a ticket, PR or branch, tests it in the running app, and ends with one report and one verdict. `/dominus:review` and `/dominus:test` still run one half each.
- **Screenshots beside the diff.** Agents can attach before and after pictures to a push or a new PR, and Approvals shows them above the commits.
- **Ask for screenshots in any repo.** List your UI files under `dominus.shots` in `package.json`, and a change to them can't be proposed without pictures or a reason.
- **Weaker checks flag themselves.** Dominus marks removed tests and assertions, new skips, longer timeouts, raised baselines and edited lint or CI files in an agent's diff.

### Improved

- **One look across the desktop app.** Buttons, pills, cards, menus, dialogs, messages and status marks now look and read the same on every page, and a setting you change flashes to show it was saved.
- **Sharper pipeline wheels.** The ring beside each pipeline is drawn as clean lines at any screen scale.
- **Asks before it deletes.** Discarding a ticket draft, or removing a kept diagram or an automation rule, now asks first.
- **Clearer words.** Internal names such as “bg” and “babysitter” are gone, choices start with a capital, and dates read the same everywhere.
- **Read errors shown once.** A page that can’t be read says so in one red message, not twice.
- **Remove a failed agent.** An agent that failed now offers Remove agent, which is what the button did.
- **A log watcher waiting for folder trust shows as needing you.** It used to look busy.
- **Search keeps your place.** Tabbing through results no longer loses the focus when tickets and todos load in.
- **One reviewer that reviews and tests.** The reviewer and tester are now one Reviewer. On a ticket, tick Review the code, Test it in the app, or both. Settings › Tickets › What it does picks the first ticks.
- **Review automations choose what the reviewer does.** Start the reviewer, Review new PRs and Review when I'm asked each have a What it does choice. Start the tester and Test when I'm asked are gone, and their rules are dropped.
- **Work sits at the bottom of the details panel.** A session's ticket, PR and agents now have their own section under Branch, with a line between.
- **Ticket workers check their own work.** Before proposing a PR, a worker reviews its change, tests it in the running app and fixes what it finds. The PR says what was checked and what was deferred.

### Fixed

- **Centered sidebar counts.** The number on a collapsed sidebar icon now sits in the middle of its badge.
- **A damaged approval leaves a trace.** An approval, monitor note or watch state that can't be read is now in the logs. Before, it vanished without a word.
- **Saving a Jira login never empties .env.** If the file can't be read, nothing is saved and you are told why.
- **The approval guard closes five gaps.** Agents could read the hub's own token through `xargs`, a variable in braces, a wildcard folder or a command nested very deep, or write settings with a doubled slash.
- **A session that opened several PRs closes only when all of them end.** The merge cleanup now counts every PR the session opened, not just the one on its current branch.
- **A repo's git config can't run programs outside the sandbox.** Fetches, pushes and remote checks that Dominus runs now name git's own upload and receive programs, which a repo's `uploadpack` or `receivepack` setting used to replace.
- **The approval guard refuses commands nested too deep to read.** A token read hidden inside 41 nested `$( )` or 9 nested `bash -c` got past it before.
- **Planted links and pipes can't redirect or hang Dominus.** Its shell logger, watcher locks and the diagram pane now read and write only plain files in the folders agents can write.
- **A proposal sweep removes only the file it read.** A proposal file naming another one's id can no longer get that file deleted.
- **The MCP login step finishes in time.** It now always ends within Claude Code's 10 second limit.
- **Worktrees keep their Jira and Kibana settings.** Dominus run from a git worktree now reads the main checkout's `.env`, so agents can test in worktrees without copying it in.
- **Log searches keep their last lines.** When Dominus was busy, the end of a long `kubectl` or `docker` log could go missing without a word.
- **Typing goes where you put it.** New agent, a new environment, an automation and a new log watcher no longer move the cursor just after they open.
- **The job you pick stays picked.** A pipeline's job list no longer jumps back to the first job right after it opens.
- **Pipeline filters stay ticked.** A box under Show on Monitors › Pipelines no longer flips back for a moment after you click it.
- **Unsaved draft edits stay.** When the agent saves a newer version of a ticket draft while you edit it, your text is kept and you can save it over the new version.
- **Failed reads say so.** Monitors no longer says “No monitors running” or keeps “Reading…” when a read failed, and a Jira that isn’t set up yet is not shown as an error.
- **Approvals shows what it runs.** A push lists the commits it takes off the branch, and a move says what will happen.
- **Clearer words.** A draft Jira refused, one Dominus couldn’t send and one cut off part way each say which it was. Broken settings files, log limits, sandbox packages and empty changes are explained in plain words.
- **Small windows.** Monitors, Approvals, log watchers and the drafts list fit a window 420 pixels wide, and the folder picker stays inside it.
- **Dozens of small fixes.** Past transcripts open at the end, Diagrams opens on a session that’s still running, Search lists every action, and toasts no longer cover the Todo buttons.

### Internal

- **Smaller files, stricter checks.** Four oversized files are split with no line changed, and new checks stop dropped errors, double casts, shell strings, native dialogs and desktop pages that need Node.
- **Rules live in checks.** About 130 of the 204 rules in docs/constraints.md are now tests or lint rules that say why when they fail, or are gone. The 74 that stay are traps no check can hold.
- **`npm run look`.** Agents can open any screen on fake data and get its picture, API calls and logs, from a tested map of what each screen does.
- **Checks that fail in seconds.** `npm run check` runs every static check before a commit, with only the unit tests the changed files reach.
- **The approval guard is fuzzed every night.** Generated commands run in real bash against a fake token, and any that get past the guard fail the run.
- **A low-risk merge rule, switched off.** Docs, test-only and patch-update PRs can merge themselves once you turn it on and main has been green for two weeks.
- **Releases bundle a patched Node.** Installed copies run on Node 24.24.0, with the December 2026 security fixes, instead of 24.15.0.
- **Patched Node in checkouts and CI.** `.node-version` names 26.15.1, which fixes CVE-2026-143945 in `JSON.parse`, and CI asks for the newest Node of each line, not the runner's cached one.
- **Hand-made lockfiles wait like Dependabot does.** Each npm root's `.npmrc` sets `min-release-age=7` to match the cooldown, and Dependabot checks weekly instead of monthly.
- **CI you can trust.** One final `ci-ok` job, desktop tests in four parallel jobs, older Node versions and all window tests at night, and the causes of the flaky tests fixed.

## [0.4.0] - 2026-12-19

### New

- **See every agent on a PR, and move between them.** A session's details panel shows its ticket, PR and the agents that wrote, reviewed and watch it as one tree. Click any of them to go there, even an author that has ended.
- **Approve from Monitors.** Each approval is a row under its monitor. Post, retry or reject it with one click, or open it to edit the text and read the diff without leaving Monitors. A push always opens first.
- **Agents carry on after an interruption.** When sleep, lost internet, a crash or a restart cuts one off, Dominus tells it to continue once the internet is back. Settings › Agents has the switch.
- **Dominus starts when you log in.** That way your agents carry on after a reboot before you open the app. Only with Carry on after an interruption turned on, which replaces Restart stopped agents.
- **Check off review flags.** Each flag in the Changes tab and Approvals has a Mark reviewed button, and
  the top bar counts how many you've done. A mark clears if the flagged code changes, and never blocks a push.
- **See what your log watchers found, on the Hub.** The Log watchers widget lists each one with its latest finding. Click it to open the side panel, or start an agent on what needs you.
- **Follow a service on the Hub.** The Log tail widget shows one service's logs live, with its pods and a count of errors and warnings over the last minute, up to the last day.
- **See a session's changes from the Hub.** Click a session there and its panel has two tabs, Session and Changes. It opens on Session.
- **See your Jira board on the Hub.** Add the Ticket board widget for a small copy of it, with the same columns and cards. Drag a card to move it in Jira, or click it to open it in the side panel.
- **Open a pipeline to see its jobs and logs.** Click one in Monitors › Pipelines to read a job's log, and run, retry or cancel jobs from there. A production job asks once more first.
- **Open a session or page in its own window.** Use the button at the right of its header to watch
  several agents at once, or to keep the Hub on another monitor. Closing the window never stops an agent.
- **Open windows straight from a list.** Ctrl+click or middle-click an agent or a page, or press
  Ctrl+Enter on an agent in Search.
- **See every open window.** A count in the title bar lists your pop-outs, brings one to the front or
  closes them all.
- **Dominus sits in your system tray.** Closing the last window keeps it there, and a click brings it back on the desktop you're on. Right-click to quit, or turn it off in Settings › General.
- **Dictate to your agents.** Turn it on in Settings › Dictation, then click the mic or press Ctrl+Shift+Space in New agent, Create ticket and six more boxes. Words appear as you talk, and audio never leaves your computer.
- **Fix words dictation mishears.** Turn on Replace misheard words in Settings › Dictation and list what it hears and what you meant. It's off until you do.
- **A PR's monitor can watch on after the merge.** Turn on Watch after merge in Automations, and the same monitor follows the pipeline on the base branch until it finishes, passes or fails. Set it to Ask me to decide each time in Approvals.
- **Monitors shows a PR's pipelines in one place.** The monitor's panel has a Pipelines section with every check, for the PR and for the base branch after the merge. Each pipeline starts folded, click it for its checks.

### Improved

- **More room for an agent's chat in Monitors.** The last message takes only the space it needs, and the chat gets the rest. Double-click the gap to go back to that after dragging it.
- **Monitors › Running is grouped by PR.** Each PR's monitor sits with its other agents, and a PR moves to Needs you when any of them does.
- **The details panel says things once.** The ticket and PR moved into the tree, and Editor, Folder and Terminal are one row of buttons.
- **Every agent can read logs through Dominus.** Agents search a service's logs and check its pods with read-only tools, even in a sandbox, in the kubectl contexts Settings allows. They're told when to use them over docker and kubectl.
- **The sidebar's Monitors item shows what waits for you.** An orange count sits next to the purple one.
- **See an agent's session in Monitors.** Pick a PR's author or reviewer and its live session sits under its last message, with the same split as a monitor: drag the gap, or fold either one. One that has ended shows its transcript.
- **Start agent ends dictation.** The mic closes as soon as you start the agent, and words it hasn't written yet are dropped.
- **Comments you reply to keep their formatting.** Approvals and its history show a GitHub or GitLab
  comment with its headings, bold, links, lists, tables, quotes and code, and hide its HTML comments.
- **Monitors › Running shows only what's running.** A monitor that has ended leaves the list, unless an approval of its own still waits for you.
- **Add a monitor or a log watcher from the Hub.** The ⋯ menu on the Monitors and Log watchers widgets opens a form in the side panel, so you can start one without leaving the Hub.
- **Empty Hub widgets center their message.** Text such as “Nothing to approve” sits in the middle of the widget instead of at the left.
- **Create a ticket from the Hub.** The ⋯ menu on the Tickets, Ticket board and Drafts widgets opens the form in the side panel, so you can have a draft written without leaving the Hub.
- **The Hub fits its window.** Widgets keep their places and shrink or grow with the window, with no empty columns. A small window switches to two columns, then one.
- **Open a monitor without leaving the Hub.** Click one in the Monitors widget and it opens in the side panel, with its approvals, events and chat, the same as on the Monitors screen.
- **Show only your tickets on the Hub.** The Tickets widget's menu has a new Mine choice. It still starts on All.
- **Click away to close the Hub's side panel.** Click anywhere else on the Hub and the panel closes. Details you typed for a ticket's agent are still there when you open it again.
- **PR rows in the Hub are plain text.** Click the PRs widget's title to open your PRs.
- **Agents started from a log watcher's report dig further.** The prompt says the lines are only a starting point, and what else to check in the logs before settling on a cause.
- **Log watchers keep one report per problem.** More of the same problem updates its report, with the time of each update, and a different problem gets its own. They keep watching while a report waits for you.
- **Each session's Dominus server uses about 60% less memory.** It takes about 16 MB instead of 42, and starts sooner.
- **Events and chat share the space in Monitors.** Drag the gap between them: one grows by what the other gives up. Either can fold to a single line, and the split is remembered. A log watcher's reports and chat work the same way.
- **Review flags only.** The Changes tab and Approvals no longer fold boilerplate away under Set apart.
  Every file and line shows as usual, and flags alone mark what needs your judgement.
- **Agents no longer offer to run manual jobs.** They leave manual jobs and deployments to you until you turn on Run manual jobs in Settings › Pipelines. Your own Run buttons still work.
- **A PR shows only its newest pipeline.** Older pushes no longer add rows, and each pipeline now shows its number.
- **One wheel for every pipeline.** PRs, monitors, the Hub and Monitors › Pipelines all show the same small wheel: how many jobs passed, and what failed, runs or waits. Hover over it for the counts.
- **Retry or run from the row.** A failed pipeline has Retry and a waiting one has Run, right where it's listed. A production job still asks first.
- **Monitors › Pipelines opens in place.** Click a pipeline to see its jobs and logs under it. In monitors and the Hub, pipelines are now plain rows.
- **Open a PR in one click.** An icon beside each PR in Monitors, and in the Hub's PRs and Monitors widgets, opens it in the browser.
- **Monitors › Pipelines shows your PRs' pipelines, those of PRs you review and those you started.** It works the same on GitHub and GitLab. PRs a monitor watches, and branches and tags, are there to tick.
- **PR monitors know why the code was written.** The agent that opens a PR leaves its monitor a note on your decisions and what not to undo, and adds what changed with later pushes. It's never posted.
- **Find any ticket from search.** Ctrl+K now finds tickets by status, assignee and type too, shows every match, and is wider so long titles fit.
- **Filter the Tickets board.** Type a key, title, assignee or status in the board's header to narrow its cards.
- **All your sessions share one Dominus server.** Each used to run its own copy. Working from a checkout? Run `./install.sh` again. Then restart your sessions once.
- **The Kibana key for short links goes in Dominus's `.env`.** Agents can't read it there. An exported `KIBANA_API_KEY` counts only when dominusd starts with it.
- **Counts on the collapsed sidebar.** Each icon shows its number in place of a plain dot, so you no longer have to open the sidebar to see it.
- **Testers watch the backend's logs while they test.** A tester follows the logs of the services behind the change, in Docker or in the environment it tests on, and an error a case causes fails that case.
- **The Jira board keeps itself up to date.** It now reads Jira again each time you open it or come back to the window, on the Tickets screen and in the Hub's Ticket board and Tickets widgets.
- **A ticket opens in a wide sheet.** Its description, links and comments from Jira sit on the left. Agents, PR and facts sit on the right, with what each agent last said and one green button for the next step.

### Fixed

- **Approvals can't be overwritten mid-click.** Approving, retrying or dismissing something at the moment its PR monitor updates it no longer loses the result or brings a dismissed one back.
- **The Hub's side panel closes when an approval is done.** Approve, reject or dismiss one, or dismiss a note, and the panel closes instead of staying open with nothing in it.
- **Log watchers no longer wake for every repeat of an error.** An id such as `pay_3ce08f0271` made each repeat look new, which used tokens for nothing.
- **A new PR gets one monitor, not two.** Its monitor already watches the pipeline, so Dominus no longer starts a second one for the same run just before it.
- **Old job retries no longer get stuck in Approvals.** When a PR gets a new push, a retry, manual job or deployment from the older commit leaves the list by itself, even if it already failed. History keeps the reason.
- **Ticking two kinds in Monitors › Pipelines quickly no longer unticks the second.** A settings refresh landing between the two clicks used to reset it.
- **Ticket agents no longer stop to ask about a worktree that isn't there.** A leftover git lock file could keep an agent from making its ticket's worktree, and Claude Code then asked you to approve entering the missing folder.

### Internal

- **A clean rebase can skip this repo's tests.** When an earlier run of the PR already passed on exactly the same files, CI reuses its results. `docs/rebase-ci.md` says when, and why GitLab has no safe way.
- **Groundwork for more than one window.** The desktop app can hold several windows, each with its own terminals, and CI tests them on GNOME and KDE.

## [0.3.0] - 2026-12-18

### New

- **Choose how many agents each group shows.** Groups in Sessions, Monitors included, now list
  everything. To cut long groups, turn on Limit agents shown per group in Settings › Agents and set
  the most to show.
- **See each agent's role.** Board, Sessions and Tickets label agents Worker, Reviewer, Tester,
  Writer, Todo, General or Monitor, and the label survives renames, restarts and reopening.
- **Automations.** One screen, under Work, for what Dominus does on its own, with a tab each for Jira,
  GitHub, GitLab and Sessions. Each rule says when, for whom, what to do, and whether it asks you first.
- **Rules for one person or repo.** Ignore a bot's review comments, or let pushes to one repo go out on
  their own. A username is checked on GitHub or GitLab once, when you add it.
- **Close a session when its PR is closed without merging.** It's off until you add the rule.
- **Automatic testers can use a test environment.** Pick one on a Tester rule in Automations, and the
  tester gets its URL, accounts and instructions. Like a tester you start by hand, it runs unsandboxed.
- **PR and ticket under the title.** Board and Sessions show an agent's role, PR and ticket on the line
  under its title, in place of its branch, and wrap a PR or ticket to the next line when it doesn't fit.
- **Page through drafts with the arrow keys.** With a draft open, ← and → open the one before or
  after it in the list. A small arrow at each side shows there is one to go to.
- **Home page.** Pick the page the desktop app opens on in Settings › General. It can be any page in
  the sidebar, and it's Board until you change it.
- **The Hub, a home screen of widgets.** Approvals, the Board, sessions, PRs, pipelines, tickets and
  more on one screen. Edit layout moves, resizes, adds and removes them, and saves as you go.
- **Set a default for any Jira list field.** Settings › Jira has Field defaults in place of Sprint team, so
  a squad, severity or any other list can be filled in for you. Your Sprint team choice carries over.
- **Choose how Jira comments go out.** Automations › Jira has a rule for comments agents write on a ticket:
  ask you, let the agent decide, or post on their own. They still ask you until you change it, and Approve
  always now works on them.
- **Diagrams stay after a session closes.** Diagrams lists them under the session's name until you
  remove them. To have them go with the session, turn on Remove diagrams when their session closes in
  Settings › Agents.
- **Copy a diagram or open its folder.** Two new buttons above each diagram copy it as an image and
  show its file in your file manager.
- **Logs.** Stream a service's logs from Docker or a kubectl context, filter by any field at any depth,
  and put two services side by side on one clock. Pods are grouped by problem, so 5 and 5,000 read the
  same.
- **Ask about log lines.** Pick lines and ask the logs chat about them, or comment on them and get the
  answer under the line. The chat knows what's on your screen, and it can't change anything.
- **Watchers.** Tell a background agent what to look for in your own words. It waits without using
  tokens and reports what matters on one Overview, and what needs you shows in Approvals too.
- **Scheduled retries.** A GitHub retry approved while its run is still going waits under
  Scheduled in Approvals and runs by itself when the run ends. Cancel it there.
- **See a monitor's session.** Picking a monitor on Monitors › Running opens its live session in
  a drawer under Events, like a log watcher's. Fold it away or drag its edge to resize it.
- **Flags on the code that needs your review.** With the new setting in Approvals on, agents mark the lines that need your
  judgement and set boilerplate apart, in the Changes tab and in Open PR and push approvals.
- **Start the tester when your review is requested.** In Automations, press Add next to Review requested
  and pick the tester from the menu. It tests the PR in its own worktree and reports in its session.
- **New session knows Dominus.** It gets the sandbox rules and your instructions, so it sends PRs
  through Approvals. Sessions reopened from Past do too, and a ticket's keeps its role.
- **Stop an agent while it works.** Working and Needs you sessions now have Stop too. Stopping one
  mid-task always asks first, even with Don't ask again on.
- **Test environments.** Save a URL, login and instructions in Settings › Environments, and pick one
  when you start a tester. It uses secrets by name, so their values stay out of the chat.
- **Trust a repo from Dominus.** New agent can trust a repo and start in one click. Any other
  agent Claude Code refuses there waits on the Board under Needs you, with the same button.

### Improved

- **Agents clear their own out-of-date approvals and notes.** Once a proposal or note no longer applies,
  its agent takes it down, including notes a monitor left for its session. It can't touch another
  agent's.
- **Approvals keeps its buttons on one line.** Push, Reject and the other main buttons stay one click
  away, and the session, PR and Approve always sit in a ⋯ menu. The labels under the title are gone.
- **Approvals previews a new PR's description.** It opens as formatted text, and a Preview and Markdown
  switch, like the one on ticket drafts, takes you to the editor.
- **Auto-approve and automation settings moved to Automations.** They start at their defaults, so set
  yours again there, Tickets' column rules too.
- **Automations is a list you can scan.** Every rule is one line with a short name and whether it's on.
  Pick one to see what it does and change it beside the list.
- **Each person, repo and Jira column has its own settings.** For new PRs, someone's own settings now
  win over Everyone else's, and Everyone else no longer includes you.
- **Hover any card on the Board.** Needs you, Done, Idle and Monitors now show the same popup as
  Working: the task, branch, model and context, or a monitor's latest event.
- **More in the Board popup.** Hovering an agent now shows its recap, the last message and who sent
  it, its worktree, and its PR and ticket, beside the model and context.
- **Read every changed file in one scroll.** Changes and an approval's diff share one viewer: files
  scroll in one list and fold on their own. The file tree marks the file you're reading, folds its
  folders and hides.
- **Closing a session opens the next one.** Close or stop the session you have open and the one below it
  in the list opens, or the top one if it was last. It used to show the closed session under Past.
- **Ticket writers rest between your notes.** A writer ends its turn once its draft is saved, instead of
  checking for notes until you file it. Your next note resumes the same session, even days later.
- **Ticket draft sessions stay off the Board.** Like monitors, they show on the Board and in Sessions
  only while they need you. Follow the rest of their work in Tickets › Drafts.
- **Pick folders from a list instead of typing the whole path.** In New agent, Logs and Settings, the
  folder field lists what's inside as you type. Press Tab or click to go in, Enter to use a folder.
- **Scroll back through every past session.** Past in Sessions and the Approvals history load more as
  you scroll, counts stop at 200+, and search in Sessions now finds any past session.
- **Watchers replace + Log watcher in Monitors.** Start one from Logs. The log-watcher skill still works
  in a terminal. Environments, Level and For are gone from Settings › Logs.
- **A PR monitor knows which session wrote the PR.** It's told that session and its transcript, so it can
  look up why a change was made. Its details panel has an "Opened by" row that opens that session.
- **A session lists the monitors watching its PRs.** A babysit running in another session shows under
  Monitors in its details panel. Click it to open that session, or stop it from there.
- **Monitors and Tickets use the same ⋯ menu as Approvals.** A monitor keeps Go to session on show, with
  its PR or pipeline, its Jira ticket and Stop in the menu. On Tickets, Refresh and the board are in it.
- **Notes and the Approvals history use the same ⋯ menu as Approvals.** It holds the session, the PR
  and now the Jira ticket, when there is one. Dismiss stays one click away on a note.
- **A past session's side panel opens its tickets and PRs, merged ones too.** It also opens the editor
  and folder while its folder exists. Remove from History and Reopen in new worktree sit in a ⋯ menu.
- **Dropdowns look the same everywhere.** Every dropdown and ⋯ menu now opens as the same dark, rounded
  list, with your current choice in green and a ✓ beside it.
- **One monitor for PRs and pipelines.** pr-babysit now watches a pipeline with no PR too. A failure
  that needs a fix on an open PR carries on as that PR's babysit, with its comments and rebases.
- **One name for PRs.** Settings, headings, lists and agents' instructions call both GitHub's and GitLab's
  PRs. One GitLab merge request is still an MR with its own ref, like MR !12, and GitLab's own settings say MRs.
- **Past in Sessions shows only your agents.** Finished monitors and ticket draft writers are left out.
  Press Show monitors and drafters under Past to list them too.
- **Sharper review flags.** The default flags prompt sets boilerplate apart and names high-risk areas.
- **Chats open with your own words.** Every agent gets Dominus's rules and your instructions in the
  system prompt, not above your message or under the ticket's facts.
- **Swap a ticket skill and keep the flow.** With any skill, the worker still opens its PR from a
  ticket branch, and the tester's screenshots still reach Jira.
- **Suggestions you can change.** Asking through AskUserQuestion is now in your instructions for every
  agent. If you've edited those, add it yourself.
- **Sessions reopens the session you left.** Go to another page and back, and the same session is still
  open. After a restart, Sessions opens the first one in the list.
- **Go from Sessions to a monitor.** Hover a row under Monitors in the Sessions list and press the new
  button beside the × to open it in Monitors. Clicking the row still opens its session.
- **The Monitors header in Sessions stays purple.** It no longer turns orange when a monitor waits for
  an approval. The row itself still says so.
- **The sidebar starts collapsed.** Each time the app opens, the sidebar shows only icons. The button at
  its top expands it until you close the app.
- **Ticket agents are named for their ticket.** Workers, reviewers and testers show as
  `TB-94: Ticket title` on the Board and in Sessions.

### Fixed

- **No gap above file names in Approvals.** As you scroll a diff, the file's header now stays at the
  very top, so lines of code no longer show above it.
- **Approvals names the PR or MR.** Names there now read PR!9 or MR!9 instead of a bare number, and searching
  the history for it finds it.
- **Automations menus match the rest of the app.** The lists in each rule open as dark, rounded menus
  with your current choice in green, and leave out choices another rule already uses.
- **A branch shows only its own changes.** A branch started from an `origin/main` newer than your
  local main listed everything main gained since. It now compares with whichever main it left last.
- **Context used drops right after a compact.** A session's ring no longer keeps the old figure until
  your next message. It shows an estimate, and the next reply gives the exact one.
- **Scripted `claude -p` runs no longer pop up as "New session".** They came and went on the Board and
  in Sessions with no name, often from tests or from Dominus's own short lookups.
- **Past finds sessions that moved into a worktree.** They're listed by that worktree and branch, and
  Reopen starts them there instead of being refused in the folder they started in.
- **Idle sessions keep their title.** A session Claude shut down for being idle no longer turns into
  "New session", its first prompt or a worktree-like name until you open it. History shows the same
  titles.
- **Fill any common Jira field in a ticket draft.** Text, number, date, person, ticket and list fields
  each have an input, whatever your project calls them. Optional ones are under More fields.
- **A refused ticket shows what to fix.** If Jira names a field when it refuses a ticket, the draft brings
  that field up for you to fill.
- **Bugs get your sprint and defaults.** A ticket goes to Jira with its sprint already set, and a value
  saved in Settings works on every issue type, even when Jira lists it separately for bugs.
- **A removed diagram stays removed.** It no longer comes back when you reopen its session or the app.
- **The Logs chat and log watchers stay in Logs.** They no longer show in Sessions, on the Board, in
  the command palette or in Session history. Open them from the Logs screen as before.
- **Leaving the Logs chat shows its button again.** Exiting the chat no longer leaves Claude's agent
  list in the drawer. You get Open the chat back, and the chat keeps running. A new End the chat
  button in the drawer's header stops it.
- **Monitors keep up when several PRs merge at once.** A pipeline watch no longer starts on a PR
  that's already babysat, and a retry on a PR's old head is refused, so it can't cancel the newer run.
- **Babysitters stop chasing every merge.** They read a failure's log before deciding what it is,
  and rebase once the head's pipeline has ended.
- **Monitors come back after a reboot.** With Restart stopped agents on, each monitor that was running
  picks up where it left off, in the same session. If one can't, a note in Approvals says why.
- **Monitors starts closed in Sessions.** Opening the group no longer leaves it open the next time
  Dominus starts.
- **A new monitor no longer flashes up in Working.** It stays under Monitors from its first second, and
  shows in Needs you only when it waits for your answer.
- **A reopened session keeps its name.** It no longer shows as New session until you send it a message.
- **Sessions list every PR they opened.** One opened through Approvals now shows in the
  session's Open list with the ticket its branch names, even from a folder that isn't a git repo.

## [0.2.1] - 2026-12-15

### New

- **Release notes before you update.** Details on the update notice shows what changed in every
  release since yours.
- **Pick a team by name.** Settings › Jira has a Team dropdown in place of the team ID box, and a
  Sprint team dropdown for a project with a team field of its own. New tickets get both.

### Improved

- **Opening Dominus no longer installs updates.** `dominus` opens the app on the version you have. The
  notice in the corner says when a release is out, and its Update button or `dominus update` installs it.
- **No more Ticket card in a session's details.** The Open list above it already links the ticket.

### Fixed

- **New agent keeps your picks.** Saved defaults that load late no longer replace a model, mode,
  effort, branch or sandbox choice you already made.
- **Agent search keeps the cursor.** A session terminal that loads while you type in Find an agent
  no longer takes the keys.
- **Ticket draft cards stay a readable size.** A long prompt is cut after four lines on its card, with
  the full text on hover, and long links wrap instead of running off the card or the open draft.
- **No error banner for sessions outside a git repo.** Opening one no longer shows "Couldn't read
  …/changes". Its Changes tab says the folder isn't in a git repository.
- **Plugins follow the version in use after an update.** If the app says the plugin is behind after this
  update, run the command it shows once.
- **Past count in Sessions.** Past shows 200+ when there are more than the 200 past agents it lists,
  instead of a flat 200.
- **Wrapped list items in ticket drafts.** An item that runs onto a second line stays one item in
  Preview.
- **Tickets that need a Sprint Team can be filed.** A ticket draft has a dropdown for Team, and for any
  required custom field you pick from a list. Before, a draft named the required field with no way to
  fill it.

### Internal

- **Grouped changelog.** Files in `changelog.d/` sort their bullets under New, Improved, Fixed and
  Internal, and the `unit` suite checks the format.

## [0.2.0] - 2026-12-14

- Approvals groups what waits for you by repo, then by the work it belongs to, so one MR's
  proposals sit together whichever agent raised them. Each group is named by its MR, ticket or
  branch, in the order set in Settings › Approvals › Name groups by, with the next name under it.
  A proposal's title bar shows the repo and that name above it, and its MR, ticket, branch,
  worktree and agent below it.
- Approvals has a History beside Waiting: pick a PR, ticket or branch and read everything that was
  sent, rejected, handed back or failed for it, newest first, with who approved it and the text or
  commits. Search covers names, results and text. It's kept for 90 days, and survives a reboot.
- Notes from your agents in Approvals open in the main pane when clicked, like a proposal, with the
  whole message, who sent it and Go to session, Dismiss and a link. Rows show two lines of the
  message. A note can now carry a detail line and a link (`add_note` takes `detail` and `url`), and
  pipeline watch notes fill them in with the run's summary and its page.
- The Submit to Jira button on a ticket draft centers its label.
- Each change writes its changelog bullets in its own file in `changelog.d/`, so PRs no longer
  conflict in `CHANGELOG.md`. `scripts/release.sh` gathers the files into the release's section and
  deletes them.
- Close sessions once their PRs merge, and Remove the worktree after a merge, no longer miss a PR that
  merged just before or during a Dominus restart. Its session used to stay open for good.
- Settings › Agents has Close ticket writers once their ticket is filed, off. Submitting a draft to
  Jira then closes the session that wrote it, as soon as it's idle.
- A comment on a ticket draft takes a reply only on its own version, so on v2 you can no longer
  reply to v1. Open v1 to reply there: that makes v1.1, even when v2 exists. A new note makes the
  next major version from the one you're on, so a note on v1.1 makes v3. The submit button names the
  version it files.
- Opening a version of a ticket draft no longer highlights what it changed. Show diff, beside Preview
  and Markdown, marks the lines added and removed since the version before, and goes off again when
  you open another version.
- Every thread under a ticket draft has Reply, so you can answer the agent or correct what it did.
  A change made for a reply is a minor version, such as v2.1, shown under v2 in the version
  history. A reply that needs no change gets an answer and no new version. Clicking a version, in
  a note or in the history, goes to the text it changed, and See the note goes back to the
  comment.
- The list view of ticket drafts shows each draft's version in its own Version column, no longer in
  front of the updated time.
- Opening an older version of a ticket draft shows its notes as they stood at that version: v1 has
  only the agent's first comment, v2 adds your note and the reply that made it.
- Pre-commit runs only the lint, type check, `unit` and `hub` hooks. The `contract`, `api` and
  `mods` suites need tmux, Unix sockets or the `claude` CLI, so they failed in Claude Code's
  sandbox and slowed every commit. CI still runs them on every PR.
- Approvals no longer shows the git command a push, or a new PR or MR, runs.
- When a ticket's worker starts, the hub assigns the ticket to you and moves it to the started
  column itself, and every ticket session gets the hub's own instructions for the facts, Approvals
  and proposals. A skill you pick for the worker, reviewer or tester in place of Dominus's is now
  held to the same ticket guards, so the README's checklist for those skills is gone.
- The known-repos list is served at `GET /v1/repos`, the source for every repo picker.
  `GET /v1/todos/repos` is gone.
- The agent list's "Show N more" and "Show N older" toggles are muted gray instead of green, so
  they no longer pull the eye from the agent names. They brighten on hover.
- Sandboxed commands no longer search your whole home folder for `.env` files before each one runs,
  which on a slower computer could make a 1 second command take a minute. The sandbox now hides
  `.env` files in the agent's folder, in its repo's main checkout and Dominus's own Jira login file.
  `.env` files in your other repos stay readable.
- A session's header is down to its title, with Stop when the agent is done or idle. Its ticket, its
  PRs, Editor, Open folder and Show in terminal are rows at the top of the details panel, and
  Changes and Diagrams get a Details button that opens that panel.
- The agent list in Sessions has a Monitors group between Idle and Past, folded at first, with every
  monitor across your agents. Its header counts the ones running, in orange when one needs you. A
  click opens the monitor's session and × stops it.
- Every group in the agent list folds from its header, which shows how many are in it: Needs you,
  Working, Done, Idle, Monitors and Past. Each stays as you left it.
- Submit to Jira on a ticket draft now closes the draft and takes you back to the Drafts board once
  the ticket is filed. If Jira refuses it, the draft stays open and shows why.
- A test server that can't start its socket now fails at once instead of waiting forever. The
  daemon log's `settings changed` line now records the new value of each switch, choice and
  number, so a setting turned off in the app can be traced to when it happened.
- A ticket card keeps what happened after its session closes. Once its branch has a PR, the card
  shows that PR's worst fact (failed checks, changes asked, running checks, behind) or how many
  approvals it has, then merged or closed. Without a PR it says how the last session ended and
  when. The ticket drawer gets a Pull request section with its checks, reviews, branch and any
  attached monitors, and Reopen on an agent whose session closed resumes it in its worktree.
- A ticket card shows its PR even when the PR merged or closed before Dominus saw it open. These
  cards used to say only "Worker finished": the PR is now looked up by the session's branch.
- Start in a ticket's drawer still starts the agent in one click, and Add details beside its status
  opens a field where you can write a note for it first. The note goes into its prompt after the
  ticket's facts. For a reviewer or tester, "+ Worker's session" adds a line that points the agent
  at the worker's Claude session transcript to read.
- The Todo screen always lists every repo's todos: the All repos / This repo switch is gone. Group by
  repo still splits the list up.
- `./test.sh unit` passes inside Claude Code's sandbox, so sandboxed agents can commit. The 9
  tests that need Unix sockets are skipped there, with the reason, and every test now times out
  after 60 seconds instead of hanging.
- The notice that a new release is out is now a teal notice in the bottom right corner, not an orange
  banner across the top, and can be dismissed until you next open the app. It also shows when an
  update is running, and says so if it fails.
- Settings › Approvals has View every file before a push, on. Turned off, a push or a new PR or MR
  can be approved right away, without ticking every changed file Viewed.
- The Board's Working lane lists agents by title, A to Z, so cards stay put while they work. Before,
  each tool call moved that agent to the top.
- Write draft in Create ticket now takes you to the Drafts board, where the new draft shows as a
  card. It no longer opens the draft's panel.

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
