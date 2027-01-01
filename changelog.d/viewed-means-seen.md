### Fixed
- **Viewed covers only what you saw.** A tick on one commit's diff also covered what later commits changed in that file, and could unlock the push. One commit's files no longer have a tick.
- **A file that changes while you read it isn't ticked unseen.** When an agent edits a file just before you tick Viewed, Dominus says so and shows the new diff instead.
- **A canceled GitHub run no longer reads as passed.** A ticket and a session's details showed a green check when some jobs had passed before you canceled the rest.
- **A PR's monitor goes by the newest run.** When a label or an edit started the workflow again for the same commit, it reported the run that was canceled, even after the new one passed.
- **A slow proposal is made once.** When GitHub or GitLab took over 30 seconds, the agent was told its proposal failed though it was made. It now waits up to 5 minutes, and trying again gets the same proposal.
