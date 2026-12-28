### Improved
- **Reviews catch tests that prove nothing.** `dominus:check` now looks for mocked own modules, expected values worked out by the code under test, steps skipped when a button is missing, fixed waits, and new skips or longer timeouts.
- **Clearer flags on skipped tests.** The flag says whether a new skip has a ticket and a date, depends on a condition, or leaves the file's other tests off. A test given more time is flagged too.

### Internal
- **No test waits a fixed time any more.** About 50 waits now wait for the event itself, and `npm run check` refuses new ones in every test file, along with mocked modules, `button?.click()` and unconditional skips.
