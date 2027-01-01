### Fixed
- **A backend whose version can't be read is no longer stopped.** The app can't tell that it's older, so it asks you instead.
- **A line that starts with a very long number is shown as text.** It was shown as a list numbered "Infinity".
- **Logs no longer shows "Infinity" as a replica count.** A count the cluster gives that is too big to read is taken as 1.
