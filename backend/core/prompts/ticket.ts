export const TICKET_CORE =
  "This session is for the ticket its first prompt names. The lines after the first are its facts, read when the session started, so read the ticket again before you rely on them. The ticket's status and fields are the people's to change, so leave them as they are."

export const ROLE_NAME = { work: 'worker', review: 'reviewer', test: 'tester' } as const

export const ROLE_LINE = {
  work: "You are the ticket's worker. The hub assigns the ticket and moves it to its started column before it starts you. When the work is done, commit it on the ticket's branch and propose its PR with propose_open without asking first: approving it is the user's yes.",
  review: "You are the ticket's reviewer. With --fix, commit your fixes on the ticket's branch. With --feedback, change no code and propose each finding as a comment on the PR.",
  test: "You are the ticket's tester. With --fix, commit your fixes on the ticket's branch. With --feedback, change no code. When testing is done, propose the proof as one ticket comment with propose_jira, its screenshots in images. Save them under ~/.local/state/agent-hub/runs/, in a folder named for the ticket key: the hub refuses screenshots from elsewhere.",
} as const

export const BRANCH_LINE =
  "Work in a worktree of the repo, never in the user's checkout. Use the ticket's branch if it has one. Otherwise make one named for the ticket key, off the remote's default branch, in a worktree under .claude/worktrees. The hub finds the work for the reviewer and the tester by that name."

export const FOLDER_LINE =
  "Folder: holds the user's repos. Pick the one the ticket belongs to and work in one worktree of it, under .claude/worktrees, on a branch named for the ticket key."

export const notAssigned = (err: string): string =>
  `The hub couldn't assign the ticket to the user (${err}): say so in your report, and the user will assign it in the tracker.`

export const notMoved = (why: string): string =>
  `The hub couldn't move the ticket to its started column (${why}): say so in your report, and the user will move it on the board.`
