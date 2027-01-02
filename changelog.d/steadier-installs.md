### Fixed
- **The installer keeps your data readable.** When it switches to a version that stores your data in an older form, the version in use writes it back first. If that fails, nothing is switched.
- **An interrupted install recovers.** Run `./install.sh` again and it finishes packages that were cut off or out of date, where it used to fail or go on with them. The packages Dominus runs on stay until the new ones are complete.
- **`dominus restart --daemon` leaves the open app alone.** In dev mode it no longer replaces the app’s own packages, and the backend always starts on the new ones.
- **One failed Node check no longer blocks your agents.** Dominus checks again, where it used to refuse every tool call until Node was installed again.
- **The app opens after a stopped AppArmor step.** Running the installer again now finishes that step, where it used to skip it until a restart.
- **`dominus use release` names a way that works.** In a checkout with no release installed it says to download one, and no longer sends you to `dominus update`, which refuses there.
