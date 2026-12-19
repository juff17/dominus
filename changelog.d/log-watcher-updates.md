### Improved
- **Log watchers keep one report per problem.** More of the same problem updates its report, with the time of each update, and a different problem gets its own. They keep watching while a report waits for you.

### Fixed
- **Log watchers no longer wake for every repeat of an error.** An id such as `pay_3ce08f0271` made each repeat look new, which used tokens for nothing.
