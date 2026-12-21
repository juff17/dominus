### Fixed
- **Wrong requests to Dominus are refused, not half done.** A field or option with a wrong value gets a clear error instead of being ignored, and an odd folder path or agent id no longer causes an internal error.

### Internal
- **dominusd's API is fuzzed against its spec.** Every operation gets generated requests with each token, for a few seconds on every PR and ten minutes every night.
- **The token is checked before the path.** An unknown path answers `401` or `403` to a token that may not use it.
