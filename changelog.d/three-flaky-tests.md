### Internal
- **Three causes of tests that failed now and then are gone.** The logs tests keep the full time limit for a search, so a busy machine no longer cuts it short. The snapshot versions test waits for the first background reads, and the logs chat test waits for the chat's terminal.
