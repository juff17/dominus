### Improved
- **The app reads far less.** Dominus sends it only the agents, approvals and notes that changed, and an action reads again only what it touched. `"api.sendChanges": false` in `settings.json` brings whole updates back.
- **Clearer errors when a request is refused.** Every part of Dominus now names each field that is wrong, not only the first.
- **Many agents at once cost far less.** With 100 agents at work, Dominus uses about a third of the processor time it did, and a fifth less memory.
