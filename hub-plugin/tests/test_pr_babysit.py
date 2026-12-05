"""pr-babysit's watch_pr.py: saved facts, session files, the [watch] line, and
events that must not repeat. No network: the forge is a stand-in."""

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib" / "py"))
from agent_hub import approvals, babysit
from babysit_harness import SCRIPTS, load_watch_pr

watch_pr = load_watch_pr()
SCRIPT = SCRIPTS / "watch_pr.py"

URL = "https://github.com/u/gad/pull/91"


class Forge:
    """Stands in for GitHub/GitLab: hands out the snapshots it was given."""

    host, project, cli = "github.com", "u/gad", "gh"

    def __init__(self, *snaps):
        self.snaps = list(snaps)

    def me(self):
        return "me"

    def snapshot(self, number):
        return self.snaps.pop(0)


def snap(sha="a" * 40, state="open", comments=(), checks=()):
    return {
        "state": state, "url": URL, "title": "Add pagination", "branch": "feat",
        "base": "main", "sha": sha, "fork": False, "checks": list(checks),
        "comments": list(comments), "reviews": [],
    }


def comment(id, author="rev", resolved=False):
    return {"id": id, "author": author, "resolved": resolved, "where": "", "body": "nit", "url": f"u#{id}"}


class Cache(unittest.TestCase):
    """Every test gets its own cache folder."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        # A watch that ends expires proposals; never the real ones.
        self.settings = Path(tmp.name) / "settings.json"
        env = mock.patch.dict(os.environ, {"XDG_CACHE_HOME": tmp.name, "XDG_RUNTIME_DIR": tmp.name,
                                           "AGENT_HUB_SETTINGS": str(self.settings)})
        env.start()
        self.addCleanup(env.stop)
        self.approvals = Path(tmp.name) / "agent-hub" / "approvals"
        self.base = babysit.pr_base(Forge(), 91)

    def watch(self, forge, *argv):
        """Run main() against the stand-in forge; return its exit code and lines."""
        out = io.StringIO()
        with mock.patch.object(watch_pr, "parse_url", return_value=(forge, 91)), \
                mock.patch.object(watch_pr, "find_remote", return_value="origin"), \
                mock.patch.object(watch_pr, "preflight"), \
                mock.patch.object(watch_pr, "take_lock", return_value=object()), \
                mock.patch.object(watch_pr.time, "sleep"), \
                mock.patch.object(sys, "argv", ["watch_pr.py", URL, *argv]), \
                contextlib.redirect_stdout(out):
            code = watch_pr.main()
        return code, out.getvalue().splitlines()


class Notes(Cache):
    def test_set_updates_and_clears(self):
        path = babysit.notes_path(self.base, "s1")
        babysit.set_notes(path, ["lease_sha=abc", "worktree=/p/wt"])
        self.assertEqual(babysit.set_notes(path, ["lease_sha=def", "clone=/p"]),
                         {"lease_sha": "def", "worktree": "/p/wt", "clone": "/p"})
        self.assertEqual(babysit.set_notes(path, ["worktree="]), {"lease_sha": "def", "clone": "/p"})
        self.assertEqual(babysit.load_notes(path), {"lease_sha": "def", "clone": "/p"})

    def test_rejects_unknown_keys_and_missing_equals(self):
        path = babysit.notes_path(self.base, "s1")
        for bad in ("bogus=1", "lease_sha"):
            with self.assertRaises(ValueError):
                babysit.set_notes(path, [bad])
        self.assertFalse(path.exists())

    def test_a_broken_file_reads_as_nothing_saved(self):
        path = babysit.notes_path(self.base, "s1")
        path.parent.mkdir(parents=True)
        path.write_text("{not json")
        self.assertEqual(babysit.load_notes(path), {})
        path.write_text(json.dumps({"lease_sha": "abc", "other": "x", "clone": 3}))
        self.assertEqual(babysit.load_notes(path), {"lease_sha": "abc"})

    def test_the_watcher_saving_state_leaves_notes_alone(self):
        notes = babysit.notes_path(self.base, "s1")
        babysit.set_notes(notes, ["lease_sha=abc"])
        watch_pr.save_state(watch_pr.session_state(self.base, "s1"), {"comments": set(), "events": set(), "sha": "x"})
        self.assertEqual(babysit.load_notes(notes), {"lease_sha": "abc"})

    def test_notes_and_state_record_the_claude_session_that_wrote_them(self):
        notes, state = babysit.notes_path(self.base, "s1"), watch_pr.session_state(self.base, "s1")
        with mock.patch.dict(os.environ, {"CLAUDE_CODE_SESSION_ID": "claude-1"}):
            babysit.set_notes(notes, ["lease_sha=abc"])
            watch_pr.save_state(state, {"comments": set(), "events": set()})
        self.assertEqual(json.loads(notes.read_text())["claude_session"], "claude-1")
        self.assertEqual(json.loads(state.read_text())["claude_session"], "claude-1")
        self.assertEqual(babysit.load_notes(notes), {"lease_sha": "abc"}, "not a note")
        with mock.patch.dict(os.environ, {"CLAUDE_CODE_SESSION_ID": "claude-2"}):
            watch_pr.save_state(state, watch_pr.load_state(state))
        self.assertEqual(json.loads(state.read_text())["claude_session"], "claude-2", "the last writer")

    def test_a_new_session_removes_the_old_sessions_files(self):
        babysit.set_notes(babysit.notes_path(self.base, "s1"), ["lease_sha=abc"])
        watch_pr.save_state(watch_pr.session_state(self.base, "s1"), {"comments": set(), "events": set()})
        watch_pr.session_state(self.base, "s1")
        self.assertEqual(len(list(self.base.parent.glob("*.json"))), 2, "the same session keeps both")
        watch_pr.session_state(self.base, "s2")
        self.assertEqual(list(self.base.parent.glob("*.json")), [])

    def test_set_on_the_command_line(self):
        env = dict(os.environ)
        run = lambda *a: subprocess.run([sys.executable, str(SCRIPT), URL, *a], capture_output=True, text=True, env=env)
        ok = run("--session", "s1", "--set", "lease_sha=abc", "--set", "clone=/p")
        self.assertEqual((ok.returncode, ok.stdout.strip()), (0, "[saved] lease_sha abc, clone /p"))
        self.assertEqual(run("--set", "lease_sha=abc").returncode, 2, "needs --session")
        self.assertEqual(run("--session", "s1", "--set", "bogus=1").returncode, 2)


class Lock(Cache):
    def test_one_babysitter_per_pr(self):
        held = watch_pr.take_lock(self.base, "s1")
        self.addCleanup(held.close)
        self.assertIsNone(watch_pr.take_lock(self.base, "s2"), "another session is busy")
        held.close()
        again = watch_pr.take_lock(self.base, "s2")
        self.assertIsNotNone(again, "a closed (or dead) holder frees it")
        again.close()

    def holder(self, session, *session_args):
        """A process that holds the PR's lock as a watch_pr.py for `session`
        does, until it is stopped. `session_args` is how its command line
        names the session (--session ID by default)."""
        code = ("import fcntl, json, os, sys, time; f = open(sys.argv[1], 'w'); fcntl.flock(f, fcntl.LOCK_EX); "
                "open(sys.argv[2], 'w').write(json.dumps({'session': os.environ['SESSION'], 'pid': os.getpid()})); "
                "print('ready', flush=True); time.sleep(60)")
        proc = subprocess.Popen([sys.executable, "-c", code, f"{self.base}.lock", str(watch_pr.holder_path(self.base)),
                                 "watch_pr.py", *(session_args or ("--session", session))],
                                stdout=subprocess.PIPE, text=True, env=dict(os.environ, SESSION=session))
        self.addCleanup(proc.stdout.close)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        self.assertEqual(proc.stdout.readline().strip(), "ready")
        return proc

    def test_a_rearm_of_the_same_session_takes_over_from_its_old_watcher(self):
        self.base.parent.mkdir(parents=True, exist_ok=True)
        old = self.holder("s1")
        lock = watch_pr.take_lock(self.base, "s1")
        self.assertIsNotNone(lock)
        self.addCleanup(lock.close)
        self.assertEqual(old.wait(timeout=10), -15, "stopped with SIGTERM")
        self.assertEqual(json.loads(watch_pr.holder_path(self.base).read_text()), {"session": "s1", "pid": os.getpid()})

    def test_a_watcher_started_with_session_equals_id_is_taken_over_too(self):
        self.base.parent.mkdir(parents=True, exist_ok=True)
        old = self.holder("s1", "--session=s1")
        lock = watch_pr.take_lock(self.base, "s1")
        self.assertIsNotNone(lock)
        self.addCleanup(lock.close)
        self.assertEqual(old.wait(timeout=10), -15, "stopped with SIGTERM")

    def test_another_sessions_watcher_is_left_alone(self):
        self.base.parent.mkdir(parents=True, exist_ok=True)
        other = self.holder("s2")
        self.assertIsNone(watch_pr.take_lock(self.base, "s1"))
        self.assertIsNone(other.poll(), "still running")

    def test_a_holder_file_naming_some_other_process_is_never_signalled(self):
        # The holder died and its pid now runs something else that happens to
        # hold the lock: no watch_pr.py for the session on its command line.
        self.base.parent.mkdir(parents=True, exist_ok=True)
        code = ("import fcntl, sys, time; f = open(sys.argv[1], 'w'); fcntl.flock(f, fcntl.LOCK_EX); "
                "print('ready', flush=True); time.sleep(60)")
        proc = subprocess.Popen([sys.executable, "-c", code, f"{self.base}.lock"], stdout=subprocess.PIPE, text=True)
        self.addCleanup(proc.stdout.close)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        self.assertEqual(proc.stdout.readline().strip(), "ready")
        watch_pr.holder_path(self.base).write_text(json.dumps({"session": "s1", "pid": proc.pid}))
        with mock.patch.object(watch_pr, "TAKEOVER_S", 0.5):
            self.assertIsNone(watch_pr.take_lock(self.base, "s1"))
        self.assertIsNone(proc.poll(), "still running")


class WatchLine(Cache):
    def test_resume_reprints_the_saved_facts(self):
        code, lines = self.watch(Forge(snap(state="merged")), "--session", "s1")
        self.assertEqual(code, 0)
        self.assertTrue(lines[0].startswith("[watch] attached "))
        self.assertNotIn("saved:", lines[0])

        babysit.set_notes(babysit.notes_path(self.base, "s1"), ["lease_sha=abc", "worktree=/p/wt", "clone=/p"])
        _, lines = self.watch(Forge(snap(state="merged")), "--session", "s1")
        self.assertTrue(lines[0].startswith("[watch] resumed "))
        self.assertTrue(lines[0].endswith("| saved: lease_sha abc, worktree /p/wt, clone /p, branch feat, remote origin, base main, "
                                        "base_remote origin"), lines[0])

    def test_a_merged_pr_withdraws_its_waiting_proposals(self):
        key = f"{Forge().host}/{Forge().project}#91"
        approvals.save({"id": "p1", "kind": "retry", "status": "pending", "session": "s1", "pr": {"key": key}})
        approvals.save({"id": "p2", "kind": "retry", "status": "pending", "session": "s1", "pr": {"key": f"{key}0"}})
        self.watch(Forge(snap(state="merged")), "--session", "s1")
        self.assertEqual([p["id"] for p in approvals.every()], ["p2"])

    def test_attaching_saves_the_branch_and_remote_for_a_push(self):
        self.watch(Forge(snap(state="merged")), "--session", "s1")
        # The base it merges into too, on the PR repo's remote, so a push
        # lists only the branch's own commits.
        self.assertEqual(babysit.load_notes(babysit.notes_path(self.base, "s1")),
                         {"branch": "feat", "remote": "origin", "base": "main", "base_remote": "origin"})

    def test_once_shows_no_saved_facts_and_saves_nothing(self):
        babysit.set_notes(babysit.notes_path(self.base, "s1"), ["lease_sha=abc"])
        _, lines = self.watch(Forge(snap()), "--once")
        self.assertNotIn("saved:", lines[0])
        self.assertEqual(list(self.base.parent.glob("*.s1.json")), [])


def told(batches):
    """A stand-in for approval_outcomes that hands out `batches` in turn and,
    like the real one, gives each Outcome to `tell`."""
    batches = iter(batches)

    def outcomes(forge, number, session, tell=None):
        batch = next(batches)
        for one in batch:
            if tell:
                tell(one)
        return batch
    return outcomes


class Events(Cache):
    def test_a_rearm_never_repeats_comments(self):
        first = snap(comments=[comment(1), comment(2, author="me"), comment(3, resolved=True)])
        _, lines = self.watch(Forge(first, snap(state="merged", comments=first["comments"])), "--session", "s1")
        self.assertEqual([l.split()[0] for l in lines], ["[watch]", "[settings]", "[comment]", "[merged]"])
        self.assertIn("@rev", lines[2])

        again = snap(state="merged", comments=[comment(1), comment(4)])
        _, lines = self.watch(Forge(again), "--session", "s1")
        self.assertEqual([l for l in lines if l.startswith("[comment]")], ['[comment] @rev: "nit" id=4 u#4'])

    def test_an_approved_push_is_polled_at_once_not_after_the_interval(self):
        said = told([[babysit.Outcome("push p1 (Push 1 commit to feat) approved: pushed", ran=True)]] + [[]] * 100)
        with mock.patch.object(watch_pr, "approval_outcomes", side_effect=said) as outcomes:
            _, lines = self.watch(Forge(snap(sha="a" * 40), snap(sha="b" * 40, state="merged")), "--session", "s1", "--interval", "60")
        self.assertEqual(outcomes.call_count, 1, "no 2 s checks left to sit out")
        self.assertTrue(any(l.startswith("[push]") for l in lines), lines)

    def test_approval_outcomes_come_between_polls(self):
        with mock.patch.object(watch_pr, "approval_outcomes", side_effect=told([[babysit.Outcome("push p1 approved: pushed")]] + [[]] * 100)):
            _, lines = self.watch(Forge(snap(), snap(state="merged")), "--session", "s1", "--interval", "15")
        self.assertIn("[approval] push p1 approved: pushed", lines)
        self.assertLess(lines.index("[approval] push p1 approved: pushed"), len(lines) - 1)

    def test_a_finished_stage_goes_to_the_tray_when_settings_say_so(self):
        self.settings.write_text('{"prBabysit.notifyStage": true}')
        running = {"id": 1, "name": "lint", "group": "build", "job": "lint", "status": "running", "url": "", "waited": 0, "allow_failure": False}
        done = dict(running, status="success")
        later = dict(running, id=2, group="test", job="unit", name="unit")
        with mock.patch.object(watch_pr, "tray_note") as note:
            self.watch(Forge(snap(checks=[running, later]), snap(checks=[done, later]), snap(state="merged")), "--session", "s1")
        note.assert_called_once()
        self.assertIn("build passed", note.call_args[0][0])

    def test_a_moved_head_is_a_push(self):
        _, lines = self.watch(Forge(snap(sha="a" * 40), snap(sha="b" * 40, state="merged")), "--session", "s1")
        self.assertIn("[push] head moved to bbbbbbbb", lines)


class Flaky(Forge):
    """A forge whose snapshots can be errors, raised in turn."""

    def snapshot(self, number):
        s = self.snaps.pop(0)
        if isinstance(s, Exception):
            raise s
        return s


class ErrorAfter(Cache):
    def test_failed_polls_raise_an_error_once_settings_count_is_reached(self):
        self.settings.write_text('{"prBabysit.errorAfter": 2}')
        down = [watch_pr.ApiError("down"), watch_pr.ApiError("down"), watch_pr.ApiError("down")]
        _, lines = self.watch(Flaky(*down, snap(state="merged")), "--session", "s1")
        errors = [l for l in lines if l.startswith("[error]")]
        self.assertEqual(len(errors), 1)
        self.assertIn("failed 2 polls in a row", errors[0])

    def test_fewer_failures_than_the_default_raise_nothing(self):
        _, lines = self.watch(Flaky(watch_pr.ApiError("down"), snap(state="merged")), "--session", "s1")
        self.assertFalse([l for l in lines if l.startswith("[error]")])


class Auth(unittest.TestCase):
    def test_no_token_is_an_auth_error_like_a_refused_one(self):
        for err in ("HTTP 401: Bad credentials",
                    "To get started with GitHub CLI, please run:  gh auth login\n"
                    "Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token."):
            with self.assertRaises(watch_pr.AuthError, msg=err):
                watch_pr.run(["sh", "-c", 'printf "%s\n" "$1" >&2; exit 4', "sh", err])
        with self.assertRaises(watch_pr.ApiError):
            watch_pr.run(["sh", "-c", "echo 'HTTP 422: Unprocessable' >&2; exit 1"])


class Settings(unittest.TestCase):
    """--interval and --stuck-after default to the hub's Settings file."""

    def read(self, text):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            if text is not None:
                path.write_text(text)
            with mock.patch.dict(os.environ, {"AGENT_HUB_SETTINGS": str(path)}):
                return watch_pr.setting("prBabysit.interval", 60, 15, 600)

    def test_a_saved_value_is_the_default(self):
        self.assertEqual(self.read('{"prBabysit.interval": 120}'), 120)

    def test_no_file_or_a_bad_value_keeps_the_built_in_default(self):
        self.assertEqual(self.read(None), 60)
        self.assertEqual(self.read("{ not json"), 60)
        self.assertEqual(self.read("[1, 2]"), 60)
        self.assertEqual(self.read('{"prBabysit.interval": 5}'), 60)
        self.assertEqual(self.read('{"prBabysit.interval": "120"}'), 60)
        self.assertEqual(self.read('{"prBabysit.interval": true}'), 60)
        self.assertEqual(self.read('{"prBabysit.interval": NaN}'), 60)

    def test_a_fraction_reads_as_the_default_as_settings_refuses_it(self):
        # Settings (valid() in ghostty/settings/settings.ts) takes whole numbers only, so the watcher does too.
        self.assertEqual(self.read('{"prBabysit.interval": 60.5}'), 60)
        self.assertEqual(self.read('{"prBabysit.interval": 90.0}'), 90)
        self.assertEqual(self.read('{"prBabysit.interval": 600.5}'), 60)

    def choice(self, key, value, default, allowed):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            path.write_text(json.dumps({key: value}))
            with mock.patch.dict(os.environ, {"AGENT_HUB_SETTINGS": str(path)}):
                return watch_pr.choice(key, default, allowed)

    def test_a_number_is_not_a_bool_or_a_bool_a_number(self):
        # As Node's ===: 0 and 1 are not False and True.
        self.assertIs(self.choice("prBabysit.autoFix", 0, True, (True, False)), True)
        self.assertIs(self.choice("prBabysit.notifyStage", 1, False, (True, False)), False)
        self.assertIs(self.choice("prBabysit.autoFix", False, True, (True, False)), False)
        self.assertEqual(self.choice("x", True, 0, (0, 1)), 0)
        self.assertEqual(self.choice("x", 1.0, 0, (0, 1)), 1.0)


class FractionalSettings(Cache):
    def test_fractions_in_settings_read_as_the_defaults(self):
        self.settings.write_text('{"prBabysit.interval": 30.5, "prBabysit.stuckAfter": 5.5, "prBabysit.errorAfter": 1.5}')
        down = [watch_pr.ApiError("down")] * 5
        code, lines = self.watch(Flaky(*down, snap(state="merged")), "--session", "s1")
        self.assertEqual(code, 0)
        # errorAfter falls back to 5: the first error line comes after five failed polls.
        self.assertEqual([l for l in lines if l.startswith("[error]")],
                         ["[error] API calls failed 5 polls in a row, still retrying: down"])
        self.assertIn("polling every 60s", lines[-3])


if __name__ == "__main__":
    unittest.main()
