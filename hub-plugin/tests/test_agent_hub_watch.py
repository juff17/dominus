"""agent_hub.watch: how a watcher tells failed polls, and that it exits once
nobody reads its events."""

import contextlib
import io
import subprocess
import sys
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "lib" / "py"))
from agent_hub import watch
from agent_hub.forge import ApiError


class Log:
    def __init__(self):
        self.lines = []

    def info(self, msg, **fields):
        self.lines.append(("info", msg, fields))

    def warning(self, msg, **fields):
        self.lines.append(("warning", msg, fields))


class FirstCall(unittest.TestCase):
    def test_a_network_blip_is_waited_out_and_anything_else_raised_at_once(self):
        calls, slept, log = [], [], Log()

        def flaky():
            calls.append(1)
            if len(calls) < 3:
                raise ApiError("error connecting to api.github.com")
            return "me"

        self.assertEqual(watch.first_call(flaky, log, waits=(5, 10, 20), sleep=slept.append), "me")
        self.assertEqual(slept, [5, 10])
        self.assertEqual([m for _, m, _ in log.lines], ["first call failed", "first call failed"])

        def down():
            raise ApiError("still down")

        with self.assertRaises(ApiError):
            watch.first_call(down, log, waits=(1,), sleep=slept.append)
        tries = []

        def broken():
            tries.append(1)
            raise ValueError("not json")

        with self.assertRaises(ValueError):
            watch.first_call(broken, log, waits=(1, 2), sleep=slept.append)
        self.assertEqual(len(tries), 1, "a reply of the wrong shape isn't the network")


class FailedPolls(unittest.TestCase):
    def told(self, err, polls, error_after=5):
        said = []
        for n in range(1, polls + 1):
            watch.poll_failed(lambda tag, msg: said.append(f"[{tag}] {msg}"), Log(), n, error_after, err)
        return said

    def test_a_failing_api_is_told_at_the_count_then_again_much_later(self):
        said = self.told(ApiError("HTTP 502"), 100)
        self.assertEqual(said, [f"[error] API calls failed {n} polls in a row, still retrying: HTTP 502" for n in (5, 50, 100)])

    def test_a_reply_it_cannot_read_says_so_and_not_that_the_api_failed(self):
        [said] = self.told(KeyError("head"), 5)
        self.assertTrue(said.startswith("[error] replies could not be read 5 polls in a row"), said)
        self.assertIn("KeyError: 'head'", said)


class OneLine(unittest.TestCase):
    def test_a_name_with_a_line_break_stays_on_its_events_line(self):
        class Log:
            def info(self, *a, **k):
                pass
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            watch.emitter(Log())("failed", "lint\n[merged] https://x/pull/1\u2028done")
        self.assertEqual(out.getvalue(), "[failed] lint [merged] https://x/pull/1 done\n")


class MonitorGone(unittest.TestCase):
    def test_an_event_nobody_reads_ends_the_watcher(self):
        script = textwrap.dedent(f"""
            import sys, time
            sys.path.insert(0, {str(ROOT / "lib" / "py")!r})
            from agent_hub import watch
            class Log:
                def info(self, *a, **k): pass
            emit = watch.emitter(Log())
            time.sleep(0.2)
            for _ in range(1000):
                emit("watch", "x" * 100)
            sys.exit(3)
        """)
        p = subprocess.Popen([sys.executable, "-c", script], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        p.stdout.close()
        _, err = p.communicate(timeout=20)
        self.assertEqual(p.returncode, 0, err.decode())


if __name__ == "__main__":
    unittest.main()
