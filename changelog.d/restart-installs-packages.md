### Improved
- **Restarting a checkout updates its packages.** After a pull that changes a lockfile, `dominus restart` installs the new npm packages before it starts. If that fails, the old ones stay.
