### Improved
- **All your sessions share one Dominus server.** Each used to run its own copy. Working from a checkout? Run `./install.sh` again. Then restart your sessions once.
- **The Kibana key for short links goes in Dominus's `.env`.** Agents can't read it there. An exported `KIBANA_API_KEY` counts only when dominusd starts with it.
