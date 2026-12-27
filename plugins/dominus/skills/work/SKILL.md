---
name: work
description: >
  Take what the user asked from start to finish: answer a question, write up
  research, or build a change, from a plain task or a ticket. For a change it
  plans, builds and tests, commits locally, reviews its own work and tests it
  in the running app, then ends the way the session's instructions say,
  usually by proposing a PR. Use when the session's instructions say to load
  it, when a prompt starts with `/dominus:work`, with or without a block of
  ticket facts (Ticket, Link, Site, Status, Board, Role, and Repo or Folder),
  or when the user asks to "work on ENG-412", "pick up this ticket", "start
  on <ticket link>" or "do ticket X". Jira through the Atlassian MCP server.
  Not for writing or filing tickets, changing a ticket's status or fields on
  its own, or working several tickets at once.
license: MIT
---

# work: from what the user asked to a finished change

This skill is the job: how the work is planned, built and checked. The
session's own instructions say where to work, how the work ends and what
waits for the user. When they differ from this page, they win.

## 1. Sort what was asked

| The user wants | Do |
| --- | --- |
| An answer, such as how something works or why it broke | Read what you need and answer. Change no files, make no worktree and skip the steps below |
| Research, a plan or a recommendation | Do the research and write it up where the user's instructions say, or in the chat. Skip the steps below |
| A small action, such as filing a ticket or running a command | Do it. Skip the steps below |
| A change to files in a repo | Go on with step 2 |
| Work on a ticket | Read `references/ticket.md` first, then go on with step 2 |

Sort each new message again. A chat that starts with a question often ends
in a change, and from then on the steps below hold.

## 2. Do the work

Work where the session's instructions say, and nowhere else. When they name
no worktree, that is the current directory.

1. **Plan.** Read the code the change touches and write a short plan in the
   chat: what changes, where, and how you'll test it. A change of a few lines
   needs one sentence. If something unclear would change the plan, ask with
   AskUserQuestion.
2. **For a bug, see it fail first.** Before you change the code, write the test
   that would have caught it, run it, and keep the output. It must fail for
   the reason the bug was reported. When no cheap test fits, reproduce the bug
   another way, such as a script, the running app or the environment the user
   picked, and keep that output.
   Can't reproduce it at all: ask with AskUserQuestion before you fix a guess.
3. **Build** it, following the repo's own style and its CLAUDE.md. Where the
   repo has no pattern of its own, follow
   `${CLAUDE_PLUGIN_ROOT}/references/standards.md`.
4. **Test** it with the repo's own test and lint commands. Add tests for
   what you changed where the repo has them. For a bug, run step 2's test or
   reproduction again, unchanged, and keep the passing output.
5. **Commit** locally on the branch, in the repo's commit style, with the
   ticket key in the message when there is one and the repo's history does
   that. A bug's test and its fix go in one commit, because a commit hook may
   refuse a test that fails.

In the user's own checkout, on the branch they have out, commit only when they
ask. Then step 3 is to read your own diff against `standards.md` and run the
repo's tests, because `dominus:check` works on commits.

## 3. Review and test it

Once the change is committed, check it yourself on the same branch, in the
same worktree. Follow `references/self-check.md`: run `dominus:check` with
`--fix`, which reviews it, then tests it. A change with nothing to run, docs
or config only, skips the test and says why.

Go on to step 4 only when every review finding is fixed or deferred, every
test case passes or is deferred, and the fixes are committed.

## 4. Finish

End the way the session's instructions say: propose a PR, ask about merging,
or stop at the commit. With no such instruction, say the branch and its
worktree and ask what to do with it.

A push to a PR that is open brings its description up to date too: when the
user asks for changes after the PR was opened, the description has to match
what the PR now does.

For a PR, or a push to one that is open, say in its description what was
reviewed, what was tested in the running app and how, and anything deferred or
skipped with the reason. A bug's PR also shows the test or reproduction
failing before the fix and passing after it, a few lines of output each with
secrets blanked. When there is no test, it says why. Name no path on this
machine there.

Then report in a few bullets: what changed, what the review and the test found
and fixed, what was deferred or skipped and why, the run folders' paths, and
the branch and worktree path.

When the user turns the PR down and wants to go through it, take
`git diff origin/<default>...HEAD` file by file, make the changes they ask for
as new commits, check those again as step 3 says, and propose it again.

## Hard rules

- One repo for one piece of work, and only in the place step 2 names.
- Never push, open or merge anything yourself unless the user says so in this
  chat.
- Follow the shared rules in `${CLAUDE_PLUGIN_ROOT}/references/watching.md`:
  the CLI's own login and never a token.
