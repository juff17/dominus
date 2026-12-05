"""Folders the hub and the scripts share, and writing files so a reader never
sees half of one."""

import contextlib
import errno
import fcntl
import os
import stat
import tempfile
from pathlib import Path

from agent_hub import contract


def runtime_dir():
    """$XDG_RUNTIME_DIR/agent-hub (or /tmp/agent-hub): approvals, notes, and
    what dominusd writes. Read on each call, so a test can move it."""
    return contract.directory("run")


def stamp_session(data):
    """`data` marked with the Claude session writing it, so a file leads back
    to that session's transcript. Outside Claude it keeps the one it has."""
    session = os.environ.get("CLAUDE_CODE_SESSION_ID")
    return {**data, "claude_session": session} if session else data


def write_atomic(path, text):
    """Writes `text` to a temporary file beside `path` and renames it over
    `path`. The temporary name is unique, so two writers never share one,
    and starts with a dot and ends in .tmp, so a reader listing *.json
    never picks it up."""
    path = Path(path)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def _lock_file(path):
    """The lock file at `path`, made if missing, opened for writing without
    emptying it. The lock folders are under ~/.cache, which a sandboxed
    agent can write: a link put at the path is never opened through (it
    would make or write whatever it names), nor a FIFO (the open would
    wait); either is taken away instead."""
    while True:
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        except OSError as e:
            if e.errno not in (errno.ELOOP, errno.ENXIO):
                raise
            os.unlink(path)
            continue
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            os.close(fd)
            os.unlink(path)
            continue
        return os.fdopen(fd, "w")


@contextlib.contextmanager
def locked(path):
    """Holds an exclusive lock on `path` (made if missing), waiting for it,
    for a read-modify-write that two processes may run at once."""
    with _lock_file(path) as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def try_lock(path):
    """An exclusive lock on `path`, or None when another process holds it. The
    lock lasts while the returned file stays open.

    Whoever holds the lock may unlink the file to clean up: a process that
    opened it before then and got the lock after finds the path no longer
    names its file, and locks the new one instead."""
    while True:
        handle = _lock_file(path)
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            handle.close()
            return None
        held = os.fstat(handle.fileno())
        try:
            now = os.stat(path)
        except FileNotFoundError:
            now = None
        if now and (now.st_dev, now.st_ino) == (held.st_dev, held.st_ino):
            return handle
        handle.close()


def lock_held(path):
    """Whether some process holds try_lock's lock on `path`, checked without
    taking it. Taking it, even for a moment, makes a watcher starting just
    then find it held and give up. Linux lists every flock in /proc/locks by
    device and inode; elsewhere a shared lock is tried and let go at once,
    which leaves that moment only as long as a shared lock is held."""
    try:
        st = os.stat(path)
    except FileNotFoundError:
        return False
    inode = f"{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino}"
    try:
        locks = Path("/proc/locks").read_text()
    except OSError:
        locks = None
    if locks is not None:
        return any(inode in line.split() for line in locks.splitlines() if "FLOCK" in line.split())
    with open(path) as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
    return False
