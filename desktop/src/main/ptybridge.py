#!/usr/bin/env python3
"""Runs argv in a pseudo-terminal for the desktop app's terminal view.

Its stdin goes to the terminal and the terminal's output to its stdout.
Lines of "<cols> <rows>" on fd 3 resize it. It exits with the program's
code when the program ends, or ends the program when its stdin closes. A
program that ends while something it started still holds the terminal (a
shell's `cmd &`) ends the bridge too, once what it wrote is read out.
Python's pty module stands in for node-pty, which needs a native build.
"""

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

DRAIN_S = 0.5


def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def main():
    argv = sys.argv[1:]
    if not argv:
        sys.stderr.write("usage: ptybridge.py <program> [args...]\n")
        return 2
    pid, fd = pty.fork()
    if pid == 0:
        os.environ.setdefault("TERM", "xterm-256color")
        # The resize channel (fd 3) is this bridge's, not the program's: one
        # it started and left running (a server with &) would hold the app's
        # end of it open after the terminal closed.
        try:
            os.close(3)
        except OSError:
            pass
        try:
            os.execvp(argv[0], argv)
        except OSError as e:
            sys.stderr.write(f"{argv[0]}: {e.strerror}\n")
            os._exit(127)
    ctl = 3
    try:
        os.fstat(ctl)
    except OSError:
        ctl = None
    inputs = [fd, 0] + ([ctl] if ctl is not None else [])
    pending = b""
    # The program's wait status once it has ended; then what's left of its
    # output is read for at most DRAIN_S, however long a background job
    # that kept the terminal goes on writing.
    status, drain_until = None, None
    while True:
        if status is None:
            done, st = os.waitpid(pid, os.WNOHANG)
            if done:
                status, drain_until = st, time.monotonic() + DRAIN_S
        try:
            ready, _, _ = select.select(inputs, [], [], 0.25 if status is None else 0)
        except InterruptedError:
            continue
        if status is not None and (fd not in ready or time.monotonic() > drain_until):
            break
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            if not data:
                break
            os.write(1, data)
        if 0 in ready:
            data = os.read(0, 65536)
            if not data:
                if status is None:
                    os.kill(pid, signal.SIGHUP)
                break
            os.write(fd, data)
        if ctl is not None and ctl in ready:
            data = os.read(ctl, 4096)
            if not data:
                inputs.remove(ctl)
                ctl = None
                continue
            pending += data
            while b"\n" in pending:
                line, pending = pending.split(b"\n", 1)
                parts = line.split()
                if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                    resize(fd, int(parts[0]), int(parts[1]))
                    if status is None:
                        os.kill(pid, signal.SIGWINCH)
    if status is None:
        _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else status >> 8


if __name__ == "__main__":
    sys.exit(main())
