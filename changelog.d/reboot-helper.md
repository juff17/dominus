### Fixed
- **Monitors you stopped stay off the list after a reboot.** One you had just stopped could come back as ended once its agent was opened again.

### Internal
- **Tests restart the computer.** One shared helper empties the runtime folder, ends every process and starts a new login, and every file kept there says why a reboot may lose it.
