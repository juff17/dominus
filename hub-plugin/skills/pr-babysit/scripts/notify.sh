#!/usr/bin/env bash
# Puts a babysit event that needs the user in the Agents tray as a ▲ item whose
# Go button opens this session; no desktop pop-up. dominusd's inbox
# (ghostty/services/inbox/items.ts) drops the note once the user goes to it or
# dismisses it.
# Usage: notify.sh TITLE MESSAGE
#   TITLE    what it's about, e.g. "jstack !123"
#   MESSAGE  one line: what needs them
#
# The note is agent_hub/notes.py's, the same file the watchers write, so the
# folder and the fields are kept in one place.

here=$(readlink -f "${BASH_SOURCE[0]}")
lib=${here%/*}/../../../lib/py

if ! command -v python3 >/dev/null; then
  # The hub's bash logger, from the repo this plugin lives in.
  log_sh=${here%/*}/../../../../ghostty/bin/lib/log.sh
  if [[ -f $log_sh ]]; then
    # shellcheck source=/dev/null
    source "$log_sh"
    ah_log error notify "tray note failed" exit 127 title "${1:-PR babysit}"
  fi
  echo "notify.sh: the tray note wasn't written: python3 is not on PATH" >&2
  exit 1
fi
# -I: no working folder on sys.path (the babysat repo, whose own json.py or
# agent_hub/ would be imported instead), and Python 3.10 has it, as it
# hasn't -P. The library goes on the path by hand.
exec python3 -I -c 'import sys; sys.path.insert(0, sys.argv.pop(1)); from agent_hub.notes import main; sys.exit(main(sys.argv[1:]))' "$lib" "$@"
