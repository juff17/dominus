### Fixed
- **A push, a new PR or a Jira move that worked but was never answered is no longer told as failed.** Dominus looks whether it went through. When it can't tell, it says so and doesn't send it again by itself.
- **A job or a pipeline you retry isn't retried twice after no answer.** Dominus says it may be running already, and an agent that asks again waits for you.
- **A list that GitHub, GitLab or Jira fails to send is no longer read as an empty one.** Sprints, board columns, PRs, pipelines and review comments stay as they were, or show the error.
- **A ticket a teammate takes while Jira is slow stays theirs.** When Jira takes more than 2 seconds to say who has a ticket, Dominus asks again before it assigns it to you.
