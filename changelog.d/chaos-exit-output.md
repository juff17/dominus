### Internal

- **Two chaos tests no longer fail at random.** The full-disk test waits for the rest of dominusd's output when it exits at start, and the restart test waits for the first restart to finish before it stops another agent.
