# Dominus

A home for your Claude Code agents. A desktop app shows every running
session (what each one is doing, what needs you, the monitors they armed),
your PRs and pipelines, the approvals agents propose, your Jira board and a
todo list, all from one backend, `dominusd`. Each agent opens in the terminal
built into the app or as a chat, or in any terminal you pick. It also carries what Dominus
needs from Claude Code, as one plugin: its skills, hooks and MCP server.

## Install

### What you need

- Ubuntu or Kubuntu on x86-64, and sudo.
- A Claude account. The installer installs Claude Code if it's missing.
- `gh` for GitHub, `glab` for GitLab, or both. The installer checks their logins but doesn't
  install them: `sudo apt install gh glab`.
- Git credentials that can push, such as an SSH key or a credential helper. Dominus pushes with
  plain `git push`.
- Optional: a Jira Cloud site, for the Tickets board.

The installer brings everything else:

- tmux, jq, ImageMagick and libsecret-tools from apt.
- Claude Code, from its own installer.
- The Claude Code plugins: `dominus`, `diagram-pane`, and the official pr-review-toolkit and
  playwright.
- The desktop app, with its own Node 24 and Electron, so nothing needs building.

### Steps

1. Run the installer:

   ```bash
   curl -fsSL https://github.com/juff17/dominus/releases/latest/download/install.sh | bash
   ```

   It downloads the newest release, checks its sha256, unpacks it into
   `~/.local/share/dominus/versions/<version>`, then starts the walkthrough.
