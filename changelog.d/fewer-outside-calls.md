### Improved
- **Finished agents run far fewer git commands.** Dominus ran about ten a minute for each. It now runs them when something in the repo moved, and about every five minutes in case you edited files by hand.
- **Refresh on PRs asks GitHub for less.** It no longer looks up each PR's newest commit, which the PR list already has.
