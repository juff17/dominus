### Improved
- **Agents choose from fewer tools.** Dominus's MCP server has 41 tools, down from 49: the job tools and the comment tools are merged, and four unused ones are gone. What needs your approval hasn't changed.
- **No more short Kibana links.** log-watcher still builds full Discover links. Dominus no longer reads `KIBANA_API_KEY`, so you can take it out of `.env`.
