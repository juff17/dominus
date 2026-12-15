- `./test.sh unit` passes inside Claude Code's sandbox, so sandboxed agents can commit. The 9
  tests that need Unix sockets are skipped there, with the reason, and every test now times out
  after 60 seconds instead of hanging.
