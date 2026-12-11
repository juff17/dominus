# Changelog

Every change adds a line under `## [Unreleased]`. `scripts/release.sh` turns it into the
release's version and date, and uses the section as the GitHub Release's notes.

## [Unreleased]

- Settings edits your instructions like any other setting: the text box saves when you leave it,
  a prompt file exists only while it differs from the default, and Reset to default removes it.
  Install no longer copies blank `prompts/*.md` files and removes the ones older installs left.
- Diagrams draw with Dominus's own Electron instead of Google Chrome: diagram-pane needs only
  `mermaid` from npm, the desktop app's Diagrams draws each one from its source, and Electron (with
  its AppArmor profile on Ubuntu) is set up even when the desktop app is unticked.
- Releases: one tarball per version on GitHub Releases, with Node 24 and Electron, installed by
  `curl -fsSL https://github.com/juff17/dominus/releases/latest/download/install.sh | bash`.
- The `dominus` command opens the app after checking for an update, and updates, restarts, rolls
  back and switches between releases and a checkout (`dominus --help`).
- `~/.local/share/dominus` is a folder of versions with `current` naming the one in use; a
  checkout runs as `versions/dev`. An old link to a checkout moves over on the next `./install.sh`.
- The desktop app shows when a new release is out, and when it and dominusd, or Claude Code's
  plugin, run different versions. `/v1/health` reports dominusd's `build`.
- `scripts/release.sh` makes a release in one command, publishing the GitHub Release last.
- One version for the whole of Dominus: the desktop app and both plugins restart at 0.0.1, and the first release is 0.1.0.
