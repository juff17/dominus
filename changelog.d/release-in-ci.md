### Internal
- **GitHub builds, tests and publishes each release.** A version tag starts `release.yml`, the only way to publish. `scripts/release.sh` waits for it, and its `--local` is now `scripts/release-build.sh`.
