"""Needs-you rows in the Agents tray: one JSON file in
$XDG_RUNTIME_DIR/agent-hub/notes/ naming this Claude session and tmux pane,
so the tray's Go button finds it. The watchers call tray_note(); pr-babysit's
notify.sh runs this module, so every note has the same shape.

  python3 -m agent_hub.notes [TITLE [MESSAGE]]
"""

import json
import os
import sys
import time

from agent_hub import contract, files
from agent_hub.log import logger


def write(title, message):
    """Writes one note, renamed into place so the tray never reads half of
    one. Raises OSError when it can't be written."""
    notes = contract.file("notes")
    notes.mkdir(parents=True, exist_ok=True)
    # One clock reading for the name and `at`, so they name the same moment.
    ns = time.time_ns()
    name = f"{ns}-{os.getpid()}"
    files.write_atomic(notes / f"{name}.json",
                       json.dumps({"title": title, "message": message, "at": ns // 1_000_000,
                                   "session": os.environ.get("CLAUDE_CODE_SESSION_ID", ""),
                                   "pane": os.environ.get("TMUX_PANE", ""),
                                   # Which tmux server the pane is on: pane ids
                                   # are unique only per server.
                                   "tmux": os.environ.get("TMUX", "")}))


def tray_note(title, message, log):
    """Writes one note; a note that can't be written is logged to `log` and
    dropped, so the watch it reports on goes on."""
    try:
        write(title, message)
    except OSError as e:
        log.warning("tray note failed", title=title, err=e)
        return False
    log.info("tray note written", title=title)
    return True


def main(argv):
    # An empty argument reads as a missing one, as ${1:-...} would.
    title = (argv[0] if argv else "") or "PR babysit"
    message = (argv[1] if len(argv) > 1 else "") or "Needs your attention"
    log = logger("notify")
    try:
        write(title, message)
    except OSError as e:
        log.error("tray note failed", title=title, err=e)
        # The agent that ran notify.sh reads this, and tells the user instead.
        print(f"notify.sh: the tray note wasn't written: {e}", file=sys.stderr)
        return 1
    log.info("tray note written", title=title)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
