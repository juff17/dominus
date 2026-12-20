### Fixed
- **A damaged approval leaves a trace.** An approval, monitor note or watch state that can't be read is now in the logs. Before, it vanished without a word.
- **Saving a Jira login never empties .env.** If the file can't be read, nothing is saved and you are told why.

- **The approval guard closes five gaps.** Agents could read the hub's own token through `xargs`, a variable in braces, a wildcard folder or a command nested very deep, or write settings with a doubled slash.

### Internal
- **Smaller files, stricter checks.** Four oversized files are split with no line changed, and new checks stop dropped errors, double casts, shell strings, native dialogs and desktop pages that need Node.
