### Fixed

- **A script sourced with a dot is read by the approval guard.** `. /dev/stdin` could run commands the guard refuses after `source`.
- **The Jira login can't be read under another name.** File tools could open it through a link, or when its file isn't called `.env`.

### Internal

- **Mutation tests.** `npm run mutation` breaks the approval guard, the sandbox policy, proposals and redaction on purpose and fails when the tests notice less than before.
