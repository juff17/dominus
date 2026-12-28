### Internal
- **GitHub builds, tests and publishes each release.** A version tag starts `release.yml`, which publishes exactly the files it tested. `scripts/release.sh` waits for it and no longer needs Docker.
