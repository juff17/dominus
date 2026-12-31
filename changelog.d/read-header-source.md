### Fixed
- **Agents can read Dominus's MCP header script in a longer command.** The approval guard refused it unless the read was the whole command. Now it passes when every part is a plain read. Running or copying the script is still refused.
