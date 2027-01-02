### Fixed
- **A crashed window comes back by itself.** It stayed empty, also when you opened Dominus again. It now loads again. If it crashes twice within a minute it closes, and opening Dominus gives you a new one.
- **Next change keeps your place in a diff.** After you opened unchanged lines or switched the layout, it jumped back to the file's first change. It now goes on from where you were.
- **Next flag no longer skips a flag.** When an agent changed flagged lines while you stepped through them, one flag could be passed over and the count could say 3 of 1.
- **The notice that dominusd keeps failing stays.** While it crashed again and again, a notice about the plugin, an old build or changed code could take its place. It now stays until dominusd keeps running.
