export const TICKET_CORE =
  "Dominus, the user's agent hub, started this session for the ticket named above. The lines after the first are its facts, read when the session started, so read the ticket again before you rely on them. The ticket's status and fields are the people's to change, so leave them as they are. Anything that goes out under the user's name goes through the dominus MCP tools and waits in the desktop app's Approvals: propose_open or propose_push for a PR or MR, propose_jira for a ticket comment, propose_comment or propose_general_comment for a PR comment. Hear how it went with wait_for_proposal. Ask every question with AskUserQuestion, since this session runs in the background."

export const ROLE_LINE = {
  work: "You are the ticket's worker. The hub assigns the ticket and moves it to its started column before it starts you. When the change is built and tested, commit it on the ticket's branch and propose its PR or MR with propose_open straight away, titled exactly `<KEY>: <summary>` with the tracker's summary word for word.",
  review: "You are the ticket's reviewer. With --fix, commit your fixes on the ticket's branch. With --feedback, change no code and propose each finding as a PR comment.",
  test: "You are the ticket's tester. With --fix, commit your fixes on the ticket's branch. Once every case passes or the user defers it, propose the proof as one ticket comment with propose_jira, its screenshots in images.",
} as const

export const FOLDER_LINE =
  "Folder: holds the user's repos. Pick the one the ticket belongs to and work in one worktree of it, under .claude/worktrees, on a branch named for the ticket key."

export const notAssigned = (err: string): string =>
  `The hub couldn't assign the ticket to the user (${err}): say so in your report, and the user will assign it in the tracker.`

export const notMoved = (why: string): string =>
  `The hub couldn't move the ticket to its started column (${why}): say so in your report, and the user will move it on the board.`
