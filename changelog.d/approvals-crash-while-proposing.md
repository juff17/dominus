### Fixed
- **A waiting approval survives a failed update.** If Dominus crashed or the disk was full while an agent proposed it again, the one that waited for you was lost.
- **A post that may be out isn't repeated after a crash.** An agent's next proposal of it now waits for you, also when Dominus died just as it saved the result.
