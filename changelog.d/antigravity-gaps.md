### Fixed
- **The installer installs the AGY plugin.** It listed the plugin and said Done, but skipped it.
- **AGY monitors can be stopped.** Stop monitor now closes the session, and one lost in a reboot leaves a note.
- **AGY agents get their worktree.** Dominus makes it before the agent starts, so it doesn't work in your main checkout.
- **AGY is refused before anything changes.** When it can't run sandboxed, the ticket isn't claimed and no worktree is made.
- **Draft writers don't pile up.** Asking an AGY writer for changes closes the one before it.
