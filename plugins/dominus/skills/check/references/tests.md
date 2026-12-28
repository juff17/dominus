# Tests that prove nothing

Read every test file the diff adds or changes, whole and with the code it
tests. Look for these five patterns, in any language and in helpers the tests
call. Report each place, with its file:line, as its own finding.

| Pattern | What goes wrong | Do instead | Fine when |
| --- | --- | --- | --- |
| Mocking your own modules | The test checks the mock, not the code | Use the real code, and fake only the outside world | The real part is slow or costly, or the stand-in only feeds the real code the test checks |
| Expected value computed by the code under test | It can never fail | Write the value by hand | A round trip, such as save then load |
| An action on something that may be missing, as in `await button?.click()` | A missing button skips the step silently | Let it fail | Never in a step the test needs |
| Fixed waits | Flaky or slow | Wait for what the user would see | Never in normal tests. A sleep between two looks at a condition is not a fixed wait |
| New skips and longer timeouts | The check is weaker and the run is green | Fix the cause | The skip depends on the environment, such as a missing program, or it names a ticket and a date |

## Where each one hides

- **Mocks.** `jest.mock`, `vi.mock`, `mock.module` and `patch` on a path in
  this repo, and stand-ins written by hand: an object with the module's shape,
  passed in or cast to its type. Outside means another program, a network
  service, the clock, a device or the disk. Ask what the assertion reads. When
  it reads only what the stand-in was told to say, it is this pattern.
- **Computed values.** The expected side calls the function being tested, or
  the helper or constant that function works from. It also hides in a table
  filtered by the actual result, and in a fake that answers with the code's own
  constant. Break the code in your head: when both sides move together, it is
  this pattern.
- **Skipped steps.** Also `if (await button.count()) await button.click()` and
  `click().catch(() => {})`, unless the element is truly optional there.
- **Fixed waits.** `sleep(300)`, `waitForTimeout`, `time.sleep`, a timer in a
  promise, and a helper that wraps one. A wait before checking that nothing
  happened is one too: it passes when nothing has happened yet. Wait for
  something that comes after it, such as the next reply or the next poll.
- **Skips and timeouts.** `.skip`, `.todo`, `.only`, `xit`, `@pytest.mark.skip`,
  `t.Skip`, and a timeout that went up from the base branch. `.only` is never
  fine. A condition that is always true where CI runs is a plain skip.

Rank one [should-fix], or [blocking] when the test is the only proof of an
acceptance criterion. When the repo's own linter already fails on the line,
say so in the finding.
