### Fixed
- **Dominus keeps going when the computer's clock is set back.** PRs and agents stay up to date, a cut-off agent carries on, and nothing stays “starting” for hours. It all stood still, for example after Windows had set the clock.
- **A clock put right after you log in no longer mixes up before and after.** A running monitor doesn’t show as ended, an agent the restart cut off carries on, and logs and their watchers keep getting new lines.
- **Log watchers survive a quick restart after a reboot.** One that was about to go on watching is no longer called failed when Dominus restarts first.
