### Fixed
- **Monitors you stopped stay stopped after a reboot.** One you had just stopped could come back to the list, or be started again by its agent.

### Internal
- **Tests restart the computer.** One shared helper empties the runtime folder, ends every process and starts a new login, and every file kept there says why a reboot may lose it.
