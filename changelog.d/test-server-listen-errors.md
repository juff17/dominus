- A test server that can't start its socket now fails at once instead of waiting forever. The
  daemon log's `settings changed` line now records the new value of each switch, choice and
  number, so a setting turned off in the app can be traced to when it happened.
