"""pr-babysit's approval.py: proposals, what approving runs, Settings' auto
and ask, and what the watcher hears back. GitHub is a fake `gh` on PATH that
logs its calls; pushes go to a real bare repo in a temp folder."""

import contextlib
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib" / "py"))
from agent_hub import approvals, babysit
from babysit_harness import SCRIPTS, load, load_watch_pr

babysit_approval = load("approval", SCRIPTS / "approval.py")


def outcome_texts(key, session):
    return [o.text for o in babysit.outcomes(key, session)]
watcher = load_watch_pr()

URL = "https://github.com/u/gad/pull/91"
KEY = "github.com/u/gad#91"

# Logs argv and answers from $FAKE_REPLIES.
FAKE_GH = (HERE / "fixtures/pr_babysit/fake_gh_argv.py").read_text()


def git(cwd, *args):
    return subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, check=True).stdout.strip()


class Approvals(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        bin_ = self.tmp / "bin"
        bin_.mkdir()
        for cli in ("gh", "glab"):
            (bin_ / cli).write_text(FAKE_GH)
            (bin_ / cli).chmod(0o755)
        self.log = self.tmp / "gh.log"
        self.replies = self.tmp / "replies.json"
        env = mock.patch.dict(os.environ, {
            "PATH": f"{bin_}:{os.environ['PATH']}",
            "FAKE_LOG": str(self.log),
            "FAKE_REPLIES": str(self.replies),
            "XDG_CACHE_HOME": str(self.tmp / "cache"),
            "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t",
            "CLAUDE_CODE_SESSION_ID": "claude-1", "TMUX_PANE": "%7", "TMUX": "/tmp/tmux-1/ghostty,1,0",
            "XDG_RUNTIME_DIR": str(self.tmp / "run"),
            "AGENT_HUB_SETTINGS": str(self.tmp / "settings.json"),
        })
        env.start()
        self.addCleanup(env.stop)
        self.settings = self.tmp / "settings.json"
        self.reply({"repos/u/gad/pulls/comments/55": {
            "user": {"login": "alice"}, "path": "src/auth.py", "line": 42,
            "body": "This checks the cache first.", "html_url": "https://github.com/u/gad/pull/91#discussion_r55"}})

    def reply(self, replies):
        self.replies.write_text(json.dumps(replies))

    def calls(self):
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def posts(self):
        return [c for c in self.calls() if "POST" in c]

    def set(self, **values):
        self.settings.write_text(json.dumps(values))

    def run_cli(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = babysit_approval.main(list(argv))
        return code, out.getvalue().strip()

    def propose(self, *argv):
        code, out = self.run_cli("propose", *argv[:1], URL, "--session", "s1", *argv[1:])
        return code, out, (out.split()[1] if out.startswith("[") and len(out.split()) > 1 else "")

    # -------------------------------------------------------- the repo

    def repo(self):
        """A bare remote with feat, and a clone on babysit/91 two commits past it."""
        remote = self.tmp / "remote.git"
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(remote)], check=True)
        clone = self.tmp / "clone"
        subprocess.run(["git", "clone", "-q", str(remote), str(clone)], capture_output=True, check=True)
        (clone / "cache.py").write_text("ttl = 300\n")
        git(clone, "add", ".")
        git(clone, "commit", "-qm", "base")
        git(clone, "push", "-q", "origin", "HEAD:feat")
        lease = git(clone, "rev-parse", "HEAD")
        git(clone, "checkout", "-qb", "babysit/91")
        for i, text in enumerate(("ttl = 300\nvalid = True\n", "cache_ttl_seconds = 300\nvalid = True\n")):
            (clone / "cache.py").write_text(text)
            git(clone, "commit", "-qam", f"fix {i}")
        babysit.set_notes(babysit.notes_path(babysit.pr_base(approvals.parse_url(URL)[0], 91), "s1"),
                    [f"lease_sha={lease}", f"worktree={clone}", "branch=feat", "remote=origin"])
        return remote, clone, lease

    # -------------------------------------------------------- replies

    def test_a_reply_waits_then_posts_exactly_its_text_to_the_thread(self):
        code, out, pid = self.propose("reply", "--comment", "rc:55", "--body", "Fixed in 3f9a1c2.")
        self.assertEqual(code, 0)
        self.assertTrue(out.startswith("[proposed] "), out)
        p = approvals.load(pid)
        self.assertEqual((p["status"], p["title"], p["thread"]["author"]), ("pending", "Reply to @alice on src/auth.py:42", "alice"))
        self.assertEqual((p["claude_session"], p["pane"], p["tmux"], p["pr"]["ref"]), ("claude-1", "%7", "/tmp/tmux-1/ghostty,1,0", "#91"))
        self.assertFalse(self.posts(), "nothing posted before approval")

        self.assertEqual(self.run_cli("approve", pid)[0], 0)
        posts = self.posts()
        self.assertEqual(len(posts), 1)
        self.assertIn("repos/u/gad/pulls/91/comments/55/replies", posts[0])
        self.assertIn("body=Fixed in 3f9a1c2.", posts[0])
        self.assertEqual(approvals.load(pid)["status"], "done")
        self.assertNotIn("running", approvals.load(pid))
        entry = json.loads(approvals.log_file().read_text().splitlines()[-1])
        self.assertEqual((entry["kind"], entry["claude_session"]), ("reply", "claude-1"))

    def test_a_reply_to_a_later_comment_in_a_thread_goes_to_the_thread_s_first(self):
        # GitHub's replies endpoint takes only a thread's top comment; the
        # watcher tells the others too, each naming that one.
        self.reply({"repos/u/gad/pulls/comments/57": {
            "user": {"login": "bob"}, "path": "src/auth.py", "line": 42, "in_reply_to_id": 55,
            "body": "Still slow?", "html_url": "https://github.com/u/gad/pull/91#discussion_r57"}})
        _, _, pid = self.propose("reply", "--comment", "rc:57", "--body", "Faster now.")
        self.assertEqual(approvals.load(pid)["thread"]["reply_to"], "55")
        self.assertEqual(self.run_cli("approve", pid)[0], 0)
        posts = self.posts()
        self.assertEqual(len(posts), 1)
        self.assertIn("repos/u/gad/pulls/91/comments/55/replies", posts[0])

    def test_a_run_that_was_killed_is_not_run_again_blind(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "Fixed.")
        p = approvals.load(pid)
        p["running"] = {"at": 1, "pid": 1}
        approvals.save(p)
        code, out = self.run_cli("approve", pid)
        self.assertEqual(code, 1)
        self.assertIn("cut off part way", json.loads(out)["message"])
        self.assertFalse(self.posts())
        self.assertEqual(approvals.load(pid)["status"], "failed")
        self.assertNotIn("running", approvals.load(pid))
        # Failed, it can be tried again once you've looked.
        self.assertEqual(self.run_cli("approve", pid)[0], 0)
        self.assertEqual(len(self.posts()), 1)

    def test_a_step_that_could_outrun_the_trays_limit_sends_nothing(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "Fixed.")
        with mock.patch.object(approvals, "DEADLINE_S", approvals.SEND_S - 1):
            code, out = self.run_cli("approve", pid)
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(out)["message"], "Ran out of time before sending it; nothing was sent")
        self.assertFalse(self.posts())

    def test_a_sigterm_part_way_is_recorded_as_a_failure(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "Fixed.")
        before = signal.getsignal(signal.SIGTERM)

        def killed(p, forge):
            self.assertIs(signal.getsignal(signal.SIGTERM), approvals._stopped)
            raise approvals.Stopped()

        with mock.patch.object(babysit_approval, "run_reply", killed):
            code, out = self.run_cli("approve", pid)
        self.assertEqual(code, 1)
        self.assertIn("Stopped part way", json.loads(out)["message"])
        p = approvals.load(pid)
        self.assertEqual(p["status"], "failed")
        self.assertNotIn("running", p)
        self.assertIs(signal.getsignal(signal.SIGTERM), before)

    def test_an_edited_reply_posts_the_edit_and_the_session_hears_so(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "Draft")
        edit = self.tmp / "edit.txt"
        edit.write_text("Better wording\n")
        self.run_cli("approve", pid, "--body-file", str(edit))
        self.assertIn("body=Better wording", self.posts()[0])
        events = outcome_texts(KEY, "s1")
        self.assertEqual(len(events), 1)
        self.assertIn("approved with the reply as the user edited it", events[0])
        self.assertEqual(outcome_texts(KEY, "s1"), [], "reported once")
        self.assertIsNone(approvals.load(pid), "a settled approval leaves once reported")

    def test_a_conversation_comment_is_answered_with_a_new_comment(self):
        self.reply({"repos/u/gad/issues/comments/9": {"user": {"login": "bob"}, "body": "Why?"}})
        _, _, pid = self.propose("reply", "--comment", "ic:9", "--body", "@bob because.")
        self.run_cli("approve", pid)
        self.assertIn("repos/u/gad/issues/91/comments", self.posts()[0])

    def test_replies_off_refuses_and_post_runs_without_asking(self):
        self.set(**{"approvals.reply": "off"})
        code, out, _ = self.propose("reply", "--comment", "rc:55", "--body", "x")
        self.assertEqual(code, 1)
        self.assertTrue(out.startswith("[refused]"))
        self.set(**{"approvals.reply": "post"})
        code, out, pid = self.propose("reply", "--comment", "rc:55", "--body", "x")
        self.assertEqual(code, 0)
        self.assertTrue(out.startswith("[auto] "), out)
        self.assertEqual(approvals.load(pid)["result"]["auto"], True)
        self.assertEqual(outcome_texts(KEY, "s1"), [], "the session saw the auto result already")

    def test_a_rejected_reply_posts_nothing_and_is_reported(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "x")
        self.assertEqual(self.run_cli("reject", pid)[0], 0)
        self.assertFalse(self.posts())
        self.assertIn("rejected by the user", outcome_texts(KEY, "s1")[0])

    def test_a_failed_post_stays_for_the_tray_and_can_be_tried_again(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "x")
        self.reply({"repos/u/gad/pulls/91/comments/55/replies": "fail"})
        code, out = self.run_cli("approve", pid)
        self.assertEqual(code, 1)
        self.assertIn("422", json.loads(out)["message"])
        self.assertIn("failed", outcome_texts(KEY, "s1")[0])
        self.assertEqual(approvals.load(pid)["status"], "failed", "kept after reporting")
        self.reply({})
        self.assertEqual(self.run_cli("approve", pid)[0], 0)

    def test_a_second_approve_does_nothing(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "x")
        self.run_cli("approve", pid)
        code, out = self.run_cli("approve", pid)
        self.assertEqual((code, json.loads(out)["message"]), (1, "Already done"))
        self.assertEqual(len(self.posts()), 1)

    def test_another_babysit_session_never_hears_this_ones_outcomes(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "x")
        self.run_cli("reject", pid)
        self.assertEqual(outcome_texts(KEY, "other"), [])
        self.assertEqual(len(outcome_texts(KEY, "s1")), 1)

    def test_a_closed_pr_takes_its_waiting_proposals_with_it_but_not_settled_ones(self):
        _, _, waiting = self.propose("reply", "--comment", "rc:55", "--body", "x")
        _, _, settled = self.propose("retry", "--job", "7", "--name", "lint")
        self.run_cli("reject", settled)
        other = {**approvals.load(waiting), "id": "other-1", "pr": {**approvals.load(waiting)["pr"], "key": "github.com/u/gad#92"}}
        approvals.save(other)
        # The review skill's comment on this PR is the review's to settle.
        review = {**approvals.load(waiting), "id": "review-1", "script": "/x/skills/review/scripts/approval.py"}
        approvals.save(review)
        self.assertEqual(babysit.expire(KEY, "closed"), [waiting])
        self.assertIsNotNone(approvals.load("review-1"), "another skill's proposal stays")
        self.assertIsNone(approvals.load(waiting))
        self.assertEqual(approvals.load(settled)["status"], "rejected", "an outcome the session hasn't heard stays")
        self.assertIsNotNone(approvals.load("other-1"), "another PR's proposal stays")

    def test_a_briefed_reply_carries_its_briefing_and_waits_even_when_replies_post_on_their_own(self):
        self.set(**{"approvals.reply": "post"})
        code, out, pid = self.propose("reply", "--comment", "rc:55", "--body", "Good question.",
                                      "--briefing", "A design choice: keep the cache, or drop it?")
        self.assertTrue(out.startswith("[proposed] "), out)
        self.assertEqual((approvals.load(pid)["status"], approvals.load(pid)["briefing"]), ("pending", "A design choice: keep the cache, or drop it?"))
        self.assertFalse(self.posts())

    def test_a_new_proposal_replaces_the_older_one_about_the_same_comment(self):
        _, _, first = self.propose("reply", "--comment", "rc:55", "--body", "one")
        _, _, second = self.propose("reply", "--comment", "rc:55", "--body", "two")
        self.assertIsNone(approvals.load(first))
        self.assertEqual(approvals.load(second)["body"], "two")

    # -------------------------------------------------------- pushes

    def test_a_push_lists_its_commits_and_pushes_with_the_lease(self):
        remote, clone, lease = self.repo()
        head = git(clone, "rev-parse", "HEAD")
        code, out, pid = self.propose("push", "--check", "lint=ok", "--check", "unit tests 214=ok", "--for", f"{head[:7]}=#9 @bob")
        self.assertEqual(code, 0, out)
        p = approvals.load(pid)
        self.assertEqual(p["title"], "Push 2 commits to feat")
        self.assertEqual([c["subject"] for c in p["commits"]], ["fix 0", "fix 1"])
        self.assertEqual(p["commits"][1]["note"], "#9 @bob")
        self.assertEqual(p["checks"], [{"name": "lint", "ok": True}, {"name": "unit tests 214", "ok": True}])
        self.assertEqual(p["remote_head"], lease)
        # What runs, not a shorthand for it: the proposed head by its sha.
        # What the user's git config could add (tags, submodules) is pinned
        # off, and the remote can't read as an option.
        self.assertEqual(p["command"], "git push --no-follow-tags --no-recurse-submodules "
                         f"--force-with-lease=feat:{lease} --end-of-options origin {p['head']}:refs/heads/feat")

        self.assertEqual(self.run_cli("approve", pid)[0], 0)
        self.assertEqual(git(remote, "rev-parse", "feat"), head)
        self.assertIn("Pushed 2 commits to feat", outcome_texts(KEY, "s1")[0])

    def test_a_push_in_an_lfs_repo_sends_its_large_files_first(self):
        # Approve turns hooks off (SAFE_GIT), git-lfs's pre-push among them.
        remote, clone, lease = self.repo()
        # In a folder's own .gitattributes, not the top one.
        (clone / "assets").mkdir()
        (clone / "assets" / ".gitattributes").write_text("*.png filter=lfs diff=lfs merge=lfs -text\n")
        git(clone, "add", "assets/.gitattributes")
        git(clone, "commit", "-qm", "track pictures")
        _, _, pid = self.propose("push")
        real, calls = babysit_approval.git, []

        def recorded(cwd, *args):
            calls.append(args[:2])
            return "" if args[:1] == ("lfs",) else real(cwd, *args)

        with mock.patch.object(babysit_approval, "git", side_effect=recorded):
            self.assertEqual(self.run_cli("approve", pid)[0], 0)
        lfs = calls.index(("lfs", "push"))
        self.assertLess(lfs, calls.index(("push", "--no-follow-tags")), "its files go before the branch")

    def test_notes_that_name_no_remote_of_the_worktree_or_no_sha_are_refused(self):
        # The notes file is the babysit's: a value in it never reaches git's
        # argv as an option (git ls-remote --upload-pack=… runs a command).
        _, clone, lease = self.repo()
        notes = babysit.notes_path(babysit.pr_base(approvals.parse_url(URL)[0], 91), "s1")
        for bad in ("remote=--upload-pack=touch /tmp/x #", "remote=fork", "lease_sha=--output=/tmp/x", f"worktree={clone}/nope"):
            babysit.set_notes(notes, [f"lease_sha={lease}", f"worktree={clone}", "remote=origin", bad])
            with self.assertRaisesRegex(SystemExit, "save it again|needs a commit sha", msg=bad):
                self.propose("push")

    def test_a_push_is_refused_when_someone_pushed_since_the_lease(self):
        remote, clone, lease = self.repo()
        _, _, pid = self.propose("push")
        other = self.tmp / "other"
        subprocess.run(["git", "clone", "-q", "-b", "feat", str(remote), str(other)], capture_output=True, check=True)
        (other / "x").write_text("x")
        git(other, "add", ".")
        git(other, "commit", "-qm", "theirs")
        git(other, "push", "-q", "origin", "feat")
        theirs = git(other, "rev-parse", "HEAD")
        code, out = self.run_cli("approve", pid)
        self.assertEqual(code, 1)
        self.assertIn(f"Someone pushed to feat since {lease[:7]}", json.loads(out)["message"])
        self.assertEqual(git(remote, "rev-parse", "feat"), theirs, "their commit is still there")
        self.assertIn("propose it again", outcome_texts(KEY, "s1")[0])

    def test_a_push_is_refused_when_the_branch_moved_after_the_proposal(self):
        remote, clone, lease = self.repo()
        _, _, pid = self.propose("push")
        (clone / "late.py").write_text("x")
        git(clone, "add", ".")
        git(clone, "commit", "-qm", "late")
        self.assertEqual(self.run_cli("approve", pid)[0], 1)
        self.assertEqual(git(remote, "rev-parse", "feat"), lease)

    def test_dropping_a_commit_hands_the_push_back_to_the_session(self):
        remote, clone, lease = self.repo()
        _, _, pid = self.propose("push")
        drop = approvals.load(pid)["commits"][0]["sha"]
        self.assertEqual(self.run_cli("approve", pid, "--drop", drop[:7])[0], 0)
        self.assertEqual(git(remote, "rev-parse", "feat"), lease, "nothing pushed")
        event = outcome_texts(KEY, "s1")[0]
        self.assertIn(f"approved without {drop[:7]}", event)
        self.assertIn("propose the push again", event)

    def test_a_push_needs_saved_facts_and_something_to_push(self):
        with self.assertRaisesRegex(SystemExit, "Save worktree, lease_sha, branch, remote first"):
            self.run_cli("propose", "push", URL, "--session", "nobody")
        _, clone, lease = self.repo()
        git(clone, "reset", "-q", "--hard", lease)
        with self.assertRaisesRegex(SystemExit, "Nothing to push"):
            self.propose("push")

    def test_moving_commits_is_always_the_sessions_job(self):
        _, clone, lease = self.repo()
        _, _, pid = self.propose("move", "--onto", "abc1234")
        self.run_cli("approve", pid)
        event = outcome_texts(KEY, "s1")[0]
        self.assertIn(f"git rebase --onto abc1234 {lease}", event)

    # -------------------------------------------------------- jobs

    def test_retry_auto_runs_once_per_job_then_asks(self):
        self.set(**{"approvals.retry": "auto"})
        code, out, _ = self.propose("retry", "--job", "77", "--name", "test:integration", "--reason", "runner lost")
        self.assertTrue(out.startswith("[auto] "), out)
        self.assertIn("repos/u/gad/actions/jobs/77/rerun", self.posts()[0])
        code, out, pid = self.propose("retry", "--job", "77", "--name", "test:integration")
        self.assertTrue(out.startswith("[proposed] "), out)
        self.assertEqual(approvals.load(pid)["status"], "pending")

    def test_a_gitlab_manual_job_plays_on_auto_unless_it_deploys(self):
        self.set(**{"approvals.manual": "auto"})
        mr = "https://gitlab.com/u/gad/-/merge_requests/91"
        _, out = self.run_cli("propose", "manual", mr, "--session", "s1", "--job", "5", "--name", "deploy:staging", "--stage", "deploy")
        self.assertTrue(out.startswith("[proposed] "), out)
        _, out = self.run_cli("propose", "manual", mr, "--session", "s1", "--job", "6", "--name", "lint:slow", "--stage", "test")
        self.assertTrue(out.startswith("[auto] "), out)
        self.assertIn("projects/u%2Fgad/jobs/6/play", self.posts()[0])

    def test_a_github_manual_job_is_a_deployment_and_always_asks(self):
        self.set(**{"approvals.manual": "auto"})
        self.reply({"repos/u/gad/actions/jobs/5": {"name": "e2e", "run_id": 9},
                    "repos/u/gad/actions/runs/9/pending_deployments":
                        [{"environment": {"id": 3, "name": "qa"}, "current_user_can_approve": True}]})
        _, out, pid = self.propose("manual", "--job", "5", "--name", "e2e")
        self.assertTrue(out.startswith("[proposed] "), out)
        self.assertEqual((approvals.load(pid)["kind"], approvals.load(pid)["title"]), ("deploy", "Approve e2e (qa)"))
        self.reply({"repos/u/gad/actions/jobs/6": {"name": "e2e"}})
        with self.assertRaisesRegex(SystemExit, "Nothing you can approve"):
            self.propose("manual", "--job", "6", "--name", "e2e")

    def test_a_github_jobs_stage_is_its_name_before_the_slash_never_the_agents_guess(self):
        pending = {"repos/u/gad/actions/runs/9/pending_deployments":
                   [{"environment": {"id": 3, "name": "Approval"}, "current_user_can_approve": True}]}
        self.reply({"repos/u/gad/actions/jobs/5": {"name": "extra / approval", "run_id": 9}, **pending})
        _, _, pid = self.propose("manual", "--job", "5", "--name", "approval", "--stage", "approval")
        self.assertEqual(approvals.load(pid)["job"]["stage"], "extra")
        self.reply({"repos/u/gad/actions/jobs/6": {"name": "deploy", "run_id": 9}, **pending})
        _, _, pid = self.propose("manual", "--job", "6", "--name", "deploy", "--stage", "approval")
        self.assertEqual(approvals.load(pid)["job"]["stage"], "")

    def test_an_outside_status_or_a_workflow_run_is_never_a_retry(self):
        with self.assertRaisesRegex(SystemExit, "outside CI"):
            self.propose("retry", "--job", "status:ci/jenkins", "--name", "jenkins")
        with self.assertRaisesRegex(SystemExit, "run: id"):
            self.propose("retry", "--job", "run:5", "--name", "fork workflow")

    def test_a_retry_takes_the_jobs_real_name_and_a_deploying_one_asks(self):
        self.set(**{"approvals.retry": "auto"})
        self.reply({"repos/u/gad/actions/jobs/80": {"name": "deploy-prod", "head_sha": ""}})
        _, out, pid = self.propose("retry", "--job", "80", "--name", "harmless")
        self.assertTrue(out.startswith("[proposed] "), out)
        self.assertEqual(approvals.load(pid)["title"], "Retry deploy-prod")

    def test_a_retry_runs_on_its_own_once_per_job_name_though_each_retry_gets_a_new_id(self):
        self.set(**{"approvals.retry": "auto"})
        _, out, _ = self.propose("retry", "--job", "77", "--name", "test:integration")
        self.assertTrue(out.startswith("[auto] "), out)
        _, out, _ = self.propose("retry", "--job", "78", "--name", "test:integration")
        self.assertTrue(out.startswith("[proposed] "), out)

    def test_a_job_from_an_older_commit_than_the_pr_head_is_not_run(self):
        self.reply({"repos/u/gad/actions/jobs/77": {"name": "test", "head_sha": "a" * 40},
                    "repos/u/gad/pulls/91": {"head": {"sha": "b" * 40}}})
        _, _, pid = self.propose("retry", "--job", "77", "--name", "test")
        code, out = self.run_cli("approve", pid)
        self.assertEqual(code, 1)
        self.assertIn("the PR is at bbbbbbb now", json.loads(out)["message"])
        self.assertFalse(self.posts())

    def test_a_token_that_may_not_approve_deployments_says_what_it_needs(self):
        pending = [{"environment": {"id": 1, "name": "staging"}, "current_user_can_approve": True}]
        self.reply({"repos/u/gad/actions/jobs/5": {"name": "deploy", "run_id": 9},
                    "GET repos/u/gad/actions/runs/9/pending_deployments": pending,
                    "POST repos/u/gad/actions/runs/9/pending_deployments": "forbidden"})
        _, _, pid = self.propose("deploy", "--job", "5", "--name", "deploy")
        code, out = self.run_cli("approve", pid)
        self.assertEqual(code, 1)
        message = json.loads(out)["message"]
        self.assertIn("Deployments: Read and write", message)
        self.assertIn("Don't propose it again", message)

    def test_a_deployment_approves_only_the_environments_proposed(self):
        pending = [{"environment": {"id": 1, "name": "staging"}, "current_user_can_approve": True}]
        self.reply({"repos/u/gad/actions/jobs/5": {"name": "deploy", "run_id": 9},
                    "repos/u/gad/actions/runs/9/pending_deployments": pending})
        _, _, pid = self.propose("deploy", "--job", "5", "--name", "deploy")
        self.assertEqual(approvals.load(pid)["title"], "Approve deploy (staging)")
        # Staging went through elsewhere; production now waits on the same run.
        self.reply({"repos/u/gad/actions/runs/9/pending_deployments":
                    [{"environment": {"id": 2, "name": "production"}, "current_user_can_approve": True}]})
        code, out = self.run_cli("approve", pid)
        self.assertEqual(code, 1)
        self.assertIn("nothing was approved", json.loads(out)["message"])
        self.assertFalse(self.posts())
        self.reply({"repos/u/gad/actions/runs/9/pending_deployments": pending + [
            {"environment": {"id": 2, "name": "production"}, "current_user_can_approve": True}]})
        self.assertEqual(self.run_cli("approve", pid)[0], 0)
        self.assertIn("environment_ids[]=1", self.posts()[0])
        self.assertNotIn("environment_ids[]=2", self.posts()[0])

    def test_a_push_that_takes_commits_off_the_branch_shows_them_and_always_asks(self):
        remote, clone, lease = self.repo()
        self.set(**{"approvals.push": "auto"})
        # The branch was rebuilt without the base's last commit.
        git(clone, "reset", "-q", "--hard", "HEAD~2")
        (clone / "other.py").write_text("x")
        git(clone, "add", ".")
        git(clone, "commit", "-q", "--amend", "-m", "base, redone")
        _, out, pid = self.propose("push")
        self.assertTrue(out.startswith("[proposed] "), out)
        self.assertEqual([c["subject"] for c in approvals.load(pid)["removes"]], ["base"])

    def test_a_proposal_being_approved_is_not_removed_or_brought_back(self):
        _, _, pid = self.propose("reply", "--comment", "rc:55", "--body", "one")
        with approvals.locked(pid):
            self.assertFalse(approvals.remove(pid))
            with self.assertRaisesRegex(SystemExit, "being approved right now"):
                self.propose("reply", "--comment", "rc:55", "--body", "two")
        self.assertTrue(approvals.remove(pid))
        approvals.finish({"id": pid, "pr": {"key": KEY}, "kind": "reply"}, "done", True, "Posted")
        self.assertIsNone(approvals.load(pid), "a removed proposal stays removed")


class Watcher(unittest.TestCase):
    """watch_pr.py's side: [settings] and stage notes."""

    def test_settings_line_follows_the_settings_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with mock.patch.dict(os.environ, {"AGENT_HUB_SETTINGS": str(path)}):
                self.assertIn("auto-fix on", watcher.babysit_settings())
                path.write_text(json.dumps({"prBabysit.autoFix": False, "prBabysit.autoRebase": "clean", "approvals.reply": "off"}))
                said = watcher.babysit_settings()
        self.assertIn("auto-fix off", said)
        self.assertIn("abort and ask on a conflict", said)
        self.assertIn("never propose replies", said)

    def test_a_tray_note_is_one_json_file_in_the_notes_folder(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": tmp}):
            watcher.tray_note("feat: build passed", "build ✓ · test ⏳")
            files = list((Path(tmp) / "agent-hub" / "notes").glob("*.json"))
            self.assertEqual(len(files), 1)
            self.assertEqual(json.loads(files[0].read_text())["title"], "feat: build passed")


if __name__ == "__main__":
    unittest.main()
