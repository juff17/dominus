### Improved
- **PR monitors check that nothing else is broken before they push.** After a CI fix, a rebase or a conflict, they look for other failures and run everything CI runs, not only lint and unit tests.
