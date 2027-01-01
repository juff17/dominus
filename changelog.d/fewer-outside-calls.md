### Improved
- **Finished agents run far fewer git commands.** Dominus ran about ten a minute for each. It now runs them when something in the repo moved, and about every five minutes in case you edited files by hand.
- **Refresh on PRs asks GitHub for less.** It no longer looks up each PR's newest commit, which the PR list already has.
- **Watching a quiet service costs less.** After a minute with no change, its pods are looked at every 30 seconds, not every 10, so a new pod can take that long to show. Any change brings back every 10.
- **Watching a pipeline asks for its PR less often.** A newer push that replaces a pipeline can take about five minutes to show, or until a job fails, waits for someone or the pipeline ends.
