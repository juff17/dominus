### Internal
- **One module per feature.** Each feature of the background service hands over its routes and jobs, and one file connects them.
- **One runner for background jobs.** It never runs a job twice at once, and lets the one running finish before a restart. One that runs for more than five minutes is named in the log.
