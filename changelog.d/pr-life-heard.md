### Fixed
- **Leaving commits out of a push works for every agent.** Untick a commit in an agent's push and the agent is now told which ones to drop, also when its turn had ended. When it is gone or can't be reached, Approvals says so.
- **A push you sent back leaves Approvals.** Once its agent has heard which commits to drop and proposes the push again, the new one takes its place.
- **A pipeline's monitor waits for its own retry.** When GitHub retried a job only after the run had ended, the monitor had already reported a failure and left. It now stays and tells you how the retry went.
- **Monitors hear about every approval.** One for a job outside a PR, or after the PR merged, never reached the monitor when you rejected it or it failed.
- **A PR that moves to another base is rebased onto the right one.** Its next push listed other people's commits as the PR's own until the monitor restarted.
- **Your pipelines are watched again after a PR's monitor ends.** A monitor that stopped, or lost its login, used to keep Dominus from watching that PR's later pipelines.
