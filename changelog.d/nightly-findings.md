### Fixed

- **A comment with a code fence and a very long run of spaces no longer freezes the app.** Up to 60,000 spaces took several seconds to read.
- **The approval guard answers at once on very long paths.** It asked the disk about every folder below one that doesn't exist.
- **A number too large to be real is no longer shown as Infinity.** This was in a diff's line numbers and a ticket's points.

### Internal

- **Two chaos tests no longer fail at random.** One now waits for the rest of dominusd's output when it exits at start, and the other for the first restart to finish.
- **The MCP fuzzer knows that HTTP drops the spaces around a header.** It no longer reports a known caller as a stranger.
