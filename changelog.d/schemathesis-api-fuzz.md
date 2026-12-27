### Improved
- **dominusd's API is fuzzed by Schemathesis.** It replaces our own request generator, sends about five times the requests, and gets a real answer from more routes.
### Fixed
- **Picking a Jira board checks every field.** A board name or project of the wrong type is refused, also for a board dominusd already knows.
- **A log view's times must be whole milliseconds.** dominusd took a fraction, which its spec doesn't allow.
