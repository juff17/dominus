### Fixed
- **Retry and Run on a PR act on its newest commit.** They no longer rerun a job or start a deploy of an older commit, and the button comes back by itself once the newest pipeline is read.
- **A pipeline you watch gets one monitor.** Dominus no longer starts a second one when you watch it by its branch, or while your monitor is still starting.
- **A retried job shows at once.** Its pipeline is read again right after a retry, and a refresh already under way no longer brings back what it was before a cancel.
- **Watching a branch again follows its newest pipeline.** Asking a second time in the same session no longer goes back to the one that already ended.
- **Sessions close after their next merge too.** One that was closed, restarted and merged again now closes by your rule, and a close that failed is tried again later.
- **A close rule you turn off stops at once.** A session that waited to close after its PR merged no longer closes because the rule for unmerged PRs, or the other forge's, is still on.
