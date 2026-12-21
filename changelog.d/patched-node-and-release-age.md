### Internal
- **Releases bundle a patched Node.** Installed copies run on Node 24.24.0, with the December 2026 security fixes, instead of 24.15.0.
- **Patched Node in checkouts and CI.** `.node-version` names 26.15.1, which fixes CVE-2026-143945 in `JSON.parse`, and CI asks for the newest Node of each line, not the runner's cached one.
- **Hand-made lockfiles wait like Dependabot does.** Each npm root's `.npmrc` sets `min-release-age=7` to match the cooldown, and Dependabot checks weekly instead of monthly.
