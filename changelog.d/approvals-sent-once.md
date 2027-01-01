### Fixed
- **A new PR no longer gets stuck in Approvals.** When GitHub or GitLab opened the PR but its answer got lost, **Try again** failed every time. Dominus now finds the PR, marks the approval as done and gives its monitor the agent's notes.
- **Reply and resolve posts your reply once.** When only the resolving failed, a second proposal could post the same reply again. Text you edit before you try again is now posted too.
- **Agents find every comment Dominus posted.** One sent after you took its picture out was missed, so an agent couldn't propose deleting or resolving it.
