### Fixed
- **A copy that fails is written to the log.** The desktop app lost the error when text did not reach the clipboard, and when the app could not start.

### Internal
- **The checks catch code that guesses about timing.** Lost promises, `async` in `forEach` or an unawaited `map`, fixed waits and `await` in loops fail the check. Old cases may only shrink.
