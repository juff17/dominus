"""log-watcher's change_markers.py: the log messages it finds in a branch's
diff, run against a throwaway git repo."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/log-watcher/scripts"


sys.path.insert(0, str(Path(__file__).resolve().parent))
from babysit_harness import load as load_script


def load(name):
    return load_script(name, SCRIPTS / f"{name}.py")


def run_script(name, *argv, env=None, cwd=None):
    return subprocess.run([sys.executable, str(SCRIPTS / f"{name}.py"), *argv],
                          capture_output=True, text=True, env=env, cwd=cwd)


change_markers = load("change_markers")


# --- change_markers -----------------------------------------------------------

GIT_ENV = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}

APP = """def pay(order):
    logger.info("starting payment for order")
    return charge(order)
"""


class Fragments(unittest.TestCase):
    def test_keeps_the_longest_fixed_text_around_placeholders(self):
        cases = {
            'logger.info(f"order {order_id} synced to ledger")': "synced to ledger",
            'log.Printf("cache miss for %s, falling back to the database", k)': "falling back to the database",
            "console.error(`upload ${id} rejected by storage backend`)": "rejected by storage backend",
            'Rails.logger.info("user #{id} signed in via sso")': "signed in via sso",
            'warn!("disk usage above {} percent", pct)': "disk usage above",
            "logger.warning('retrying $host\\nnow please wait')": "now please wait",
        }
        for line, want in cases.items():
            self.assertEqual(change_markers.fragment(line), want, line)

    def test_too_short_messages_give_nothing(self):
        self.assertIsNone(change_markers.fragment('logger.info("done")'))
        self.assertIsNone(change_markers.fragment('logger.info(f"{a} {b}: {c}")'))
        self.assertIsNone(change_markers.fragment("logger.info(msg)"))

    def test_log_calls_across_languages_are_recognised(self):
        for line in ('self.logger.info("x")', "logging.error('x')", 'console.log("x")', 'slog.Info("x")',
                     'fmt.Println("x")', 'print("x")', 'info!("x")', 'zap.L().Info("x")', 'puts "x"'):
            self.assertTrue(change_markers.LOG_CALL_RE.search(line), line)
        for line in ('raise ValueError("bad order state")', 'name = "a long plain string"', 'blog.post("x")'):
            self.assertFalse(change_markers.LOG_CALL_RE.search(line), line)

    # Idiomatic Ruby calls the logger without parentheses.
    def test_ruby_log_calls_without_parentheses_are_recognised(self):
        for line in ('Rails.logger.info "user #{id} signed in via sso"', "logger.warn 'cache cold'"):
            self.assertTrue(change_markers.LOG_CALL_RE.search(line), line)
        self.assertEqual(change_markers.fragment('Rails.logger.info "user #{id} signed in via sso"'), "signed in via sso")
        for line in ("logger.level = :debug", "log.debug? and x", "logger.formatter proc"):
            self.assertFalse(change_markers.LOG_CALL_RE.search(line), line)

    # The program prints \" as ", so the marker drops the backslash.
    def test_escaped_quotes_still_match_the_printed_message(self):
        marker, = change_markers.markers([("app.py", 1, r'logger.info("refusing \"admin\" login from outside")')])
        self.assertEqual(marker["text"], 'refusing "admin" login from outside')
        self.assertRegex('WARN refusing "admin" login from outside', marker["regex"])
        marker, = change_markers.markers([("app.py", 1, r"logger.info('backup of C:\\data isn\'t ready yet')")])
        self.assertRegex(r"backup of C:\data isn't ready yet", marker["regex"])


class Repo(unittest.TestCase):
    """A throwaway repo with main, and a branch feat cut from it."""

    def setUp(self):
        env = mock.patch.dict(os.environ, GIT_ENV)
        env.start()
        self.addCleanup(env.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.git("init", "-q", "-b", "main")
        self.write("app.py", APP)
        self.commit("base")
        self.git("checkout", "-q", "-b", "feat")

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.dir), *args], check=True, capture_output=True, text=True).stdout

    def write(self, path, text):
        (self.dir / path).parent.mkdir(parents=True, exist_ok=True)
        (self.dir / path).write_text(text)

    def commit(self, msg):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", msg)

    def markers(self, *argv):
        r = run_script("change_markers", "-C", str(self.dir), *argv)
        self.assertEqual(r.returncode, 0, r.stderr)
        return [json.loads(line) for line in r.stdout.splitlines()]

    def texts(self, *argv):
        return [m["text"] for m in self.markers(*argv)]


class Markers(Repo):
    def test_a_branch_with_no_log_calls_prints_nothing(self):
        self.write("app.py", APP + "\n\ndef refund(order):\n    return 'refunded order totally'\n")
        self.commit("no logs")
        self.assertEqual(self.markers(), [])

    def test_committed_and_uncommitted_log_lines_are_found_with_file_and_line(self):
        self.write("app.py", APP.replace("    return charge(order)",
                                         '    logger.info(f"charging order {order.id} now")\n    return charge(order)'))
        self.commit("log charge")
        self.write("app.py", (self.dir / "app.py").read_text() +
                   '\n\ndef refund(order):\n    logger.error(f"refund failed for {order.id}: gateway down")\n')
        self.write("worker.py", 'print("worker started and polling")\n')
        self.git("add", "worker.py")
        self.assertEqual(self.markers(), [
            {"where": "app.py:3", "text": "charging order", "regex": r"charging\ order"},
            {"where": "app.py:8", "text": "refund failed for", "regex": r"refund\ failed\ for"},
            {"where": "worker.py:1", "text": "worker started and polling", "regex": r"worker\ started\ and\ polling"},
        ])

    def test_the_regex_escapes_specials_and_matches_the_printed_line(self):
        self.write("app.py", APP + 'logger.error(f"payment failed (retry {n}) [card]?")\n')
        marker, = self.markers()
        self.assertEqual(marker["regex"], r"payment\ failed\ \(retry")
        self.assertRegex("ERROR payment failed (retry 3) [card]?", marker["regex"])

    def test_lines_already_on_main_or_added_to_main_later_are_left_out(self):
        self.git("checkout", "-q", "main")
        self.write("later.py", 'logger.info("added on main after the branch")\n')
        self.commit("main moves on")
        self.git("checkout", "-q", "feat")
        self.write("app.py", APP + 'logger.info("only on the feature branch")\n')
        self.commit("feat")
        self.assertEqual(self.texts(), ["only on the feature branch"])
        self.assertEqual(self.texts("--base", "main"), ["only on the feature branch"])

    def test_docs_and_config_files_are_skipped(self):
        self.write("README.md", 'logger.info("documented log message here")\n')
        self.write("deploy/values.yaml", 'cmd: print("configured log message here")\n')
        self.commit("docs")
        self.assertEqual(self.markers(), [])

    def test_the_same_message_twice_is_one_marker(self):
        self.write("a.py", 'logger.info("cache warmed for tenant")\n')
        self.write("b.py", 'logger.info("cache warmed for tenant")\n')
        self.commit("twice")
        self.assertEqual(self.markers(), [{"where": "a.py:1", "text": "cache warmed for tenant",
                                           "regex": r"cache\ warmed\ for\ tenant"}])

    def test_removed_log_lines_are_not_markers(self):
        self.write("app.py", APP.replace('    logger.info("starting payment for order")\n', ""))
        self.commit("drop log")
        self.assertEqual(self.markers(), [])

    def test_no_base_branch_is_an_error(self):
        self.git("branch", "-q", "-m", "main", "trunk")
        r = run_script("change_markers", "-C", str(self.dir))
        self.assertEqual(r.returncode, 1)
        self.assertIn("no base branch found; pass --base", r.stderr)
        self.assertEqual(run_script("change_markers", "-C", str(self.dir), "--base", "trunk").returncode, 0)

    # `git diff <base>` leaves out untracked files, so they are read separately.
    def test_a_new_untracked_file_is_scanned_but_an_ignored_one_is_not(self):
        self.write(".gitignore", "build/\n")
        self.write("build/gen.py", 'logger.info("generated code logs this")\n')
        self.write("pkg/handlers.py", 'x = 1\nlogger.info("webhook received from stripe")\n')
        self.assertEqual(self.markers(), [{"where": "pkg/handlers.py:2", "text": "webhook received from stripe",
                                           "regex": r"webhook\ received\ from\ stripe"}])
        self.assertEqual(self.texts("-C", str(self.dir / "pkg")), ["webhook received from stripe"],
                         "paths stay relative to the repo root from a subdirectory")

    # A log call wrapped over several lines (black's style for long messages)
    # has the call on one line and the string on the next.
    def test_a_log_call_split_over_lines_is_found(self):
        self.write("app.py", APP + 'logger.info(\n    "settlement batch posted to the bank"\n)\n')
        self.assertEqual(self.markers(), [{"where": "app.py:4", "text": "settlement batch posted to the bank",
                                           "regex": r"settlement\ batch\ posted\ to\ the\ bank"}])

    def test_only_the_open_call_is_joined_with_the_lines_after_it(self):
        lines = [("a.py", 1, "logger.info("), ("a.py", 2, '    "first message in the call",'),
                 ("a.py", 3, '    extra={"k": "a much longer string after the message"},'), ("a.py", 4, ")"),
                 ("a.py", 5, "logger.info(msg)"), ("a.py", 6, 'name = "plain string not a log message"'),
                 ("a.py", 9, "logger.info("), ("a.py", 12, '"not the next line so not joined"'),
                 ("a.py", 13, 'logger.info("ok (" + str(n))'), ("a.py", 14, 'name = "is not part of that call"')]
        self.assertEqual([m["text"] for m in change_markers.markers(lines)], ["first message in the call"])

    # The diff parser expects "+++ b/" paths, which diff.mnemonicPrefix
    # ("+++ w/app.py") or diff.noprefix ("+++ app.py") would otherwise change.
    def test_a_users_diff_settings_do_not_hide_changes(self):
        self.write("app.py", APP + 'logger.info("only on the feature branch")\n')
        for setting in ("diff.mnemonicPrefix", "diff.noprefix", "color.diff", "diff.relative"):
            with self.subTest(setting):
                self.git("config", setting, "always" if setting == "color.diff" else "true")
                try:
                    self.assertEqual(self.texts(), ["only on the feature branch"])
                finally:
                    self.git("config", "--unset", setting)


class GitTimeout(unittest.TestCase):
    def test_a_hung_git_stops_the_script_with_a_message(self):
        hung = subprocess.TimeoutExpired(["git"], change_markers.GIT_TIMEOUT)
        with mock.patch.object(change_markers.subprocess, "run", side_effect=hung) as run, \
                self.assertRaisesRegex(SystemExit, r"^change_markers: git timed out after 60s: git rev-parse HEAD$"):
            change_markers.git(".", "rev-parse", "HEAD")
        self.assertEqual(run.call_args.kwargs["timeout"], 60)
        self.assertIs(run.call_args.kwargs["stdin"], subprocess.DEVNULL)


class AddedLines(Repo):
    def test_line_numbers_follow_each_hunk(self):
        self.write("app.py", "a\nb\nc\nd\ne\n")
        self.commit("letters")
        base = self.git("rev-parse", "HEAD").strip()
        self.write("app.py", "a\nB\nc\nd\nX\nY\ne\n")
        self.assertEqual(list(change_markers.added_lines(str(self.dir), base)),
                         [("app.py", 2, "B"), ("app.py", 5, "X"), ("app.py", 6, "Y")])

    def test_deleted_files_add_nothing(self):
        (self.dir / "app.py").unlink()
        base = self.git("rev-parse", "HEAD").strip()
        self.assertEqual(list(change_markers.added_lines(str(self.dir), base)), [])


if __name__ == "__main__":
    unittest.main()
