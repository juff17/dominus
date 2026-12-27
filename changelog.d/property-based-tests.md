### Fixed
- **A late release no longer frees someone else's lock.** When a stale lock was taken over, its old holder could delete the new one, and two programs could then write the same file.
- **A damaged Hub layout can't freeze Dominus.** A widget saved a huge way down the page used to hang it.
### Internal
- **Property-based tests.** Rules that must always hold are checked against generated inputs with fast-check. `npm run property` tries many more on a random seed.
