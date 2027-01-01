### Fixed
- **An agent hears you although its box shows a suggestion.** Claude Code's gray suggestion counted as your unsent text, so your note on a ticket draft or a changed push never reached the agent. Text you typed is still never touched.
- **You can write to an agent that is still starting.** The chat said its terminal showed a menu. Now your message waits a few seconds for the agent to open.
- **The speech model finishes downloading after you close the window.** Dominus stopped a minute later and the download was lost. If you quit or restart meanwhile, Settings now says so and the partial files are deleted.
