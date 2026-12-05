"""agent_hub.files and the notes a babysit session saves: a file written in
place never shows half of itself, two writers never share a temporary file,
and two --set calls at once both land."""

import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "lib" / "py"))
from agent_hub import babysit, files


class WriteAtomic(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def test_it_replaces_the_file_and_leaves_nothing_else(self):
        path = self.dir / "state.json"
        path.write_text("old")
        files.write_atomic(path, "new")
        self.assertEqual(path.read_text(), "new")
        self.assertEqual([p.name for p in self.dir.iterdir()], ["state.json"])

    def test_a_leftover_from_the_old_fixed_name_is_no_obstacle(self):
        # Writers once shared <path>.tmp; one left behind (or another
        # writer's, mid write) must not be the file this write renames.
        path = self.dir / "state.json"
        (self.dir / "state.json.tmp").mkdir()
        files.write_atomic(path, "mine")
        self.assertEqual(path.read_text(), "mine")

    def test_a_failed_write_leaves_no_temporary_file(self):
        path = self.dir / "state.json"
        with mock.patch.object(files.os, "replace", side_effect=OSError("disk full")), \
                self.assertRaises(OSError):
            files.write_atomic(path, "x")
        self.assertEqual(list(self.dir.iterdir()), [])

    def test_its_temporary_file_is_never_a_json_a_reader_lists(self):
        names = []
        real = files.os.replace

        def replace(src, dst):
            names.append(Path(src).name)
            real(src, dst)

        with mock.patch.object(files.os, "replace", side_effect=replace):
            files.write_atomic(self.dir / "1-reply-abc.json", "{}")
            files.write_atomic(self.dir / "1-reply-abc.json", "{}")
        self.assertEqual(len(set(names)), 2, "a new name each time")
        self.assertTrue(all(n.startswith(".") and n.endswith(".tmp") for n in names), names)


class LockHeld(unittest.TestCase):
    def test_it_says_whether_a_lock_is_held_without_taking_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "w.lock"
            self.assertFalse(files.lock_held(path), "no file")
            path.write_text("")
            self.assertFalse(files.lock_held(path), "a file nobody holds")
            held = files.try_lock(path)
            self.addCleanup(held.close)
            self.assertTrue(files.lock_held(path))
            with mock.patch.object(files, "try_lock", side_effect=AssertionError("took the lock")):
                files.lock_held(path)
            held.close()
            self.assertFalse(files.lock_held(path), "let go")
            self.assertTrue(path.exists(), "and never removed")


class TryLock(unittest.TestCase):
    def test_a_link_or_fifo_at_the_lock_is_taken_away_never_opened_through(self):
        with tempfile.TemporaryDirectory() as tmp:
            mine = Path(tmp) / "zshrc"
            mine.write_text("keep me")
            path = Path(tmp) / "w.lock"
            path.symlink_to(mine)
            held = files.try_lock(path)
            self.addCleanup(held.close)
            self.assertEqual(mine.read_text(), "keep me")
            self.assertFalse(path.is_symlink())
            held.close()
            path.unlink()
            os.mkfifo(path)
            held = files.try_lock(path)
            self.addCleanup(held.close)
            self.assertTrue(path.is_file())


class SetNotes(unittest.TestCase):
    def test_two_writers_at_once_both_keep_their_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pr.s1.notes.json"
            go = threading.Barrier(2)

            def write(pairs):
                go.wait()
                for _ in range(30):
                    babysit.set_notes(path, pairs)

            writers = [threading.Thread(target=write, args=(pairs,))
                       for pairs in (["lease_sha=abc", "worktree=/wt"], ["branch=feat", "remote=origin"])]
            for t in writers:
                t.start()
            for t in writers:
                t.join()
            saved = {k: v for k, v in json.loads(path.read_text()).items() if k != "claude_session"}
            self.assertEqual(saved, {"lease_sha": "abc", "worktree": "/wt", "branch": "feat", "remote": "origin"})


if __name__ == "__main__":
    unittest.main()
