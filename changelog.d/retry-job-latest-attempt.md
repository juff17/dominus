### Fixed
- **A second retry on the same run works.** When two jobs of a GitHub run failed, retrying one made the retry of the other fail with "Only jobs from the current attempt can be re-run". It now retries the job in the run's newest attempt.
