# Changelog

Every change adds a line under `## [Unreleased]`. `scripts/release.sh` turns it into the
release's version and date, and uses the section as the GitHub Release's notes.

## [Unreleased]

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
