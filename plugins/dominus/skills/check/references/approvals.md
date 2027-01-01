# Proposing comments for approval

Every comment on someone else's PR goes through the user. You propose it,
and they approve it in the desktop app's Approvals, edited or as it is.
Approving posts that one comment, on its line or on the PR as a whole, as
the user. Never post a comment any other way.

The tools are Dominus's MCP tools, named
`mcp__plugin_dominus_dominus__<tool>`: `propose_comment`,
`propose_general_comment`, `list_posted_comments`, `propose_delete_comment`,
`propose_resolve_comment`, `list_my_proposals`, `get_proposal`,
`withdraw_proposal` and `approve_my_proposal`.

## Read what's already there

Before drafting, read the PR's existing comments and review threads:

- GitHub: `gh api repos/<owner>/<repo>/pulls/<n>/comments`, then `.../pulls/<n>/reviews` and `.../issues/<n>/comments`
- GitLab: `glab api projects/<id>/merge_requests/<iid>/discussions`

Then call `list_my_proposals` and look for comments this session already
proposed on this PR (`"kind": "comment"` or `"kind": "general"` on this PR).

Leave out any finding that someone already raised, whether another reviewer,
the author, or an earlier review of yours. Never propose again a comment the
user rejected. If a thread is still open and the code didn't address it,
that's the author's to answer, not a new comment.

## Take back what no longer holds

Call `list_posted_comments` with the PR link. It lists the line comments
Dominus posted there, from this session or an earlier review, with their
replies. Check each open one against the PR's newest head, as you would a new
finding:

| The comment | Do |
| --- | --- |
| Still holds | Leave it, and don't propose it again |
| Was completely wrong, and `canDelete` is true | `propose_delete_comment` |
| Was wrong but `canDelete` is false, or was right and the code has since changed, and `canResolve` is true | `propose_resolve_comment`, with a `body` of one or two sentences saying why it no longer applies |
| Someone else replied | Answer them with `propose_reply` if they need one, with the comment's `id` as `threadId`. Never delete or resolve it |

Give each a `context` with the proof, as `path:line` or a command and its
output. Without proof, leave the comment. When you find one of your comments
is wrong later in the run, take it back the same way, or with
`withdraw_proposal` while it still waits in Approvals.

## Propose the comments

Call `propose_comment` once for the whole review, with every comment in its
`comments` list. Each comment is its own proposal, which the user approves,
edits or rejects on its own. Each comment takes:

- `prUrl` is the PR link.
- `path` is the file's path in the repo, as the diff names it.
- `line` is a line inside the PR's diff. `side: "new"`, the default, counts
  lines in the new file (added or kept lines). `side: "old"` counts lines in
  the old file (removed lines). On GitLab, Dominus finds a kept line's place
  in the old file itself, which GitLab needs too. A line outside the diff
  can't take a comment, so put it on the nearest changed line.
- `body` is the comment exactly as `peer-comments.md` writes it.
- `context` is for the user only and is never posted. Give it on every
  comment. It shows under the comment in Approvals, so the user can judge it
  before approving.
- `images` are screenshots, or a short video (`video.md`), that show the problem, when a picture says it
  faster than words: absolute paths under `~/.local/state/agent-hub/runs/`.
  Approving posts them in the comment. Place one in `body` as
  `![caption](<its file name>)`.
- `files` are other files that prove it, such as a log. GitLab only. Blank
  secrets in them first.

For a [blocking] finding, end `context` with the command that proves it and the
line of output that shows it, or with "Not proven:" and why. `review.md` says
how to prove one. Blank secrets in it.

Apart from that proof, write `context` in two to four short lines. Say why the comment matters and
what you checked to be sure of it: the caller that breaks, the pattern the
code skips, the test that's missing. Point at the code as `path:line` or
`path:start-end`, with paths from the repo's root at the PR's head, and at
sources (docs, issues, an earlier thread) as URLs. Each becomes a link the
user can click. For example:

```text
save() resolves after the toast at src/upload/Toast.tsx:31, so a failed save
still says "Saved". The error branch at src/upload/save.ts:58-64 never clears it.
Other screens await first, as src/profile/Form.tsx:40 does.
```

Propose every finding, with no limit on how many, and duplicates merged.
The user rejects the ones they don't want.

### A finding no one line holds

Some findings aren't about a line: a missing test for the whole change, a
file the PR should have touched and didn't, a design question about the
approach. Don't pin those to an arbitrary line. Propose each with
`propose_general_comment`, which posts on the PR's conversation. It takes `prUrl`, `body` and `context`, written as above,
one finding per call. It answers with the proposal's id and policy.

The answer has one line per comment, in the order given:
`3. src/api.ts:42: proposed <id>, policy <policy>`, or
`4. src/db.ts:7: not proposed: <why>`. Keep each `id`. A comment that wasn't
proposed doesn't stop the others. Fix it, for example a missing `line`, and
propose it again in a new call rather than retrying it unchanged.

When a comment's `policy` is `agent`, the user has let you approve comments
yourself with `approve_my_proposal`. Read the comment once more first. Never
use it on a comment the user rejected.

## Wait for the user

This is SKILL.md's step 5, once every half of the run is done, so waiting
never holds up the tests. Ask one AskUserQuestion:

- Header: "Comments"
- Question: "<n> comments are waiting for your approval. Done?", counting the
  test half's proof and failed tests too
- Options: "Done", "Stop"

Then call `get_proposal` with each id. Each has a `title` and a `status`.

| `status` | Means |
| --- | --- |
| `pending` | Still waiting for the user |
| `done` | Posted, and `result.message` says where |
| `rejected` | The user turned it down |
| `failed` | GitHub or GitLab refused it, often for a line outside the diff. `result.message` says why |

A failed comment stays in Approvals. Move it to a changed line and propose it
again: a comment on another line is a new proposal, which doesn't replace the
failed one. Once every failed comment is proposed again, withdraw all the
failed ones in one `withdraw_proposal` call, with their ids in `ids`. It
answers one line per id, and an id it couldn't withdraw says why. Or leave
them for the user to dismiss.

In the report, say how many you proposed, how many were posted or rejected,
which are still waiting, and any that failed.
