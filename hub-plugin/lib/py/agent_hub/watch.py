"""What the skills' watchers (pr-babysit's watch_pr.py, pipeline-watch's
watch_pipeline.py) share: the [tag] event lines Claude Code's Monitor turns
into notifications, the per-session state file under the cache folder, the
lock that keeps one watcher per session, and the failures a poll retries."""

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from agent_hub import files
from agent_hub.forge import ApiError

# A failed call or the network, and a body of an unexpected shape (None, a
# list), which is also how a bug in the watcher shows: the next poll tries
# again rather than the watcher crashing, and [error] says which it was.
NETWORK = (ApiError, subprocess.TimeoutExpired, OSError)
SHAPE = (ValueError, KeyError, IndexError, TypeError, AttributeError)
RETRYABLE = NETWORK + SHAPE
# After the first [error], a failure still going on is told again this many
# times as many polls later, so a long outage isn't told only once.
ERROR_REPEAT = 10
# The seconds a watcher's first call waits before each try again while the
# network is out. A re-arm comes every half hour and right after a laptop
# wakes, often before the network is back: [setup] then, which says don't
# re-arm, would end a watch of hours for a blip.
FIRST_CALL_WAITS = (5, 10, 20, 40)
# A refusal: a 4xx but 429, and not a 403 that's GitHub's rate limit.
CLIENT_ERROR = re.compile(r"^(?!.*rate limit).*\bHTTP 4(?!29)\d\d\b", re.IGNORECASE | re.DOTALL)


def first_call(call, log, waits=FIRST_CALL_WAITS, sleep=time.sleep):
    """call(), tried again after each of `waits` seconds while it fails on the
    network (a failed call, a timeout); the last failure is raised. Anything
    else (auth, a missing CLI, a reply of the wrong shape) is raised at once."""
    for wait in (*waits, None):
        try:
            return call()
        except (ApiError, subprocess.TimeoutExpired) as e:
            # A refusal (404, 403, 422) won't pass by waiting; a rate limit
            # (429) and the rest may.
            if wait is None or CLIENT_ERROR.search(str(e)):
                raise
            log.warning("first call failed", err=e, retry_ms=wait * 1000)
            sleep(wait)


def emitter(log):
    """emit(tag, msg): one "[tag] msg" line on stdout, which the Monitor
    reads, and the same event in the script's log. With nobody reading any
    more (the Monitor gone), the watcher exits, so it stops holding the
    lock."""
    def emit(tag, msg):
        # A check, job or workflow name is anyone's to write: a line break in
        # one would put a made-up event on the next line of the stream.
        msg = re.sub(r"[\r\n\x0b\x0c\x1c-\x1e\x85\u2028\u2029]+", " ", str(msg))
        log.info("event", tag=tag, text=msg)
        try:
            print(f"[{tag}] {msg}", flush=True)
        except BrokenPipeError:
            log.info("monitor gone", tag=tag)
            os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
            sys.exit(0)
    return emit


def failure_text(failures, err):
    """What [error] says after `failures` failed polls in a row."""
    if isinstance(err, NETWORK):
        return f"API calls failed {failures} polls in a row, still retrying: {err}"
    return (f"replies could not be read {failures} polls in a row (a changed API, or a bug in the watcher), "
            f"still retrying: {type(err).__name__}: {err}")


def poll_failed(emit, log, failures, error_after, err, message="poll failed"):
    """Logs a failed poll and tells [error] once failures reach error_after,
    then again every ERROR_REPEAT times that many."""
    log.warning(message, failures=failures, err=err)
    if failures == error_after or (failures > error_after and failures % (error_after * ERROR_REPEAT) == 0):
        emit("error", failure_text(failures, err))


def flat(text, limit):
    """text on one line, cut to limit characters."""
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def once(state, key):
    """True the first time key is seen in state["events"], which keeps it."""
    if key in state["events"]:
        return False
    state["events"].add(key)
    return True


def cache_base(skill, name, safe="A-Za-z0-9_.-"):
    """Where a watcher keeps a target's files: name, with any character
    outside `safe` made _, in the skill's folder under XDG_CACHE_HOME."""
    root = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / skill
    return root / re.sub(f"[^{safe}]", "_", name)


def state_files(base):
    """Every session's files for one target: <base>.<session>.json, and a
    babysit's <base>.<session>.notes.json. A session id has no dot, so
    another target whose name only starts like this one's (@main and
    @main.v2) isn't taken for one of its sessions."""
    return [p for p in base.parent.glob(f"{base.name}.*.json")
            if "." not in p.name[len(base.name) + 1:-len(".json")].removesuffix(".notes")]


def session_state(base, session, keep=()):
    """The state file for this session. Other sessions' files for the same
    target, but those in keep, are removed, so a new session starts clean."""
    mine = Path(f"{base}.{session}.json")
    kept = {mine, *keep}
    for old in state_files(base):
        if old not in kept:
            old.unlink(missing_ok=True)
    return mine


def load_state(path, sets=("events",)):
    """The saved state, its `sets` lists back as sets; None for none or one
    that can't be read."""
    try:
        data = json.loads(path.read_text())
        for key in sets:
            data[key] = set(data[key])
        return data
    except (OSError, ValueError, KeyError, TypeError):
        return None


def save_state(path, state, sets=("events",)):
    path.parent.mkdir(parents=True, exist_ok=True)
    out = dict(state, **{key: sorted(state[key]) for key in sets})
    files.write_atomic(path, json.dumps(files.stamp_session(out)))


def take_lock(lock_path):
    """The lock for one watcher, or None while another holds it."""
    Path(lock_path).parent.mkdir(parents=True, exist_ok=True)
    return files.try_lock(str(lock_path))
