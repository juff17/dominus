"""Watches the user stopped from the hub's Monitors. The hub ends the
watcher's process, which the session can't tell from a Monitor timeout, so
the skill re-arms it. The hub also leaves a request in
$XDG_RUNTIME_DIR/agent-hub/stop-requests/<session id>.<task id> holding the
monitor's command (markStopped in ghostty/agents/client.ts); the re-armed
watcher takes it and says it was stopped instead of watching again."""

import os
import shlex
import signal
import sys
import time

from agent_hub import contract

# One the session never re-armed for must not block a watch started later.
MAX_AGE = 3600


def _without(args, ignore):
    """args less each option in `ignore` and its value (--since X, --since=X)."""
    out, skip = [], False
    for a in args:
        if skip:
            skip = False
            continue
        if a in ignore:
            skip = True
            continue
        if a.split("=", 1)[0] in ignore:
            continue
        out.append(a)
    return out


def runs(command, argv, ignore=()):
    """Whether `command` (a shell line) runs this script with these args,
    the options in `ignore` aside: a re-arm may give them new values."""
    try:
        words = shlex.split(command)
    except ValueError:
        return False
    script, rest = os.path.basename(argv[0]), _without(argv[1:], ignore)
    return any(os.path.basename(w) == script and _without(words[i + 1:], ignore)[:len(rest)] == rest
               for i, w in enumerate(words))


def stopped_by_user(argv, log, now=time.time, ignore=()):
    """True once for each stop the user made on this session's watch with
    these args (those in `ignore` aside). Taking the request means a start
    the user asks for later runs."""
    session = os.environ.get("CLAUDE_CODE_SESSION_ID")
    if not session:
        return False
    folder = contract.file("stopRequests")
    try:
        names = sorted(n for n in os.listdir(folder) if n.startswith(f"{session}."))
    except FileNotFoundError:
        return False
    except OSError as e:
        log.warning("stop requests unreadable", path=str(folder), err=e)
        return False
    for name in names:
        path = folder / name
        try:
            age = now() - path.stat().st_mtime
            command = path.read_text()
        except FileNotFoundError:
            continue
        except OSError as e:
            log.warning("stop request unreadable", path=str(path), err=e)
            continue
        if age <= MAX_AGE and not runs(command, argv, ignore):
            continue
        try:
            path.unlink(missing_ok=True)
        except OSError as e:
            log.warning("stop request not removed", path=str(path), err=e)
        if age <= MAX_AGE:
            log.info("watch not restarted", id=name, path=str(path))
            return True
    return False


def exit_on_sigterm(log):
    """Makes SIGTERM end the watcher through SystemExit. The hub's Monitors,
    a re-arm taking over and Claude Code all stop a watcher with SIGTERM,
    whose default ends the process on the spot: finally blocks never run, so
    a lock file isn't cleaned up and a write_atomic caught mid-write leaves
    its temporary file beside the state."""
    def stop(signum, frame):
        log.info("watcher stopped", signal=signum)
        sys.exit(128 + signum)
    signal.signal(signal.SIGTERM, stop)
