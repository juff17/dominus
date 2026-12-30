### Fixed
- **Duplicate tickets are still warned about.** The warning that a draft may already be in Jira stays until you submit again.
- **Starting never takes a teammate's ticket.** Dominus asks Jira who has it just before assigning it to you.
- **Tickets reach the sprint.** One failed read of the sprints no longer sends the next tickets to the backlog.
- **Scoped Jira tokens can add to a sprint.** The list of scopes now has write:sprint:jira-software. Add it to your token if adding to a sprint is refused.
- **Notes to a draft aren't doubled.** If the writer can't start, Dominus says your note is saved.
- **Check again checks again.** Setup asks for the Atlassian tools anew instead of using yesterday's answer.
