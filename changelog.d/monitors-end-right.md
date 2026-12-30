### Fixed
- **Stopped monitors can start again at once.** Adding one back within three minutes was refused.
- **Merging closes only your sessions.** Someone else's PR from a branch with the same name no longer closes them, and a session with something in Approvals stays open.
- **Merges aren't missed.** PRs that leave your list, or merge weeks apart, now close their sessions too.
- **Closed monitors stay closed.** One you closed just before a reboot no longer comes back.
- **A second pipeline isn't a new push.** On GitLab, another pipeline for the same commit no longer ends the watch.
- **Watched PRs keep up.** Merged ones no longer linger while a search fails.
- **Daily log checks aren't skipped.** One missed because the computer slept past midnight is made in the morning.
- **Dismissed notes stay dismissed.** Those from log reports no longer return with each update.