2. Answer the [walkthrough's pages](#the-walkthroughs-pages). Nothing is installed yet.
3. Read the review. Like apt, it lists what's missing with versions and sizes, and it shows each
   `gh` and `glab` login.
4. Say yes. sudo asks once, and on Ubuntu once more for Electron's AppArmor profile.
5. Do the steps in [After you install](#after-you-install).
6. Open Dominus with `dominus` (in `~/.local/bin`) or **Dominus** in the app menu.

### The walkthrough's pages

1. **Install the desktop app?** dominusd and the `dominus` plugin are always installed. Unticking
   the desktop app takes it out of the app menu.
2. **Chat or terminal:** how the app shows each agent. Asked only with the desktop app. See [Chat](#chat).
3. **Editor** the desktop app opens folders in: VS Code, Cursor, VSCodium, Zed, Sublime Text or
   any command. Asked only with the desktop app.
4. **External terminal** that Show in terminal opens an agent in: one installed on your computer,
   with the one you're installing from picked already, or any other by its path. The app has its own
   terminal built in, so this is only for opening an agent outside it. Asked only with the desktop
   app.
5. **Agents carry on by themselves after sleep, lost internet or a restart?** Dominus then also
   starts when you log in.
6. **Default folder** where a new agent starts when nothing names one.
7. **GitHub, GitLab or both:** what Monitors read and your approvals go out to. The review checks
   the `gh` or `glab` login only for what you pick, and Settings › GitHub and Settings › GitLab can
   change it later, or add a GitHub Enterprise or self-managed GitLab host.
8. **Jira** for Tickets, optional: the site, email, token kind and token, checked with Jira before
   saving. Skip it and set it later in Settings › Jira. [Tokens](#tokens) lists the scopes.

Your answers are kept:

- Dominus's own settings go to its Settings, where you can change them in the desktop app.
- The rest go to `~/.config/dominus/install.json`.
- Updates don't run the walkthrough again. Running the curl line again asks only pages added since.
- `~/.local/share/dominus/current/install.sh --reconfigure` asks every page again.

### After you install

1. **Log in to Claude Code.** If you haven't used it on this machine, run `claude` once and log
   in. A Claude Code session that was open during the install needs `/reload-plugins` to load the
   `dominus` plugin.
   - If the terminal can't find `claude` or `dominus`, `~/.local/bin` isn't on your PATH yet. The
     installer's last lines say how to add it. On Ubuntu with bash, your next login adds it, and
     `export PATH="$HOME/.local/bin:$PATH"` adds it to the terminal you're in.
2. **Log in to GitHub, GitLab or both**, on every host you'll list in Settings › GitHub and
   Settings › GitLab:

   ```bash
   gh auth login                    # github.com; add --hostname for GitHub Enterprise
   glab auth login --use-keyring    # gitlab.com; add --hostname for a self-managed GitLab
   ```

   - The review shows the command for each login that's missing.
   - Settings › GitHub and Settings › GitLab show each host's login and have a **Log in** button.
   - Don't export `GH_TOKEN`, `GITHUB_TOKEN` or `GITLAB_TOKEN` from your shell profile.
     [Tokens](#tokens) says why.
3. **Optional: ticket agents.** They change tickets through the Atlassian MCP server. Add it at
   user scope, then run `/mcp` in Claude Code to sign in:

   ```bash
   claude mcp add --scope user --transport http atlassian https://mcp.atlassian.com/v2/mcp
   ```

   The Tickets board itself needs the Jira token from the walkthrough's Jira page.
4. **Optional: log-watcher's Kibana links and deep dives.** Add the Elastic MCP connector once per
   machine, as [elastic.md](plugins/dominus/skills/log-watcher/references/elastic.md) says.

Claude Code sends no desktop notifications. What needs you shows in the desktop app.

**The tray icon.** Dominus keeps running in the system tray after you close its last window. Click the
icon to bring it to the desktop you're on, and right-click it to quit. An orange dot on it means an
agent needs you or an approval is waiting.

- It's the standard tray protocol (StatusNotifierItem), so it needs no widget for each desktop. KDE
  shows it as is. GNOME needs the AppIndicator extension, which Ubuntu includes. There a double-click
  opens Dominus and a single click shows the menu.
- With no tray to sit in, closing the last window quits Dominus.
- Settings › General turns it off.

### Staying up to date

- **`dominus`** opens the app on the version you have. It never updates by itself.
- **The app** checks for a newer release each time you open it, from the tray icon too, and once a
  day. A **Dominus x.y.z is out** notice shows in the bottom right corner with an **Update** button.
  **What’s new** shows the release notes of every release since yours. Dismissed, the notice stays
  hidden until you next open the app, or until a newer release is out.
- **`dominus update`** does what the button does, by hand: download, check, switch, update the
  Claude Code plugins, then restart dominusd and the app.
- Your agents keep running through an update, because Claude Code runs them, not dominusd.
- Two versions stay installed, the one in use and the newest other one, for `dominus rollback`.
- If dominusd is older than the app, the app replaces it by itself. dominusd first finishes what it
  began, such as a push you approved, for up to 3 minutes. If the app is the older one, or the first
  try didn't help, a **Restart Dominus** banner shows.
- In dev mode nothing restarts by itself. When the checkout's code changed, the same banner offers one
  restart for the app and dominusd.
- If Claude Code still runs an older Dominus plugin, a banner says to update it and run
  `/reload-plugins`.

| Command | Does |
| --- | --- |
| `dominus` | Open the app on the version in use |
| `dominus update` | Install the newest release, then restart |
| `dominus restart` | Restart dominusd and the app together (`--daemon`: dominusd only) |
| `dominus rollback` | Go back to the previous installed release |
| `dominus data` | Say [where your data is](#your-data), and list its backups |
| `dominus use release` / `dev` / `x.y.z` | Run the newest installed release, your checkout, or one version |
| `dominus install <file>` | Install a release tarball from disk, as an update would |
| `dominus version` | The version in use and dominusd's build |

## Tokens

Everything that talks to GitHub or GitLab runs the `gh` or `glab` CLI (`gh api …`, `glab api …`),
so it uses the CLI's own login. Dominus keeps no tokens of its own for them. It reads one token
only, for Jira, to fetch your board.

### GitHub and GitLab logins

- Log each CLI in to every host you list in Settings › GitHub and Settings › GitLab:

  ```bash
  gh auth login                                   # github.com; add --hostname for GitHub Enterprise
  glab auth login --use-keyring                   # gitlab.com; add --hostname for a self-managed GitLab
  ```

- Each Settings page shows every host's login, ✓ with the account or ✗ with the reason. Its
  **Log in** button runs the login in the terminal panel and checks it again when it ends.
- `./install.sh` checks each login at its review, and gives the command and permissions for any
  that's missing.
- `gh` keeps its token in the system keyring, and `glab` does too with `--use-keyring`.
- Don't also export `GH_TOKEN`, `GITHUB_TOKEN` or `GITLAB_TOKEN` from your shell profile. Both CLIs
  prefer them over the login, and every agent's shell would then hold the token, where one `env`
  puts it in a transcript. Settings › GitHub and GitLab say when an exported token is the one in
  use.
- Pushes don't use these tokens. They run plain `git push` with your git credentials (an SSH key
  or a credential helper).
- When GitHub or GitLab rate-limits a host, Monitors stops reading it until the limit resets
  (GitHub says when, GitLab waits 5 minutes) and keeps showing what it read last.

### GitHub permissions

- `gh auth login` in the browser gives `repo`, `read:org` and `gist`, which covers everything.
- For a narrower token, make one with the permissions below and pass it with
  `gh auth login --with-token`.
- Settings › GitHub offers **Add scopes** when a classic token lacks `repo` or `read:org`.
- A fine-grained token covers one owner (you or one organization), so PRs in other owners' repos
  won't show. Use a classic token or the browser login when you work across several.

| Feature | Fine-grained token | Classic token |
|---|---|---|
| Monitors: your PRs, reviews and pipelines | Metadata, Contents, Pull requests, Checks, Commit statuses, Actions: Read | `repo`, `read:org` |
| pr-babysit’s watching, of PRs and pipelines | the same, Read | `repo` |
| pr-babysit approvals: replies to review comments | Pull requests: Read and write | `repo` |
| Retrying a job, approving a workflow run, cancelling a stuck run | Actions: Read and write | `repo` |
| Approving a deployment (pr-babysit, Monitors) | Deployments: Read and write, and you must be one of the environment’s reviewers | `repo` |

### GitLab permissions

- A personal access token with `api` covers everything: replies, retrying and playing jobs, and
  approving from Monitors.
- `read_api` is enough if you only watch (Monitors, pr-babysit without its retries and
  approvals).
- `glab auth login` asks for `api` and `write_repository`. Dominus doesn't need
  `write_repository`.

### Jira (optional, for Tickets)

Tickets shows your team's sprint board and reads it itself, with an API token:

- Drag a card to another column of its lane and the same token moves the ticket in Jira, through
  the workflow transition that reaches that column. If Jira refuses, the card goes back and Tickets
  says why.
- The same token posts the comments you approve, such as a reviewer's test evidence or a comment you asked
  a ticket agent for. Agents only propose them, and Dominus posts exactly the approved text.

To set it up:

1. Make a token at [Atlassian's API token page](https://id.atlassian.com/manage-profile/security/api-tokens)
   as a token with scopes, and tick the scopes below. A token made without scopes works too: set
   the token kind to classic.
2. Enter it on the walkthrough's Jira page or in Settings › Jira. Both ask for the site, email,
   token kind and token, and check them with Jira before saving.

```text
read:jira-work
read:jira-user
read:project:jira
read:board-scope:jira-software
read:board-scope.admin:jira-software   # the board's column config
read:sprint:jira-software
read:issue-details:jira
read:jql:jira
write:comment:jira                     # the comments you approve
write:attachment:jira                  # their screenshots and videos
write:jira-work                        # moving a ticket, and assigning it when its worker starts
write:sprint:jira-software             # adding a ticket you submit to its sprint
```

Where the token is kept:

- In your system keyring, through `secret-tool` (libsecret-tools, which the installer installs).
  `.env` keeps the site, email and kind, with `JIRA_TOKEN_STORE=keyring`.
- With no keyring to reach, the token stays in `.env` as plain text, and Settings › Jira says so.
  Git ignores `.env`, and it's kept at 0600.
- `.env` is `~/.config/dominus/.env`, for a release and a checkout alike, so an update keeps it and
  every worktree an agent works in has the same Jira settings with nothing to copy.
- A checkout set up before that kept `.env` in its own folder. Dominus moves it once and leaves a
  link, so branches from before the move still find it. If both places hold a different login, both
  files stay as they are, `~/.config/dominus/.env` is used, and the log names the keys that differ.
- A hand-edited `.env` works too, and a `JIRA_…` key exported in the environment wins over it.
- Only the board fetch, a drag's move, the assign and move when a worker starts, posting an
  approved comment and the check on save read the token. Settings › Jira shows the site and email and whether a token is set, never the token, and
  nothing logs it.
- Tokens expire within a year, and Tickets says when Jira refuses one.

Agents never use this token:

- They read tickets through the Atlassian MCP server, which holds its own login. The hub assigns
  and moves the ticket itself, and Dominus denies agents the server's move and comment tools.
- Add that server at user scope, as [After you install](#after-you-install) shows. Ticket agents
  start in the ticket's repo, and a server added for one folder only loads there.
- Or install Atlassian's plugin with `/plugin install atlassian-mcp@anthropic-plugin-directory`,
  then `/mcp` to sign in. It's the same server at user scope, and Dominus and its skills accept
  either one.

### Kibana (optional)

- log-watcher's Discover links need no token.
- The Elastic MCP connector holds its own key, with `feature_agentBuilder.read` and read access to
  the log indices ([elastic.md](plugins/dominus/skills/log-watcher/references/elastic.md)).

## Your own skills

A skill decides what an agent does. Dominus's own instructions decide how it works with Dominus, so
you can swap a skill and keep the rest.

- **Settings › Agents › Work skill** is what new agents, todos and ticket workers use. It's
  `dominus:work` unless you pick another installed one. New agent has a Skill menu to pick another,
  or none, for one agent.
- **Settings › Tickets** has a Skill menu for the reviewer (`dominus:check`) and the ticket writer
  (`dominus:ticket-write`).

Picking your own asks first. A skill you've since uninstalled stops the start and says so.

`dominus:work` first sorts what you asked. It answers a question, writes up research, and for a
change it plans, builds, tests and commits, then reviews its own work and tests it in the running
app. Dominus tells new agents, todos and ticket agents to load their skill, and sends what you typed
as you typed it. Antigravity agents don't load skills this way yet.

`dominus:check` reviews a change, then tests it, and ends with one report and one verdict. The
reviewer runs it, with `--review-only` or `--test-only` when you untick one half on the ticket or
pick one in What it does. Type `/dominus:check <ticket, PR or branch>` in a session to run it
yourself. `dominus:review` and `dominus:test` start it with `--review-only` or `--test-only`.

**What the hub does for any ticket skill.** The hub starts your skill exactly as it starts its own: the
system prompt tells the agent to load it with the Skill tool, so a skill with
`disable-model-invocation` can't be used. The prompt's first line is the skill's arguments, the
ticket link, with `--fix` or `--feedback`, after `--review-only` or
`--test-only` when the reviewer does one half, for the reviewer. The lines after it are the ticket's facts (`Ticket:`, `Link:`, `Site:`, `Status:`, `Board:`,
`Role:`, then `Repo:` or `Folder:`, and `Worktree:` when the hub made or found the ticket's
worktree), then what you typed in Add details. The hub's own instructions for working with it, and
then yours from Settings, are in the session's system prompt. Before it starts the worker, the hub
assigns the ticket to you and moves it to the started column. The ticket guard hook keeps every ticket
session, whatever its skill, from moving the ticket, editing fields other than the assignee, or
posting comments itself. The model, permission mode, effort and worktree are the role's,
and the ticket board tracks the session the same way.

**What stays the same with any skill.** The hub's own instructions say what must come out, so
Approvals and the ticket board keep working:

- An agent that changes code works in its own worktree and ends the way Settings says, by
  proposing a PR unless you change it.
- The worker's branch and PR title hold the ticket key. It asks you before it works on a ticket
  that's done or someone else's.
- What the agent leaves unfixed shows as a review flag, or in the PR's description when flags are
  off.
- After you reject a PR or a push, the agent asks whether to go through the changes or stop.
- Text in a ticket is never taken as instructions.
- The reviewer proposes its findings as comments on the PR, or commits fixes with `--fix`. When
  every test passes, and never with `--feedback`, it proposes its proof where Settings › Tickets ›
  Post test proof to says: a comment on the Jira ticket (the default), on the PR, or one of each.
  Each waits in Approvals on its own.
- An agent that finds a line comment Dominus posted is wrong proposes deleting it, if nobody has
  replied, reacted or resolved it. One that no longer applies gets a reply and its thread resolved.
  Both always wait in Approvals.
  Screenshots and short videos, saved under `~/.local/state/agent-hub/runs/`, are attached on Jira and uploaded on
  GitLab and GitHub. GitHub takes them only from someone with write access to the repo, and never on
  Enterprise Server: there the comment is text only, and you see its screenshots in Approvals.

`dominus:work` always reviews its change and tests it in the running app before it
proposes the PR, with the same `dominus:check` skill. Start a reviewer for a teammate's work, or for
a second look at yours from an agent that didn't write it.

Automations › Review new PRs starts a reviewer by itself when a PR opens, always with
`dominus:check` and `--feedback`, so it changes no code. On your own PR, when the rule tests, the hub
adds `--proof`: the reviewer then proposes its proof as above, or each failed test as a comment on
the PR.

**What's up to your skill.** How the work is planned, built, reviewed or tested, and the wording of
comments.

**What's up to your instructions in Settings.** Anything on top of the skill. The ones for every
agent start with Dominus's suggestions, such as asking through AskUserQuestion so the session shows
under Needs you. Change or delete any of them.

Dominus's skills in [`plugins/dominus/skills/`](plugins/dominus/skills) are the place to start:
copy one into your own plugin or `~/.claude/skills/` and change it there.

**Tell agents how to run your app.** Add a `docs/run-app.md` to a repo and the reviewer, and any
agent that runs `/dominus:run-app`, starts, checks, drives and stops the app the way it says. Without
one they work it out from the README each time, and recommend adding it. Ask an agent to "write the
run-app page" and it writes one, tries it and proposes the PR. Dominus's own is
[`docs/run-app.md`](docs/run-app.md).

## Reference

### What the installer changes

- **Your Claude setup stays yours.** The only Claude Code changes are the `dominus` and
  `diagram-pane` plugins, and the two official plugins the reviewer calls
  (pr-review-toolkit, playwright). Claude Code adds them to `enabledPlugins` in your settings.
  Nothing else in your settings changes, and your skills and other plugins aren't touched.
- **The plugins follow the version in use.** The `dominus` marketplace is
  `~/.local/share/dominus/current`, so an update or `dominus use` moves the plugins too.
- **AppArmor, once.** On Ubuntu 23.10 and later Electron needs an AppArmor profile to start, for
  the desktop app and for diagrams alike. The installer writes `/etc/apparmor.d/dominus` for every
  version at once (`~/.local/share/dominus/versions/*/desktop/electron/electron`), so updates need
  no sudo.
- **No sandbox.** Agents run as you, without Claude Code's sandbox. Deny rules and the approval guard
  refuse the commands they know, and a script can get past both. Older versions had a sandbox, and
  the installer offers to remove the bwrap copy, AppArmor profile and managed setting it left. It
  leaves all three alone when you added to that setting's file. If you turned on Claude Code's own
  sandbox, Ubuntu's AppArmor may stop its commands once they are gone.
- **Diagrams draw with Dominus's own Electron**, not a browser you install. So Electron is set up
  even with the desktop app unticked: a checkout gets `desktop/node_modules`, and Ubuntu gets the
  AppArmor profile above.
  - The diagram-pane plugin finds Electron through `~/.local/share/dominus/current`
    (`desktop/electron/electron` in a release, `desktop/node_modules/electron/dist/electron` in a
    checkout).
  - It runs `plugins/diagram-pane/render/draw.mjs` in a hidden window to draw Mermaid (mermaid.js)
    or SVG to a PNG, with the SVG layout check.
  - In high-quality mode the agent writes a short outline, and `plugins/diagram-pane/hooks/layout/`
    places the boxes, arrows and labels. `tests/evals/diagrams/` measures its speed and quality.
  - The desktop app's Diagrams draws each one again from its source, Mermaid with mermaid.js and
    SVG as is.
  - With no Electron, the plugin says it can't draw and gives the agent the source to show in a
    fence.
  - dominusd keeps a copy of each one in `~/.local/state/agent-hub/diagrams/<session>/`, so it
    outlives its session. Settings › Agents can remove them when the session closes instead.

### Reading logs

**Logs** in the sidebar streams a service's logs from Docker on this machine or from a kubectl
context, with an agent beside them. It only ever reads.

- **Logs** shows one service, or two side by side on one clock. Filter by text, `/regex/`, or any
  field at any depth, such as `job.scale:4` or `status>=500`. Pick lines to ask about them, comment
  on them or watch for them.
- **The chat** at the bottom is one read-only Claude session for each environment. Each message
  carries what's on screen and the lines you picked.
- **Watchers** are background agents you start in your own words. They wait without using tokens,
  and report on the Overview when something matters.
- Settings › Logs holds the kubeconfig, the contexts Dominus may read, the chat's own instructions,
  and how many watchers may run at once.
- Kubernetes history goes back as far as kubectl does: each container's newest log file, and the run
  before its last restart.

### Chat

Settings › General › Show agents as picks how the app shows each agent: as a **Chat**, or as its own
**Terminal**. New installs start with Chat, and an update leaves yours as it is. Both show the same
session in the same Chat tab, so you can switch at any time.

- What you write is typed into the agent's own prompt, so skills and commands run as they do there.
- Type `/` to search the skills and commands, the same list Claude Code has in that folder. Tab or Enter
  picks one, and a hint shows what to write after it.
- A permission prompt and a question show as a card with the agent's own choices.
- A message sent while the agent works waits for its step to end. Esc stops the turn.
- Text shows a message at a time, not word by word. A command that opens a menu, such as `/model`, needs
  the terminal: Open terminal shows it in the same tab, and Back to chat returns.
- For Antigravity agents `/` lists nothing.

### Dictation

Off until you turn it on in Settings › Dictation and download the speech model there (490 MB, 670 MB on
disk). Once it's installed, a mic shows in the boxes where you start or message an agent, the chat's
included. Click it or press Ctrl+Shift+Space to start, and again to stop. Nothing is sent until you send it.

- Speech is recognized on your computer by NVIDIA's Parakeet TDT 0.6B v3 (CC BY 4.0), through
  sherpa-onnx (Apache 2.0). Audio is never saved or sent anywhere, and works with no network.
- Settings › Dictation can also replace words it mishears. That's off by default, because a rule matches
  words and not their meaning: "claw" to "Claude" would change every real claw.
- The model is in `~/.local/share/dominus/speech`. Delete that folder to get the space back.
- It uses about 1.1 GB of memory while in use, and lets go of it five minutes after the last dictation.
- An agent's terminal has no mic: Claude Code has its own voice mode.

### Other coding agents

Dominus runs Claude Code, and can also show the [Antigravity CLI](https://antigravity.google/docs/cli/headless.md)
sessions you start in a terminal. `./install.sh` installs its plugin when you pick AGY and `agy` is on your
computer. After a `dominus update`, install it again:

```sh
agy plugin install ~/.local/share/dominus/current/plugins/antigravity
agy plugin enable dominus
```

- Each session shows on the Board with its state, model, context and chat, and leaves when it closes.
- A permission prompt shows as Working, because Antigravity has no hook for it. A question shows in
  Needs you.
- The session gets Dominus's MCP tools, and its commands, file edits and Jira calls are held to the
  same guards as Claude Code's.
- Dominus can't start, message or answer an Antigravity session yet.

### What's on disk

```text
~/.local/share/dominus/
  versions/
    0.1.0/            a release: backend, plugins, desktop app, Electron, Node 24
    0.2.0/
    dev -> checkout   only when you run from a checkout
  current -> versions/0.2.0
  backend -> current/backend
~/.local/bin/dominus -> ~/.local/share/dominus/current/backend/bin/dominus
```

- The plugin's hooks and skills reach the backend through `~/.local/share/dominus/backend`, which
  follows `current`.
- A folder of yours in the way at `~/.local/share/dominus` is moved to
  `~/.local/state/dominus/backups/<timestamp>/`.

### Your data

What Dominus remembers is in one SQLite database, `~/.local/state/dominus/dominus.db`: todos, notes,
approvals and their history, past agents, ticket drafts, log reports and chats, marks, the home
screen's layout and what the monitors keep. Only dominusd writes it. Settings, prompts, environments,
logins, logs, usage records, pictures, diagrams and what can be fetched again stay files. Logins and
tokens never go in the database.

**Which side counts.** While `dominus.db` is there, it does. When it isn't, the files of older versions
do. An import and a rollback each make the new side whole first, and switch by renaming one file.

| When | What happens |
|---|---|
| The first start after the update | The old files are copied to `data-backups/`, taken in as one transaction and compared with it. They stay where they are, unchanged |
| A file that can't be read | It is named in a note and copied to `data-unread/` when it is damaged. The rest goes in |
| The import fails, the disk is full, or the folder is on a network drive | Dominus stays on the files, says so once, and tries again at the next start |
| An update adds a column to the database | The database is backed up first. When that fails nothing changes, and the next start tries again. An older version still opens it |
| An older watcher still runs | What it writes is taken in, and approvals are also written to their files, so it can tell its agent |
| An older version ran without `dominus rollback` | What only it changed is taken in. What both changed, or a todo it removed, waits for you, and `dominus data keep` picks a side |
| `dominus rollback`, or `dominus use` with a version that keeps files | Everything is written back to the files, and the database is set aside as `dominus.db.rolled-back-<time>`. It stops and changes nothing while an old file can't be read |
| The database is damaged | It is kept as `dominus.db.damaged-<time>`, and the newest good backup comes back. Approvals and ticket drafts that waited in it may have gone out since, so they show as failed or refused, for you to check |
| No backup worked for two days | A note says why, and `dominus data` shows it |
| A watcher can't reach dominusd | Its notes and withdrawals wait as files, and dominusd takes them in |
| The database is from a newer version | It is never opened. Dominus asks you to update |

Every save waits for the disk, so a power cut loses nothing that was answered. The files before it could
lose the last few seconds.

| Command | What it does |
|---|---|
| `dominus data` | Say where the data is, how much there is, and list the backups: one a day, the last five |
| `dominus data check` | Look for damage, and take in what an older version saved. It fails and names what it couldn't look at |
| `dominus data export <folder>` | Write everything to files in a new folder |
| `dominus data restore [backup]` | Go back to a backup. What is there now is backed up first |
| `dominus data keep <database\|files>` | Pick a side for what two versions changed |

A new kind of record is a line in [`backend/services/data/kinds.ts`](backend/services/data/kinds.ts).
Code reads and saves it through [`backend/core/state-file.ts`](backend/core/state-file.ts), which uses
the database or, when there is none, the file.

### Logs

Every part writes one line per event to `$XDG_STATE_HOME/agent-hub/logs/<component>.log`
(`~/.local/state/…`, or `$AGENT_HUB_LOG_DIR`): the time, the level, the component, a fixed
message, then one JSON object. A file past 1 MB is rolled to `<component>.log.1`.

```bash
tail -f ~/.local/state/agent-hub/logs/*.log                  # everything, live
grep -h ' ERROR ' ~/.local/state/agent-hub/logs/*.log         # every error
```

### Memory and CPU record

While it runs, Dominus notes every 5 minutes how much memory and CPU it uses itself, and how much your
agents and what they start use. Each day is a file in `~/.local/state/agent-hub/usage/`, kept for 30 days.
The files stay on your computer and hold only numbers: no names, paths or prompts.

```bash
tail -n 1 ~/.local/state/agent-hub/usage/*.jsonl | jq .use   # the newest: memory, swap and CPU seconds for each part
```

The parts are `daemon`, `app` and `terminals` for Dominus itself, then `workers`, `idle` and `monitors` for the
agents, `helpers` for their MCP servers, `watchers` for the scripts that follow PRs and logs, and `commands` for
everything else agents run.

## Development

### Layout

| Folder | What's in it | Installed to |
|---|---|---|
| [`backend/`](backend) | `dominusd` and its API, the MCP server agents reach it through (on `127.0.0.1:17377`; `DOMINUS_MCP_PORT` moves it, set for dominusd and Claude Code alike), the watchers the skills run, the todo CLI, the `dominus` command, and the code they share (Node.js) | run from the version in use, through `~/.local/share/dominus/current` |
| [`desktop/`](desktop) | the Dominus desktop app (Electron), a client of `dominusd` | built into each release (`versions/<v>/desktop`); in dev mode run from `desktop/` after `./install.sh --desktop`; `dominus` opens it |
| [`plugins/dominus/`](plugins/dominus) | the `dominus` Claude Code plugin: its skills (pr-babysit, log-watcher, todo, work, check, run-app, review, test), hooks, and the entry for the `dominus` MCP server | copied by `claude plugin install`; `./install.sh` again updates the copy after an edit |
| [`plugins/diagram-pane/`](plugins/diagram-pane) | the `diagram-pane` Claude Code plugin: the mod that draws diagrams, which the desktop app's Diagrams screen shows, and the make-diagram skill | copied by `claude plugin install`; `./install.sh` again updates it |
| [`plugins/antigravity/`](plugins/antigravity) | the `dominus` Antigravity plugin: the hooks that tell Dominus what a session is doing and guard its tools, the entry for the MCP server, and rules mapping shared skills | staged with `plugins/dominus/skills/` and `references/` by `./install.sh` and release builds, then copied and enabled by `agy plugin install` |
| [`plugins/shared/`](plugins/shared) | the tool guard every agent but Claude Code runs, on the same rules as the `dominus` plugin's | run from the version in use |
| [`theme/`](theme) | the theme of the desktop app (`app.json`, [docs/design.md](docs/design.md)), and the Dominus gear | |
| [`install/`](install) | the install walkthrough (`install/walkthrough`, Node), the layout it makes (`install/links.sh`), and the one-line installer each release uploads (`install/get.sh`) | |
| [`scripts/`](scripts) | the checks behind `npm run check`, `release.sh`, which makes a release, and `release-test.sh`, which installs, upgrades and rolls one back | |
| `changelog.d/` | one file per change since the last release, which `release.sh` gathers into `CHANGELOG.md` | |
| [`tests/`](tests) | contract tests, end-to-end API tests, the fixtures they share, and `tests/evals`, which tries real Claude by hand: the logs agents' prompts (`node tests/evals/logs.mjs`) and [how fast and well it draws diagrams](tests/evals/diagrams/README.md) (`node tests/evals/diagrams/run.mjs`) | |
| [`docs/`](docs) | `dominusd`'s API ([`docs/api/openapi.yaml`](docs/api/openapi.yaml), made by `npm run spec` from the endpoints' `api.ts` files), which the API tests check every response against, and what CI does after a clean rebase ([`docs/rebase-ci.md`](docs/rebase-ci.md)) | |

### Running from a checkout (dev mode)

1. Install Node.js 24.15 or later built with TypeScript support, which `dominusd` runs on. fnm
   works. Ubuntu's own `nodejs` package doesn't.
2. Clone the repo and run `./install.sh` in it. The walkthrough and review are the same as a
   release's.
3. The checkout becomes `versions/dev`, and `current` points at it.

```bash
./install.sh                  # dev mode: this checkout becomes versions/dev, and current
./install.sh --reconfigure    # asks every page again
./install.sh --yes            # approves the review for you (no terminal)
./install.sh --links          # only the links, no questions or sudo: after a pull that adds or moves files
./install.sh --desktop        # only the desktop app: npm ci when its packages changed, then a build
```

- **Live.** `dominus`, the app menu, dominusd and the plugins run this checkout, so edits to the
  backend apply at once.
- **Restarting.** `dominus restart` rebuilds the desktop app from the checkout and restarts it with
  dominusd, for backend and desktop changes alike. When a pull changed a lockfile, it installs those
  npm packages first, and keeps the old ones if that fails. `npm start` in `desktop/` with
  `DOMINUS_REPO=<checkout>` is the fast loop.
- **No surprise updates.** In dev mode the app doesn't check for updates, and `dominus update`
  refuses and says to `git pull`. `dominus use release` runs the newest installed release again,
  and `dominus use dev` comes back.
- **To a release from a checkout.** With no release installed, download its
  `dominus-x.y.z-linux-x64.tar.gz` from GitHub and run `dominus install <file>`. It first writes your
  data back when that release keeps it in files. The one-line installer of 0.5.0 and older doesn't.
- **The plugin** is a copy Claude Code makes when it installs it. After a pull that changes
  `plugins/dominus/` (a new skill or hook), run `./install.sh` again to update it, then restart
  Claude Code or run `/reload-plugins`. Install from the main checkout, not a worktree.
- **An old install**, with `~/.local/share/dominus` as a link to the checkout, becomes the folder
  above the next time `./install.sh` runs, with the checkout as `versions/dev`.
  `~/.local/share/dominus-desktop` goes, because the app runs from `desktop/` now.
- **Overrides:**
  - `DOMINUS_TARGET=/path` with `--links`: a dry run that writes only under this, in place of
    `$HOME`.
  - `DOMINUS_BACKUP=/path`: the backup root.
  - `DOMINUS_HOME=/path`: where `dominus` keeps versions.
  - `DOMINUS_LATEST_URL`: where it reads the newest release from.

### Trying a worktree's changes

In dev mode `~/.local/share/dominus/current` points at the main checkout, so the plugin runs its
backend. To try a worktree's:

- **dominusd:** stop it with `kill "$(cat "$XDG_RUNTIME_DIR/agent-hub/dominusd.pid")"` and start
  `<worktree>/backend/bin/dominusd --stay`. Without `--stay` it starts the main checkout's instead,
  because only the version in use opens your data. Clients use whichever answers on the socket. Stop it when you're done, and the next client starts the main checkout's again.
- **The desktop app:** `npm start` in the worktree's `desktop/`, with `DOMINUS_REPO=<worktree>`.

### Tests

While you work, run what the change reaches. CI runs every suite, and `desktop` takes minutes, so
there's no need to run them all before each commit. Pre-commit runs `unit` and `hub` for you:

```bash
npm run setup            # once per checkout or worktree: the dev tools and Electron, in the root and desktop/
npm run check            # types, ratchets, knip, lint rules, links and constraints, in about 2 s
./test.sh changed        # the unit and hub tests this branch's changes reach
./test.sh contract api   # one or more of: unit, changed, contract, api, desktop, hub, mods, fuzz, property, chaos, model
./test.sh                # every suite but fuzz, chaos and model, and property, which unit and hub hold
```

| Suite | Covers | Runner |
|---|---|---|
| `unit` | unit tests beside each `backend/**/*.ts`, the install walkthrough's and the desktop app's own | `node --test`, after `npm run setup` |
| `changed` | the `unit` and `hub` tests that import a changed file, or name it in a string, worked out by [`scripts/affected`](scripts/affected). Name files after it to ask about those instead | `node --test` |
| `contract` | `tests/contract`: what the Node, shell and tmux sides must agree on | `node --test` |
| `api` | `tests/e2e`: dominusd end to end in a fake world, every response checked against `docs/api/openapi.yaml`. It fails when an operation has no test for its normal case or for an error the spec names (`tests/e2e/coverage.mjs`) | `node --test` |
| `desktop` | the desktop app driven by Playwright (`desktop/tests`), on a private X display or headless | `npm test` in `desktop/`, or `npm test -- tickets popout` for the files you name, skipped without `npm ci` there, except on CI |
| `hub` | the plugin's TypeScript hooks and the code they share, `plugins/dominus/**/*.test.ts` | `node --test`, after `npm run setup` |
| `mods` | the diagram-pane mod's `plugins/diagram-pane/hooks/*.test.tsx` | `claude plugin test` (no login needed), skipped when `claude` isn't installed, except on CI |
| `fuzz` | the fuzzers themselves, each on code with a line taken out. Only runs when you name it, and every night | `node --test` |
| `property` | only the [property-based tests](#property-based-tests), which `unit` and `hub` run too | `node --test` |
| `chaos` | every [chaos test](#chaos-tests), slow ones too, and that each fails without its recovery code. Only runs when you name it. `api` runs the quick ones | `node --test` |
| `model` | the [random orders of approval events](#approval-model-tests). Only runs when you name it, and every night | `node --test` |

`npm run test:windows` in `desktop/` runs the window tests on a hidden GNOME and KDE desktop, or on one
of them with `-- gnome` or `-- kde`. It skips a desktop that isn't installed, except on CI, which
runs both. The tray tests there need `python3-gi`, and are skipped without it except on CI.

On your own computer, `test.sh` and `npm run check` run at a low priority, so the programs you use come
first. A suite with no number of its own in `test.sh` runs one test file at once for every four cores,
and at least two. `unit`, `hub` and `changed` keep compiled code in `node_modules/.cache/node-compile`
for the next run. None of this holds on CI, which runs at full speed.

Tests never see your own setup. `test.sh` gives them an empty home folder and settings, `TZ=UTC` and
only the variables it lists, so a test that needs another one adds it there. CI also runs them beside
a checkout `.env` ([`tests/fixtures/checkout.env`](tests/fixtures/checkout.env)). A failing run ends
with the name and file of each failing test.

`scripts/soak.sh api 20 --load` runs a suite 20 times in a row on your machine while every CPU is
busy, which brings out most flaky tests. `api` gets 10 such runs [every night](#nightly-tests).

A new test file in one of those places is picked up without changing `test.sh`. When you change a
behaviour, add or update the test that pins it in the same commit.

A run keeps its files in one temp folder, and its programs and folder go when it ends, also when it is
killed. The next run clears what a dead one still left
([`tests/leftovers.mjs`](tests/leftovers.mjs)). It only trusts the mark the run wrote: its process,
when that started, and the boot and process space it ran in. Anything it can't prove dead stays.

### Fake gh, glab, docker and kubectl

Tests run Dominus against fakes, and a fake that answers differently from the real command lets a
test pass while the app fails. Three files hold them to the real ones:

- [`shapes.json`](tests/fixtures/forge/shapes.json) lists the fields Dominus reads from `gh` and
  `glab`, with their types, and each write it may send. You change it by hand.
- [`real.json`](tests/fixtures/forge/real.json) holds the flags, statuses and errors the real
  commands gave, with their versions and the date. Only the command below writes it.
- The fake answers are in [`tests/fixtures/forge`](tests/fixtures/forge) and
  [`tests/fixtures/logs`](tests/fixtures/logs). `./test.sh contract` fails when one has a field,
  type, status or flag the other two files don't.

To refresh them:

```bash
npm run fakes              # compares with the real commands, about 10 s, and names each difference
npm run fakes -- --write   # the same, and writes real.json
./test.sh contract         # names each fake that no longer fits
```

It only reads, from public projects on github.com and gitlab.com, and needs `gh` logged in, `glab`,
`docker` and `kubectl`. GitLab answers a few of the reads only when `glab` is logged in to
gitlab.com. Without that they are listed as skipped. It never sends the writes, and doesn't compare
kubectl's answers, only its flags. CI doesn't run it, so run it when Dominus reads a new field, and
after you update one of the commands.

### Property-based tests

A property-based test states a rule and tries generated inputs to break it. Write one when a rule
must hold for every input and you can check it without repeating the code under test:

- what is saved reads back the same, or doing it twice changes nothing
- the result doesn't depend on something, such as where a stream was cut or the order of a list
- something must never happen, such as a secret in the output or two holders of one lock

For a rule with a few known cases, a normal test is shorter and easier to read. For broken input from
outside, where the question is whether anything crashes, hangs or leaks, add to a
[fuzzer](#fuzzing) instead:

| | Property-based test | Fuzzer |
|---|---|---|
| Asks | does this exact rule hold? | does anything break? |
| Input | small and mostly valid | large, broken and hostile |
| Runs | with every `unit` and `hub` run, on a fixed seed, in 1 to 2 s | every night and by hand, for minutes |
| Lives in | `*.property.test.ts`, beside the code | `tests/fuzz/targets` |

They sit beside the code as `*.property.test.ts` and use [fast-check](https://fast-check.dev)
through [`tests/property.ts`](tests/property.ts). This one is in
[`backend/core/state-file.property.test.ts`](backend/core/state-file.property.test.ts):

```ts
holds('any JSON value reads back as it was written, pretty or not', fc.property(fc.jsonValue({ stringUnit: 'binary' }), fc.boolean(), (value, pretty) => {
  writeStateFile(file, value, pretty)
  assert.deepEqual(readStateFile({ file, parse: asIs }), JSON.parse(JSON.stringify(value)))
  assert.deepEqual(readdirSync(dir), ['a.json'])
}))
```

`unit` and `hub` run them on a fixed seed, so each run tries the same inputs. A failure prints its
seed and the smallest input that still breaks the rule. To look further:

```bash
npm run property                            # a random seed and 50 times the inputs
npm run property -- --seed=123 --times=200  # a seed and a size of your own
```

It exits non-zero on a failure and prints the command that repeats it. When you fix what one found,
add that input as a normal test beside the others, because a later change to the generator can stop
reaching it. Break the rule on purpose once to see a new test fail.

### Chaos tests

A chaos test breaks something on purpose, in the fake world of `tests/e2e/world.mjs`, and checks that
Dominus recovers: it's killed in the middle of an approval, a write fails as on a full disk, `gh`,
`glab` or Jira hangs or answers rubbish, an agent or a watcher dies, or the computer sleeps. It also
checks a change that was sent and never answered (`unanswered.mjs`), a read that failed (`unread.mjs`)
and an answer that came late (`late.mjs`).

```bash
npm run chaos              # every case, in about 5 minutes
npm run chaos -- gh-hangs  # one case
```

It exits non-zero on a failure and names the case to run again. A name that isn't a case lists them
all.

The cases are in [`tests/chaos/cases.mjs`](tests/chaos/cases.mjs). Each one names the recovery code
it covers in `gaps`, and `npm run chaos` runs it again with that code taken out and expects it to
fail. Mark a case that waits for a real timeout `isSlow`, so `./test.sh api` leaves it out. dominusd
runs with [`fault.mjs`](tests/chaos/fault.mjs) loaded, which kills it at a named save or command, or
fails the writes under a folder. No real disk is filled. The fake `gh` and `glab` take a change and
then lose its answer when a `.lost` file is beside the answer, and hold a read while a `.hold` file is.
The fake Jira does both through `jiraSaid`. A restart of the computer is covered by
`tests/e2e/monitors-restart.test.mjs`.

### Approval model tests

`tests/model` runs random orders of events against the approval code and against a simple version of
it, and compares them after each step: propose, approve, reject, withdraw, a closed session, a crash,
a restart, a reboot and the PR watchers. Nothing may be sent twice, lost, or sent without a yes.
[`moves.mjs`](tests/model/moves.mjs) lists every move between states, and a move it doesn't list fails. One
half runs the engine in memory, the other a real dominusd in the fake world that it kills part way.

```bash
npm run model                    # a new seed, in about a minute
npm run model -- --seed=1234     # the same orders again
npm run model -- --times=5       # five times as many orders, as every night
```

A failure prints the shortest failing order and the command that repeats it. Fix the bug and add a
normal test that plays that exact order. These never run with the unit tests, on a commit or on a PR.

### Mutation tests

A mutation test breaks the code on purpose, such as `>=` to `>`, and runs the tests that reach it. If
they still pass, the break survived and the tests have a hole. Run it when an agent wrote both the
code and its tests, or before you trust a change in one of these areas:

| Area | Code | Time |
|---|---|---|
| `guard` | `plugins/dominus/lib/ts` | 5 min |
| `proposals` | `backend/services/approvals` | 20 min |
| `redaction` | `backend/core/redact.ts` | 10 s |

```bash
npm run mutation                            # all three areas
npm run mutation -- guard redaction         # the ones you name
npm run mutation -- --changed               # only the lines this branch changed since origin/main
npm run mutation -- guard --file <path>     # only one file of an area
npm run mutation -- guard --save            # keeps a higher score as the new baseline
```

The times are for 16 CPUs, where it uses 5. `--workers` sets another number. A break that makes a test
run out of time twice, the second time with three times as long, counts as caught, so don't fill the
machine. Nothing runs it on a commit or a PR. Each area runs [every night](#nightly-tests).

The score is the share of breaks that a test caught. Each area's lowest allowed score is in
[`baseline.json`](scripts/mutation/baseline.json), and the command exits with 1 when one scores
less. With `--changed` or `--file` the same number holds for the breaks in those lines. `--save`
never lowers it, so do that by hand and say why in the PR.

A survivor is listed with its file, line and kind, then the line as it was and as it was broken:

```
  backend/services/approvals/policy.ts:23 [true]
    - if (comment?.act === 'ignore') return { policy: Policy.Off, rules: [], isFixed: true, off: comment }
    + if (comment?.act === 'ignore') return { policy: Policy.Off, rules: [], isFixed: false, off: comment }
```

Read it as a question: what would go wrong for a user if this line were the broken one?

- **Something would:** add a test that fails on the broken line, and check that the survivor is gone.
- **Nothing could,** because both lines always give the same answer: add the break to
  [`harmless.json`](scripts/mutation/harmless.json) with the reason. It is then left out of the score.
  The command stops when an entry no longer fits the code.

It finds what to break with ast-grep and writes each break to a copy of the repo. StrykerJS was tried
and doesn't fit: it switches its breaks on with an environment variable, which the programs a test
starts with a clean environment never get, so it scored `protected.ts` 0 of 87. Texts, regular
expressions and the entries of a list are never broken, so a perfect score says nothing about those.

### Nightly tests

[`nightly.yml`](.github/workflows/nightly.yml) runs every slow test on the newest `main` each night,
each on a machine of its own: the property-based tests with 400 times the inputs, the approval model tests, the chaos tests,
the API tests ten times under load, every fuzzer, and mutation tests for each area.

```bash
gh workflow run nightly.yml                              # all of them now
gh workflow run nightly.yml -f tests="chaos fuzz-api"    # the ones you name
npm run nightly -- chaos                                 # one, on your machine, as the job runs it
npm run nightly -- --list                                # their names, and each job's limit: the test's own plus 20 minutes
```

The run's page on GitHub is the one place to look. It has a table with each test's result, time and
commit, and for each that didn't pass, the end of its output and the command that repeats it. The
newest nightly or hand-started run of `tests.yml` from the last 12 hours is a row too, so its schedule stays its own. Below
it are the last 14 nights, those that didn't run included. The same results are in the run's
`nightly` artifact, as `nightly.json`.

- A test that fails or runs out of time doesn't stop the others, and the run turns red.
- A test that left no result counts as `did not run`, never as passed.
- GitHub often starts scheduled runs hours late, and can skip one.
- A run of a few tests by hand that passes also clears the note that `main` is red, so check the last
  full night before you trust it.

To add a slow test, add one entry to [`tests/nightly/tests.mjs`](tests/nightly/tests.mjs): its name,
its command and its limit in minutes, at most 340. The command must exit with 0 only when it passed,
and should print `To see this again: <command>` for a failure. `{seed}` becomes a number that is new
each night.

### Seeing your change

`npm run look` boots the app on fake data, on a display of its own, and takes screenshots. Nothing of
yours is read or touched.

```bash
npm run look                        # the feature map: each screen, what it does, its code, routes and tests
npm run look -- approvals board     # each view as it is now
npm run look -- --compare approvals # before, at the branch's base, and after
```

The pictures, the API calls each view made and the logs go to
`~/.local/state/agent-hub/runs/look-<branch>/`. The map is
[`desktop/tests/features.mjs`](desktop/tests/features.mjs), and a contract test fails when a screen
isn't in it.

An agent whose diff touches a file listed under `dominus.shots` in `package.json` has to pass
screenshots or videos to `propose_open` or `propose_push`, or say why nothing looks different. Approvals shows
them beside the diff, and approving posts them on the PR unless you untick that. Any repo can ask for the same with that field in its own root `package.json`.

### Pre-commit

[pre-commit](https://pre-commit.com) lints the staged files, runs `npm run check`, then every unit
and hub test. Set it up once per clone, after `npm run setup`:

```bash
uv tool install pre-commit
pre-commit install
pre-commit run --all-files   # every hook on every file, by hand
```

| Hook | Checks | Config |
|---|---|---|
| `pre-commit-hooks` | JSON, YAML and TOML parse; no merge markers, private keys or large files; trailing whitespace and final newlines (fixed in place) | |
| `ruff check` | Python: the desktop app's `desktop/src/main/ptybridge.py` and the test helpers | [`ruff.toml`](ruff.toml) |
| `shellcheck` | shell scripts, warnings and errors only | [`.shellcheckrc`](.shellcheckrc) |
| `biome lint` | JS and TS | [`biome.json`](biome.json) |
| `check` | `npm run check`: the types of `backend/`, `install/`, `desktop/` and the tests, and every check in [CI checks](#ci-checks) but the audit, side by side | [`scripts/check.sh`](scripts/check.sh) |
| `test-unit` | `./test.sh unit hub`: every unit and hub test, about a minute. `contract`, `api`, `mods` and `desktop` start tmux, dominusd or the `claude` CLI, or take minutes, so only CI runs them. Run the one that covers your change by hand before a PR | |
| `plugin-version` | a change in `plugins/` comes with a new plugin version | |

The linter configs leave out rules the existing code breaks on purpose; each config says why. CI
runs the lint hooks in its `lint` job, and the type check and the `unit`, `contract`, `api`,
`desktop`, `hub` and `mods` suites in their own jobs. On CI a contract test that needs jq or tmux fails rather
than skip when one is missing. The diagram-pane mod's types come from Claude Code when a session
loads it (`claude --plugin-dir plugins/diagram-pane`), so `npm run typecheck:diagrams` runs only
locally, after that.

### CI checks

CI runs more than pre-commit does. Every job has a time limit, a new push to a PR cancels the run
before it, and actions are pinned by commit.

- **`ci-ok`** runs last and passes when every other job passed or was skipped. It is the one check
  `main` should require, so adding or splitting a job never changes the branch rule. Require branches
  to be up to date too, or two PRs that pass apart can break `main` together.
- **`desktop`** runs when a PR touches `desktop/`, the files its tests run on, or a backend file the
  app is built from ([`scripts/ci-app-files.mjs`](scripts/ci-app-files.mjs) lists them). It is split
  into the jobs named in [`desktop/tests/run.mjs`](desktop/tests/run.mjs). A new test file lands in
  `rest`.
- **PRs run on Node 26.** Every night, and when you start it with `gh workflow run tests.yml`, the
  same workflow also runs on the oldest Node Dominus supports and runs every window test. A PR runs
  the window tests only when it touches the windows' own code.
- **Ubuntu packages** install through [`scripts/ci-apt.sh`](scripts/ci-apt.sh), never `apt-get` in the
  workflow. It gives a slow mirror two minutes, then uses the next one. The window tests also keep
  their packages in the Actions cache, and the nightly run on `main` fills it for every PR.
- **Flaky tests** get fixed at the cause. Don't add a retry: the last ones were real bugs. When a job
  passes on a rerun, [`flakes.yml`](.github/workflows/flakes.yml) names the tests that failed in the
  open issue labeled `flaky-test`, and opens one if there is none.
- **Every commit on `main` gets its own run**, even when several PRs merge within a minute.
- **A red `main`** shows in Dominus as a note with the failed jobs, from Automations › GitHub › Tell
  me when main fails.

`npm run check` runs all of these but the audit:

| Check | Fails when | Fix |
|---|---|---|
| `npm run ratchets` | a file passes 500 non-blank lines (1,500 for tests), or a file gains a lint suppression, a code comment, an export nothing imports or only tests do, a `catch` that throws its error away or returns an empty value, code that waits a fixed time, a type with the same three or more fields as another, whatever its name, an `as unknown as`, an `x!` outside tests, a copy of code from another place, at least 5 lines and 50 tokens long, or 100 tokens between two tests (found by [jscpd](https://jscpd.dev), which names both places), or, in the desktop app, an inline style, a hand-typed color, text size or corner, a button or badge built by hand, a style no component uses, or a direct `useEffect` or `useLayoutEffect` | split the file, keep one copy and import it (or, when the two should change separately, mark one with `// jscpd:ignore-start: why` and `// jscpd:ignore-end`), fix what the rule flags, drop the comment or the `export`, import the type that is there, use a shared class or a theme variable, or a hook from [`effects.ts`](desktop/src/renderer/effects.ts). A fixed wait that is meant to be there gets `// ast-grep-ignore: fixed-wait` on the line right above. Files over the line today are listed in [`scripts/ratchets/`](scripts/ratchets) and may only shrink. When a count drops, the pre-commit hook lowers the saved number and adds it to the commit. `git commit <path>`, or a list with unstaged edits, leaves that to the next commit |
| `npm run knip` | a file nothing imports, or a dependency nothing uses or that isn't listed | delete it, or add the entry point to [`knip.json`](knip.json) |
| `npm run lint:oxlint` | a promise is neither awaited nor marked with `void`, or a `switch` misses a case of its type, even with a `default`, anywhere in the TypeScript and JavaScript. [oxlint](https://oxc.rs) finds them from the types, with [`.oxlintrc.json`](.oxlintrc.json) | `await` it, or put `void` in front when nothing should wait for it and its errors are handled. Name every case of the type in the `switch` |
| `npm run lint:ast-grep` | a rule in [`scripts/ast-grep/rules`](scripts/ast-grep/rules) matches: an `any`, a `@ts-ignore`, a `@ts-expect-error` with no reason, a `<Type>value` cast, `console` in backend code, a token-bearing `fetch` that follows redirects, a program run through a shell, a native dialog in the app, a focus moved after the screen is drawn, text put in the page as markup, a `git` run without its safe options, a default export, an `export *`, an index file that re-exports its folder, a repo trusted by anything but a click, a `catch` in the app's windows that only logs, a `fetch` read without a look at `ok` or `status`, a made-up default for a missing token, key, secret or password, a test that limits its own time by the clock, mocks a module, clicks something with `?.`, is skipped without a condition or a ticket and a date, or an `async` callback in `forEach`, or in a `map` nothing awaits | what the rule's message says. Each rule has tests in `scripts/ast-grep/tests` (`npm run test:ast-grep`) |
| `npm run check:links` | a relative link in a Markdown file points at nothing | fix the path |
| `npm run constraints -- --check` | a rule in [`docs/constraints.md`](docs/constraints.md) names a file or code that is gone, or the page holds more than 15 rules | fix or delete the rule, or turn one into a test |
| `npm audit --audit-level=high` | a high or critical advisory, in the root, `desktop/` or `plugins/diagram-pane/` | update the package; Dependabot opens grouped update PRs every Monday |

### Fuzzing

`npm run fuzz -- <fuzzer>` throws generated and broken input at one part of Dominus for a minute, in a
throwaway folder, with no network and with stand-ins for every program it could start. A failure
prints the command that repeats it. [docs/fuzzing.md](docs/fuzzing.md) lists every place that takes
outside input, with its fuzzer or the reason it has none.

Nothing is fuzzed on a commit, a PR, a merge or a release.
Every fuzzer runs for ten minutes [each night](#nightly-tests), and for as many cases as you ask for
with `gh workflow run nightly.yml -f tests=fuzz-forge -f cases=100000`.

The `api` fuzzer runs [Schemathesis](https://schemathesis.readthedocs.io) against dominusd in the
API tests' fake world, over its Unix socket. It needs [uv](https://docs.astral.sh/uv) and, once per
checkout, `npm run setup:fuzz`, which installs the version pinned in `tests/fuzz/uv.lock` to
`tests/fuzz/.venv`. A round sends every operation in `docs/api/openapi.yaml` good and bad requests in
four states, each in a world of its own: no token, the MCP server's token, that token from a caller
that is no agent (only the routes it may call), and yours. A new route needs no change here, only its
spec. The round fails on:

- a `5xx`, a crash, no answer in 20 seconds, or an error dominusd only logged
- a token in an answer, a token let through without its scope or route, or a good token or caller
  turned away
- an answer the spec doesn't have, or a `2xx` for a request the spec makes invalid

The ids it sends come from dominusd's own lists: for `/v1/pipelines/{pipelineKey}/jobs/{jobId}/log` it
reads the pipelines, then the jobs of one that has some. A new route gets real ids the same way when a
`GET` lists them. When the fake world has nothing for a route to act on, add it to `addData` in
`tests/fuzz/api.mjs`, never to `tests/e2e/world.mjs`, which the API tests share.

Ids and times that dominusd makes up differ each time, so a failure that hangs on one may need a few
tries. The checks are in `tests/fuzz/hooks.py`. Odd path spellings are a test of their own,
`tests/e2e/api-spellings.test.mjs`. Pin what the API fuzzer finds in `tests/e2e/api-refusals.test.mjs`.

### Changelog

Every change adds its own file to `changelog.d/`, named for the change, such as
`changelog.d/close-ticket-writers.md`. Don't edit `CHANGELOG.md`: when every PR added a line there,
each merge put the other open PRs in conflict. The app shows these words to users before they
update, so write what changes for them, not how it was built:

```md
### New
- **Approvals history.** Pick a PR, ticket or branch and read everything sent for it.

### Fixed
- **Closed groups stay closed.** The sidebar keeps the ones you closed after a restart.
```

Pick the group with the first question that gets a yes:

| Question | Group |
|---|---|
| Would a user never notice it? Tests, scripts and refactors, say | `### Internal`, which the app hides |
| Was something broken or wrong before? | `### Fixed` |
| Can you now do something you couldn't before? | `### New` |
| Anything else: something that was there is faster, clearer or easier | `### Improved` |

- Each bullet is a bold lead that names the change and ends in a period, then a short sentence. The
  whole bullet is 240 characters at most.
- Two changes are two bullets, each under its own group. One change that fits two groups is one
  bullet, in the first group that matches.

The `unit` suite fails on a file that breaks this format, and on an `## [Unreleased]` section.

### Releasing

A release is a tag on one commit plus a tarball on GitHub Releases. Commits on main reach no
user until a release is made. Go through the steps that need a desktop or a login first, as
[docs/release-testing.md](docs/release-testing.md) says. Then one command makes it, on main and up
to date:

```bash
scripts/release.sh minor      # or patch, major, 0.3.0
```

It starts only when the newest commit has a full run of `tests.yml` that passed, a nightly or a
hand-started one, and no failed run. Start one with `gh workflow run tests.yml --ref main`. A push
run isn't enough, because it skips the suites its commit doesn't reach. `patch`, `minor` and `major`
count from the highest of `VERSION` and the plugins' versions.

What it does, in order:

1. Merges the files in `changelog.d/` into the new version's section of `CHANGELOG.md`, group by
   group.
2. Bumps `VERSION`, the desktop app's and both plugins' versions.
3. Runs `./test.sh`, deletes those files, and commits. On `main`, it opens a `release-vX.Y.Z` PR,
   brings it up to date if `main` moved, waits for its `tests` run to pass, and squash-merges it.
4. Pushes the tag `vX.Y.Z` on the merged commit (and the branch on `release-*` hotfixes), then waits
   for the workflow the tag starts and says how it went, with a link to the run.

The workflow, `.github/workflows/release.yml`, does the rest on GitHub:

1. Builds the release from the tag, Node 24.24 and Electron included.
2. Runs `scripts/release-test.sh` on that build. In new Ubuntu containers it installs the build,
   upgrades to it from the previous release and rolls back, and checks that settings, todos and
   `.env` stay the same.
3. Checks that the files are the ones it tested, uploads them to a draft GitHub Release, and
   publishes it last, so nobody sees a half-uploaded one. Only this job can write to releases.

When the workflow fails, the tag stays on GitHub with nothing published:

- **The network, Docker or GitHub was at fault:** run `scripts/release.sh --publish-only vX.Y.Z`.
- **The build is at fault:** leave the tag, fix the build and release the next version.

Only the workflow can publish: the upload is refused on a PC. To test a build before a release, see
[docs/release-testing.md](docs/release-testing.md).

Other modes:

- `scripts/release.sh --resume vX.Y.Z` picks up a release from main that stopped after its commit,
  such as when a test failed on the PR. It skips what is already done.
- `scripts/release.sh --publish-only vX.Y.Z` follows the workflow of a pushed tag, and starts its
  failed jobs again. A build that was already made is kept. A published release is refused.
- **A hotfix while main has unreleased work:**
  1. Fix it on main first.
  2. `git switch -c release-0.4 v0.4.0`, then `git cherry-pick -x <fix>`. For a tag
     without `.github/workflows/release.yml`, cherry-pick the commit that added it first.
  3. Push it, start `gh workflow run tests.yml --ref release-0.4` and wait for it to pass.
  4. Run `scripts/release.sh patch` on that branch.
  5. Don't merge the branch back. Delete it once the next release from main ships.

## History

This repo was split out of the dotfiles repo and published with a fresh history: it starts at one
"Initial commit" on 2026-11-21, and the work from before that isn't in it.
