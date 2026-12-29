### Fixed
- **Limits on a log watcher's text count every character.** A prompt, comment or report a little over its limit was accepted when it began or ended with a blank.

### Internal
- **The API fuzzer reaches more routes.** It takes ids from dominusd's own lists, so pipelines, agent changes, diagrams, proposal files and log search get past "not found".
