# Dominus

A home for your Claude Code agents. A desktop app shows every running
session (what each one is doing, what needs you, the monitors they armed),
your PRs and pipelines, the approvals agents propose, your Jira board and a
todo list, all from one backend, `dominusd`. A Plasma panel widget raises what
needs you. A Ghostty workspace (btop above tmux tabs) is where Claude's tabs
run, and the desktop app shows and attaches to them. It also carries what
Dominus needs from Claude Code, as one plugin: its skills, hooks and MCP
server.

## Layout

| Folder | What's in it | Installed to |
|---|---|---|
| [`backend/`](backend) | `dominusd` and its API, the MCP server agents reach it through, the watchers the skills run, the todo CLI, and the code they share (Node.js) | run from the checkout, through `~/.local/share/dominus`, a link to it |
| [`desktop/`](desktop) | the Dominus desktop app (Electron), a client of `dominusd` | built here and installed as a versioned copy in `~/.local/share/dominus-desktop` by `./install.sh` when picked; `./install.sh --desktop` updates it |
| [`ghostty/`](ghostty) | the Ghostty workspace: its config, btop above the tmux tabs Claude runs in; it needs nothing else here | not by `./install.sh`: [link it yourself](#ghostty-workspace) |
| [`plasmoid/`](plasmoid) | the KDE Agents panel widget (QML) and its bridge to `dominusd` (`plasmoid/tray/`); KDE only, installed only when picked | `~/.local/share/plasma/plasmoids/`, as one folder |
| [`plugins/dominus/`](plugins/dominus) | the `dominus` Claude Code plugin: its skills (pr-babysit, pipeline-watch, log-watcher, todo, ticket-work, review, test), hooks, and the entry for the `dominus` MCP server | copied by `claude plugin install`; `./install.sh` again updates the copy after an edit |
| [`plugins/diagram-pane/`](plugins/diagram-pane) | the `diagram-pane` Claude Code plugin: the mod that draws diagrams, which the desktop app's Diagrams screen shows, and the make-diagram skill | copied by `claude plugin install`; `./install.sh` again updates it |
| [`theme/`](theme) | the Verdigris palette (`verdigris.json`) every part draws with, and the Dominus gear | |
| [`install/`](install) | the install walkthrough (`install/walkthrough`, Node) and the links it makes (`install/links.sh`) | |
| [`tests/`](tests) | contract tests, end-to-end API tests, and the fixtures they share | |
| [`docs/`](docs) | `dominusd`'s API ([`docs/api/openapi.yaml`](docs/api/openapi.yaml)), which the API tests check every response against | |

## Install

Ubuntu or Kubuntu, with Node.js 24.15 or later built with TypeScript support (`dominusd` and the tray run on it; fnm works, Ubuntu's own `nodejs` package doesn't).

```bash
./install.sh                  # asks what to set up (first time), shows what it'll install, installs on yes
./install.sh --reconfigure    # asks every page again
./install.sh --yes            # approves the review for you (no terminal)
./install.sh --links          # only the links, no questions or sudo: after a pull that adds or moves files
./install.sh --desktop        # only the desktop app, and how to update it: a build, installed as a new version
```

- **Asks first, installs after.** A short walkthrough (Inquirer, in the Verdigris colours) first asks
  what to install: the desktop app, and the KDE tray widget under Plasma 6. Then the editor the
  desktop app opens folders in (VS Code; only with the desktop app), whether to restart stopped
  agents after a reboot, the default folder, and whether the agents Dominus starts run in Claude
  Code's sandbox. `dominusd` and its plugin are always installed. Then a review lists, like apt,
  what's missing: packages with versions and sizes, Claude Code, the plugins, the desktop app.
  Nothing is installed until you say yes, and sudo asks once (on Ubuntu, once more for the
  desktop app's AppArmor profile).
- **The sandbox on Ubuntu.** Ubuntu's AppArmor stops Claude Code's sandbox from running any
  command, so with the sandbox on the installer copies bwrap to `/usr/local/libexec/dominus/bwrap`,
  gives the copy its own AppArmor profile, and points every Claude Code sandbox at it with the
  managed setting `sandbox.bwrapPath` (`/etc/claude-code/managed-settings.d/dominus.json`). Turn
  the sandbox on later in Settings and run `./install.sh` once: until then a sandboxed agent
  won't start, and says so.
- **Answers are kept.** Dominus's own settings go to its Settings (change them in the desktop app
  later), and the rest to `~/.config/dominus/install.json`. A later run asks nothing (unless a
  question was added since), only installs what's missing, and builds and installs the desktop
  app again. Unticking the desktop app takes it out of the app menu and removes the installed copy.
- **Your Claude setup stays yours.** The only Claude Code changes are the `dominus` plugin and the two official plugins its reviewer and tester call (pr-review-toolkit, playwright); your
  settings, skills and other plugins aren't touched.
- **Live.** `~/.local/share/dominus` is a link to this checkout, so edits to the backend apply at
  once. The desktop app is a copy, not the checkout (below). The plugin
  is a copy Claude Code makes when it installs it: after a pull that changes `plugins/dominus/` (a new
  skill or hook), run `./install.sh` again, which updates it, then restart Claude Code or run
  `/reload-plugins`. Install from the main checkout, not a worktree.
- **The desktop app is a versioned copy.** It's built here and installed in
  `~/.local/share/dominus-desktop` (one folder per `version` in `desktop/package.json`), and the
  app menu starts that copy, so editing `desktop/` or switching branch doesn't change it. To
  update it after a pull, run `./install.sh --desktop`: it builds this checkout, installs the
  build, and prints the old and new version. A failed build leaves the installed version as it
  was. An open window keeps running; the new version starts the next time you open Dominus. It
  runs on Electron's own Node, so switching Node with fnm doesn't affect it.
- **Safe.** A folder of yours in the way (at `~/.local/share/dominus` or the widget's) is moved to
  `~/.local/state/dominus/backups/<timestamp>/`, outside the checkout so `git clean` can't take
  it. `~/.config/ghostty` isn't touched: the Ghostty workspace installs on its own.
- **Idempotent.** Re-running reports `ok` for links already in place.
- Overrides: `DOMINUS_TARGET=/path` with `--links` (a dry run that writes only under this, in place of `$HOME`) ·
  `DOMINUS_BACKUP=/path` (backup root).

The plugin's skills need one MCP connector, and only for log-watcher's Kibana links and deep dives:
Elastic, added by hand once per machine ([elastic.md](plugins/dominus/skills/log-watcher/references/elastic.md)).
Claude Code sends no desktop notifications: what needs you
shows in the desktop app and the Agents widget (below).

### Agents widget

With the KDE tray widget ticked, `./install.sh --links` links
`plasmoid/dev.dotfiles.agents/` to `~/.local/share/plasma/plasmoids/dev.dotfiles.agents`
as one link (Plasma refuses a widget whose files lead outside its folder). Check that Plasma
sees it with `kpackagetool6 --type Plasma/Applet --show dev.dotfiles.agents`, then put it in
the panel once:

1. Right-click an empty part of the panel and choose **Add Widgets…**, then search for **Agents**.
2. Drag the **Agents** card onto the panel, left of the system tray. It shows as a small chip:
   `✻2` with two agents working, `○` with none.
3. Right-click the chip, **Configure Agents…**, **Keyboard Shortcuts**, and set **Meta+A**. Set it
   there rather than over D-Bus, which can crash KWin.

Plasma loads the widget's files when its panel starts, so after a change restart the panel with
`systemctl --user restart plasma-plasmashell`. If the chip says the package doesn't exist, the
folder isn't one link: run `./install.sh --links`, then restart the panel.

### Ghostty workspace

`./install.sh` doesn't install it. Link each file in `ghostty/` into `~/.config/ghostty/`
yourself, so edits apply live. From the repo's root:

```bash
mkdir -p ~/.config/ghostty
cp -rs "$PWD"/ghostty/* ~/.config/ghostty/
```

A file already in the way is left as it is and `cp` says so: move it aside and run it again. It
needs `ghostty`, `tmux` and, for the header, `btop`. `~/.config/ghostty/layout.env` holds its
settings, one `NAME=value` a line: `GHOSTTY_HEADER=0` leaves btop out, and `GHOSTTY_TOP_ROWS`
(4 to 30, default 10) sets btop's height. A change to `config.ghostty` needs Ghostty to reload
its config (Ctrl+Shift+,). Dominus finds Claude's tabs on the tmux server `-L ghostty`
(`GHOSTTY_TABS_SOCKET` moves it, `AGENT_HUB_TABS_SOCKET` on Dominus's side).

### Trying a worktree's changes

`~/.local/share/dominus` points at the main checkout, so the plugin and the widget run its
backend. To try a worktree's:

- **dominusd:** stop it (`kill "$(cat "$XDG_RUNTIME_DIR/agent-hub/dominusd.pid")"`) and start
  `<worktree>/backend/bin/dominusd`. Clients use whichever answers on the socket. Stop it when
  you're done, and the next client starts the main checkout's again.
- **The desktop app:** `npm start` in the worktree's `desktop/`, with `DOMINUS_REPO=<worktree>`.
- **The Ghostty workspace:** point the layout's tmux at it with
  `tmux -L ghostty-layout set -g @conf <worktree>/ghostty`, and back at the main checkout's
  `ghostty/` when you're done.

### Logs

Every part writes one line per event to `$XDG_STATE_HOME/agent-hub/logs/<component>.log`
(`~/.local/state/…`, or `$AGENT_HUB_LOG_DIR`): the time, the level, the component, a fixed
message, then one JSON object. A file past 1 MB is rolled to `<component>.log.1`. The Ghostty
workspace logs to `~/.local/state/ghostty-layout/logs/`.

```bash
tail -f ~/.local/state/agent-hub/logs/*.log                  # everything, live
grep -h ' ERROR ' ~/.local/state/agent-hub/logs/*.log         # every error
```

## Tokens

Everything that talks to GitHub or GitLab runs the `gh` or `glab` CLI (`gh api …`,
`glab api …`), so it uses the CLI's own login. Dominus keeps no tokens, and reads one only
for Jira, from `.env`, to fetch your board (below). Log each CLI in to every host you list in
Settings › Monitors:

```bash
gh auth login                                   # github.com; add --hostname for GitHub Enterprise
glab auth login --use-keyring                   # gitlab.com; add --hostname for a self-managed GitLab
```

`gh` keeps its token in the system keyring, and `glab` does too with `--use-keyring`. Settings ›
Monitors shows ✓ by each host the CLI can reach. Don't also export `GH_TOKEN`, `GITHUB_TOKEN`
or `GITLAB_TOKEN` from your shell profile. Both CLIs prefer them over the login, and every agent's
shell would then hold the token, where one `env` puts it in a transcript.

**GitHub.** `gh auth login` in the browser gives `repo`, `read:org` and `gist`, which covers
everything. For a narrower token, make one and pass it with `gh auth login --with-token`:

| Feature | Fine-grained token | Classic token |
|---|---|---|
| Monitors: your PRs, reviews and pipelines | Metadata, Contents, Pull requests, Checks, Commit statuses, Actions: Read | `repo`, `read:org` |
| pipeline-watch, and pr-babysit's watching | the same, Read | `repo` |
| pr-babysit approvals: replies to review comments | Pull requests: Read and write | `repo` |
| Retrying a job, approving a workflow run, cancelling a stuck run | Actions: Read and write | `repo` |
| Approving a deployment (pr-babysit, Monitors) | Deployments: Read and write, and you must be one of the environment's reviewers | `repo` |

A fine-grained token covers one owner (you or one organisation), so PRs in other owners'
repos won't show. Use a classic token or the browser login when you work across several.

**GitLab.** A personal access token with `api` covers everything: replies, retrying and playing
jobs, and approving from Monitors. `read_api` is enough if you only watch (Monitors, pipeline-watch without its retries,
pr-babysit without approvals). `glab auth login` asks for `api` and `write_repository`. Dominus
doesn't need `write_repository`: pushes run plain `git push` with your git credentials (an SSH
key or a credential helper), for GitHub too.

**Jira (optional, for Tickets).** Tickets shows your team's sprint board and reads it itself, with an
API token. Drag a card to another column of its lane and the same token moves the ticket in Jira, through
the workflow transition that reaches that column; if Jira refuses, the card goes back and Tickets says why.
The same token posts the comments you approve (a tester's evidence, a comment you asked
a ticket agent for): agents only propose them, and Dominus posts exactly the approved text. Install copies `.env.example` to `.env` at the repo root (git ignores it,
and it's kept at 0600); open it and fill in `JIRA_SITE`, `JIRA_EMAIL` and `JIRA_API_TOKEN`. Make
the token at [Atlassian's API token page](https://id.atlassian.com/manage-profile/security/api-tokens)
as a token with scopes, and tick these:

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
write:attachment:jira                  # their screenshots
write:jira-work                        # moving a ticket you drag to another column
```

A token made without scopes works too: set `JIRA_TOKEN_KIND=classic`. Only the board fetch, a
drag's move and posting an approved comment read `.env`; Settings › Tickets and Tickets' setup screen show whether each value is set, never the
value, and nothing logs it. Tokens expire within a year, and Tickets says when Jira refuses one.
Agents never use this token: their two writes to a ticket (assigning it to you, one move to the
started column) go through the Atlassian MCP server, which holds its own login, and Dominus denies
them its comment tools. Add it at user
scope: ticket agents start in the ticket's repo, and a server added for one folder only loads there.

```bash
claude mcp add --scope user --transport http atlassian https://mcp.atlassian.com/v2/mcp   # then /mcp to sign in
```

Or install Atlassian's plugin with `/plugin install atlassian-mcp@anthropic-plugin-directory`, then `/mcp` to sign in. It's the
same server at user scope, and Dominus and its skills accept either one.

**Kibana (optional).** log-watcher's Discover links need no token. For short `/r/s/…` links,
export `KIBANA_API_KEY`, an API key allowed to create short URLs. Every agent's shell then sees
it, so leave it unset unless you want short links. The Elastic MCP connector holds its own key,
with `feature_agentBuilder.read` and read access to the log indices
([elastic.md](plugins/dominus/skills/log-watcher/references/elastic.md)).

## Tests

Run every suite before committing a change, agents included:

```bash
./test.sh                # every suite
./test.sh unit contract       # one or more of: unit, contract, api, desktop, hub, mods
```

| Suite | Covers | Runner |
|---|---|---|
| `unit` | unit tests beside each `backend/**/*.ts`, the tray's, the install walkthrough's and the desktop app's own | `node --test`, nothing to install |
| `contract` | `tests/contract`: what the Node, shell, tmux and QML sides must agree on, and that `ghostty/` needs nothing of the rest | `node --test` |
| `api` | `tests/e2e`: dominusd end to end in a fake world, every response checked against `docs/api/openapi.yaml` | `node --test` |
| `desktop` | the desktop app driven by Playwright (`desktop/tests`), on a private X display or headless | `npm test` in `desktop/`, skipped without `npm ci` there, except on CI |
| `hub` | the plugin's TypeScript hooks and the code they share, `plugins/dominus/**/*.test.ts` | `node --test`, nothing to install |
| `mods` | the diagram-pane mod's `plugins/diagram-pane/hooks/*.test.tsx` | `claude plugin test` (no login needed), skipped when `claude` isn't installed, except on CI |

A new test file in one of those places is picked up without changing `test.sh`. When you change a
behaviour, add or update the test that pins it in the same commit.

## Pre-commit

[pre-commit](https://pre-commit.com) lints the staged files, then runs the test suite for each part
they touch. Set it up once per clone:

```bash
uv tool install pre-commit
pre-commit install
pre-commit run --all-files   # every hook on every file, by hand
```

| Hook | Checks | Config |
|---|---|---|
| `pre-commit-hooks` | JSON, YAML and TOML parse; no merge markers, private keys or large files; trailing whitespace and final newlines (fixed in place) | |
| `ruff check` | Python: the desktop app's `desktop/src/main/ptybridge.py`, the one Python file | [`ruff.toml`](ruff.toml) |
| `shellcheck` | shell scripts, warnings and errors only | [`.shellcheckrc`](.shellcheckrc) |
| `biome lint` | JS and TS | [`biome.json`](biome.json) |
| `typecheck (tsc)` | the types in `backend/`, `plasmoid/tray/` and `install/`, and the tests' `.mjs` through their JSDoc, the whole program whenever one is staged; needs `npm install` once | [`tsconfig.json`](tsconfig.json), [`tests/tsconfig.json`](tests/tsconfig.json) |
| `tests (unit / contract / api / hub / mods)` | `./test.sh <suite>`, only when a file that suite covers is staged; `desktop` takes minutes, so only CI runs it | |

The linter configs leave out rules the existing code breaks on purpose; each config says why. CI
runs the lint hooks in its `lint` job, and the type check and the `unit`, `contract`, `api`,
`desktop`, `hub` and `mods` suites in their own jobs. On CI a contract test that needs jq or tmux fails rather
than skip when one is missing. The diagram-pane mod's types come from Claude Code when a session
loads it (`claude --plugin-dir plugins/diagram-pane`), so `npm run typecheck:diagrams` runs only
locally, after that.

## History

This repo was split out of the dotfiles repo and published with a fresh history: it starts at one
"Initial commit" on 2026-11-21, and the work from before that isn't in it.
