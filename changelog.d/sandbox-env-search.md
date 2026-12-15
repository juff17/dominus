- Sandboxed commands no longer search your whole home folder for `.env` files before each one runs,
  which on a slower computer could make a 1 second command take a minute. The sandbox now hides
  `.env` files in the agent's folder, in its repo's main checkout and Dominus's own Jira login file.
  `.env` files in your other repos stay readable.
