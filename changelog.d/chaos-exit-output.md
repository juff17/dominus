### Internal

- **The chaos test for a full disk no longer fails at random.** The test helper now waits for the rest of dominusd's output when it exits at start, so the error always names the cause.
