### Fixed
- **A reopened agent gets the test environment you name.** Before, “use QA” could fill the place of its earlier run, so its browser and commands found nothing.
- **A reviewer that could only read stays that way.** Reopened from Past, it and a ticket draft writer still can't edit, commit or push.
- **Approvals outlast a `/clear`.** One that waits for you stays while its agent is still running, also after Dominus restarts, and still keeps that agent from being closed once its PR merges.
- **An agent keeps what is its own after a `/clear`.** Files you marked Viewed, its review flags, your choice for Close when merged, the PRs it opened, its diagrams and a ticket draft it wrote stay with it.
- **A reopened agent finds its todo and its ticket draft again.** If it had failed and you removed it first, the todo lost Go to session, and a draft's writer could no longer save.
- **A repo you chose not to trust stays dismissed.** Its card no longer comes back after Dominus restarts.
