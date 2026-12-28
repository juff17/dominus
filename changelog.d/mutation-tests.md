### Fixed

- **The approval guard reads more commands the way bash does.** Scripts sourced with a dot, tabbed here-documents, variables built from others and extended globs could hide a file it protects.
- **The Jira login stays closed under another name.** The Read tool opened it through a link, or when its file isn't called `.env`.

### Internal

- **Mutation tests.** `npm run mutation` breaks the approval guard, the sandbox policy, proposals and redaction on purpose and fails when the tests notice less than before.
