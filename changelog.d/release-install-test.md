### Fixed
- **Running the installer again from the version in use works.** `~/.local/share/dominus/current/install.sh --reconfigure`, as the README gives it, linked the version in use to itself and broke the install.

### Internal
- **Every release is installed, upgraded and rolled back before it's published.** `scripts/release-test.sh` does it in clean Ubuntu containers and checks that settings, todos and `.env` survive. It runs nightly too.
