# Opening the MR or PR

You never push or open it yourself. You propose it with the dominus MCP
tool `propose_open`, and the hub pushes the branch and opens it once the
user approves the proposal in the desktop app's Approvals or the Agents
tray. Approving it is the user's permission: don't also ask for it with
AskUserQuestion.

## The branch

The branch name holds the ticket key as the tracker writes it
(`ENG-412-retry-failed-payouts`), so Jira's development panel links the
branch, its commits and the MR or PR to the ticket, when the site has the
GitHub or GitLab app for Jira. Put the key in the MR or PR title too.

## Propose it

1. Check whether the branch already has an open MR or PR (`list_prs`, or
   `gh pr list --head <branch>` / `glab mr list --source-branch <branch>`).
   If it has one, propose a push to it with `propose_push` and its link
   instead, and skip the rest.
2. Write the title and the body:
   - The title is exactly `<KEY>: <summary>`, the tracker's summary word for
     word, for example `ENG-412: Add retry to payment webhook`.
   - The body says what changed, how it was tested, and links the ticket.
     Follow the repo's MR or PR template when it has one
     (`.github/pull_request_template.md`, `.gitlab/merge_request_templates/`).
3. Call `propose_open` with:
   - `worktree`: the worktree's absolute path.
   - `title` and `body`, as above.
   - `checks`: the tests and lint you ran, each `{name, isOk}`.
   - `remote` only when it isn't `origin`, and `forge` (`github` or
     `gitlab`) only when the remote's host name doesn't say which it is.

   The hub reads the branch, its commits and the repo's default branch
   itself, and refuses the proposal when something is off: uncommitted
   changes, no commits past the default branch, a remote branch with
   commits the worktree lacks, or an MR or PR already open. Fix what it
   says and propose again; a newer proposal replaces the older one.
4. Tell the user it's waiting in the desktop app's Approvals and the Agents
   tray. When the answer's `policy` is `agent`, the user has let you approve
   it yourself with `approve_my_proposal`, after reading it once more.
5. Wait for it with `wait_for_proposal`, given the answer's `id`:
   - **done**: its message names the MR or PR's link. Give it to the user.
     If they want it watched, they can start `/dominus:pr-babysit <link>`;
     don't start it yourself.
   - **rejected** or gone: nothing was pushed or opened, and the commits
     stay local. Say so and stop.
   - **failed**: its message says why (a push the remote rejected, a login).
     Tell the user; don't push or open it some other way.

Don't move the ticket after opening it. If the site's automation moves it
when the MR opens, that's fine; leave it.

## Logins

The hub pushes and opens it with the user's own `gh` and `glab` logins, one
per host. When it fails on auth, follow the shared rules in
`${CLAUDE_PLUGIN_ROOT}/references/watching.md`: the user logs in, in a
terminal, and then approves it again.
