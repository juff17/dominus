### Fixed
- **Log searches keep their last lines.** When Dominus was busy, the end of a long `kubectl` or `docker` log could go missing without a word.
- **Typing goes where you put it.** New agent, a new environment, an automation and a new log watcher no longer move the cursor just after they open.
- **The job you pick stays picked.** A pipeline's job list no longer jumps back to the first job right after it opens.
- **Pipeline filters stay ticked.** A box under Show on Monitors › Pipelines no longer flips back for a moment after you click it.

### Internal
- **CI you can trust.** One final `ci-ok` job, desktop tests in four parallel jobs, older Node versions and all window tests at night, and the causes of the flaky tests fixed.
