### Internal
- **Releases need a green commit.** The release script asks for a full test run on the exact commit, names the tests that failed and picks a version past the plugins'.
- **Flaky tests are recorded.** A test that passes only on a rerun is named in an issue, and the last known flaky tests are fixed at the cause.
