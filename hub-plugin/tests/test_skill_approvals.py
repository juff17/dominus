"""review's and test's own approval.py, on agent_hub.approvals: a reviewer's
PR comment posts on its line only once approved, and a tester's Jira comment
is posted by the hub itself, exactly as approved, with its screenshots.
GitHub is a fake `gh` on PATH that logs its calls; Jira is a fake opener."""

import contextlib
import importlib.util
import io
import json
import os
import tempfile
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
SKILLS = HERE.parent / "skills"
FAKE_GH = (HERE / "fixtures/pr_babysit/fake_gh_argv.py").read_text()
URL = "https://github.com/u/gad/pull/91"
GL_URL = "https://gitlab.com/g/gad/-/merge_requests/5"
TICKET = "https://acme.atlassian.net/browse/ENG-412"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


review = load("review_approval", SKILLS / "review/scripts/approval.py")
tester = load("test_approval", SKILLS / "test/scripts/approval.py")
worker = load("work_approval", SKILLS / "ticket-work/scripts/approval.py")
approvals = review.approvals
jira = tester.jira


class Store(unittest.TestCase):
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
        env = mock.patch.dict(os.environ, {"PATH": f"{bin_}:{os.environ['PATH']}", "FAKE_LOG": str(self.log),
                                           "FAKE_REPLIES": str(self.replies), "CLAUDE_CODE_SESSION_ID": "claude-1",
                                           "XDG_RUNTIME_DIR": str(self.tmp / "run")})
        env.start()
        self.addCleanup(env.stop)

    def reply(self, replies):
        self.replies.write_text(json.dumps(replies))

    def posts(self):
        if not self.log.exists():
            return []
        return [c for c in (json.loads(line) for line in self.log.read_text().splitlines()) if "POST" in c]

    def cli(self, script, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = script.main(list(argv))
        return code, out.getvalue().strip()


class ReviewComments(Store):
    def test_a_comment_waits_then_posts_on_its_line_at_the_head_it_was_read_on(self):
        self.reply({"repos/u/gad/pulls/91": {"head": {"sha": "abc1234def"}}})
        code, out = self.cli(review, "propose", "comment", URL, "--session", "review-91", "--path", "src/auth.py",
                             "--line", "42", "--body", "[nit] Use `Car.Ferrari`.")
        self.assertEqual(code, 0, out)
        self.assertTrue(out.startswith("[proposed] "), out)
        pid = out.split()[1]
        p = approvals.load(pid)
        self.assertEqual((p["title"], p["comment"]), ("Comment on src/auth.py:42", {"path": "src/auth.py", "line": 42, "side": "RIGHT", "sha": "abc1234def"}))
        self.assertEqual(p["script"], str((SKILLS / "review/scripts/approval.py").resolve()), "the tray runs review's own script")
        self.assertFalse(self.posts(), "nothing posted before approval")
        edit = self.tmp / "edit.txt"
        edit.write_text("[nit] `Car.Ferrari`, not `'ferrari'`.\n")
        self.assertEqual(self.cli(review, "approve", pid, "--body-file", str(edit))[0], 0)
        post = self.posts()[0]
        self.assertIn("repos/u/gad/pulls/91/comments", post)
        for field in ("commit_id=abc1234def", "path=src/auth.py", "side=RIGHT", "line=42", "body=[nit] `Car.Ferrari`, not `'ferrari'`."):
            self.assertIn(field, post)
        self.assertEqual(approvals.load(pid)["status"], "done")

    def test_a_gitlab_comment_posts_on_the_diff_it_was_read_on_not_the_newest(self):
        mr = "projects/g%2Fgad/merge_requests/5"
        read = {"base_sha": "b1", "start_sha": "s1", "head_sha": "h1"}
        self.reply({mr: {"sha": "h1", "diff_refs": read}})
        _, out = self.cli(review, "propose", "comment", GL_URL, "--session", "r", "--path", "a.py", "--line", "7",
                          "--body", "Off by one?")
        pid = out.split()[1]
        self.assertEqual(approvals.load(pid)["comment"]["refs"], read)
        # The author pushes before the user approves.
        self.reply({mr: {"sha": "h2", "diff_refs": {"base_sha": "b1", "start_sha": "s1", "head_sha": "h2"}}})
        self.assertEqual(self.cli(review, "approve", pid)[0], 0)
        post = self.posts()[0]
        for field in ("position[base_sha]=b1", "position[start_sha]=s1", "position[head_sha]=h1", "position[new_line]=7"):
            self.assertIn(field, post)

    def test_a_gitlab_comment_on_a_kept_line_names_both_its_lines_and_a_renamed_files_old_path(self):
        mr = "projects/g%2Fgad/merge_requests/5"
        read = {"base_sha": "b1", "start_sha": "s1", "head_sha": "h1"}
        diff = "@@ -10,4 +12,5 @@ def f():\n ctx = 1\n-old = 2\n+new = 2\n+more = 3\n keep = 4\n"
        self.reply({mr: {"sha": "h1", "diff_refs": read},
                    f"{mr}/diffs?per_page=100&page=1": [{"old_path": "old.py", "new_path": "a.py", "diff": diff}]})
        _, out = self.cli(review, "propose", "comment", GL_URL, "--session", "r", "--path", "a.py", "--line", "15",
                          "--body", "Why keep this?")
        pid = out.split()[1]
        self.assertEqual(approvals.load(pid)["comment"]["lines"], [12, 15], "keep = 4: old line 12, new line 15")
        self.assertEqual(self.cli(review, "approve", pid)[0], 0)
        post = self.posts()[0]
        for field in ("position[old_path]=old.py", "position[new_path]=a.py", "position[old_line]=12", "position[new_line]=15"):
            self.assertIn(field, post)
        # No /diffs (a GitLab before 15.7): proposed as before, on the line alone.
        self.reply({mr: {"sha": "h1", "diff_refs": read}, f"{mr}/diffs?per_page=100&page=1": "fail"})
        _, out = self.cli(review, "propose", "comment", GL_URL, "--session", "r2", "--path", "a.py", "--line", "15",
                          "--body", "Still fine?")
        self.assertTrue(out.startswith("[proposed] "), out)
        self.assertNotIn("lines", approvals.load(out.split()[1])["comment"])
        # An added line is on the new side alone.
        self.assertIsNone(review.kept_line(diff, 13, "RIGHT"))
        self.assertEqual(review.kept_line(diff, 10, "LEFT"), [10, 12])

    def test_two_comments_on_one_line_are_two_proposals(self):
        self.reply({"repos/u/gad/pulls/91": {"head": {"sha": "abc"}}})
        propose = lambda body: self.cli(review, "propose", "comment", URL, "--session", "r", "--path", "a.py",
                                        "--line", "3", "--body", body)[1].split()[1]
        first, second, again = propose("Name this."), propose("And test it."), propose("Name this.")
        self.assertEqual(sorted(p["id"] for p in approvals.every()), sorted([second, again]),
                         "the same comment again replaces the first, another one doesn't")
        self.assertNotIn(first, [p["id"] for p in approvals.every()])

    def test_a_rejected_comment_posts_nothing(self):
        self.reply({"repos/u/gad/pulls/91": {"head": {"sha": "abc"}}})
        _, out = self.cli(review, "propose", "comment", URL, "--session", "r", "--path", "a.py", "--line", "1", "--body", "x")
        self.assertEqual(self.cli(review, "reject", out.split()[1])[0], 0)
        self.assertFalse(self.posts())

    def test_a_comment_needs_its_place(self):
        with self.assertRaises(SystemExit):
            self.cli(review, "propose", "comment", URL, "--session", "r", "--path", "src/auth.py", "--body", "x")
        with self.assertRaises(SystemExit):
            self.cli(review, "propose", "comment", URL, "--session", "r", "--path", "a.py", "--line", "3", "--side", "UP", "--body", "x")
        with self.assertRaises(SystemExit):
            self.cli(review, "propose", "push", URL, "--session", "r")


PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32


class FakeJira:
    """The opener agent_hub.jira calls through: records each request and answers by path."""

    def __init__(self, answers=None):
        self.calls = []
        self.answers = answers or {}

    def __call__(self, req, timeout=None):
        url = req.full_url
        self.calls.append({"method": req.get_method(), "url": url, "headers": dict(req.header_items()),
                           "data": req.data})
        path = urllib.parse.urlsplit(url).path
        answer = self.answers.get(path, {})
        if isinstance(answer, int):
            raise urllib.error.HTTPError(url, answer, "no", {}, None)
        return contextlib.closing(io.BytesIO(json.dumps(answer).encode()))

    def paths(self):
        return [(c["method"], urllib.parse.urlsplit(c["url"]).path) for c in self.calls]


class JiraComment(Store):
    def setUp(self):
        super().setUp()
        self.env = self.tmp / ".env"
        self.env.write_text("JIRA_SITE=https://acme.atlassian.net\nJIRA_EMAIL=me@example.com\n"
                            "JIRA_API_TOKEN='not-a-real-token'  # fake\nJIRA_TOKEN_KIND=classic\n")
        env = mock.patch.dict(os.environ, {"DOMINUS_ENV_FILE": str(self.env), "XDG_STATE_HOME": str(self.tmp / "state")})
        env.start()
        self.addCleanup(env.stop)
        # Nothing here ever reaches a real Jira: a test that forgot its fake fails.
        def offline(req, timeout=None):
            raise AssertionError(f"a real request: {req.full_url}")
        net = mock.patch.object(jira._OPENER, "open", offline)
        net.start()
        self.addCleanup(net.stop)
        # Screenshots come from a test run's folder.
        self.runs = self.tmp / "state" / "agent-hub" / "runs" / "ENG-412" / "test-1"
        self.runs.mkdir(parents=True)
        self.shot = self.runs / "01-upload.png"
        self.shot.write_bytes(PNG)

    def jira(self, answers=None):
        fake = FakeJira({"/rest/api/2/issue/ENG-412/comment": {"id": "10001"}, **(answers or {})})
        patch = mock.patch.object(jira._OPENER, "open", fake)
        patch.start()
        self.addCleanup(patch.stop)
        return fake

    def propose(self, body="Tested on 3f9a1c2: 12/12 pass.", *images):
        code, out = self.cli(tester, "propose", "jira", TICKET, "--session", "test-ENG-412", "--body", body,
                             *[a for i in images for a in ("--image", str(i))])
        self.assertEqual(code, 0, out)
        return out.split()[1]

    def test_approving_posts_the_approved_text_and_its_screenshots_itself(self):
        fake = self.jira()
        pid = self.propose("Tested on 3f9a1c2: 12/12 pass.", self.shot)
        p = approvals.load(pid)
        self.assertEqual((p["title"], p["images"], p["pr"]["key"]), ("Comment on ENG-412 with 1 screenshot", [str(self.shot)], "jira:ENG-412"))
        self.assertEqual(fake.calls, [], "nothing goes to Jira until it's approved")
        edit = self.tmp / "edit.txt"
        edit.write_text("Tested on **3f9a1c2**: all 12 cases pass.\n\n![The upload page](01-upload.png)\n")
        code, out = self.cli(tester, "approve", pid, "--body-file", str(edit))
        self.assertEqual(code, 0, out)
        self.assertEqual(fake.paths(), [("GET", "/rest/api/2/issue/ENG-412"), ("POST", "/rest/api/2/issue/ENG-412/attachments"),
                                        ("POST", "/rest/api/2/issue/ENG-412/comment")])
        upload, posted = fake.calls[1], fake.calls[2]
        self.assertEqual(upload["headers"].get("X-atlassian-token"), "no-check")
        self.assertIn(b'filename="01-upload.png"', upload["data"])
        self.assertIn(PNG, upload["data"])
        self.assertEqual(json.loads(posted["data"]), {"body": "Tested on *3f9a1c2*: all 12 cases pass.\n\n!01-upload.png|thumbnail! _The upload page_"})
        self.assertTrue(posted["headers"]["Authorization"].startswith("Basic "))
        p = approvals.load(pid)
        self.assertEqual((p["status"], p["result"]["url"]), ("done", "https://acme.atlassian.net/browse/ENG-412?focusedCommentId=10001"))

    def test_a_redirect_fails_rather_than_carry_the_token_elsewhere(self):
        def redirected(req, timeout=None):
            raise urllib.error.HTTPError(req.full_url, 302, "Found", {"Location": "http://sso.example/login"}, None)
        patch = mock.patch.object(jira._OPENER, "open", redirected)
        patch.start()
        self.addCleanup(patch.stop)
        pid = self.propose()
        self.cli(tester, "approve", pid)
        self.assertEqual(approvals.load(pid)["result"]["message"], "HTTP 302 on /rest/api/2/issue/ENG-412/comment")
        self.assertTrue(any(isinstance(h, jira._NoRedirect) for h in jira._OPENER.handlers), "redirects are refused")
        req = urllib.request.Request("https://acme.atlassian.net/x")
        self.assertIsNone(jira._NoRedirect().redirect_request(req, None, 302, "Found", {}, "http://sso.example/"))

    def test_the_environment_wins_over_env_as_tickets_has_it(self):
        with mock.patch.dict(os.environ, {"JIRA_SITE": "https://other.atlassian.net"}):
            self.assertEqual(jira.config()["site"], "https://other.atlassian.net")
        self.env.unlink()
        with mock.patch.dict(os.environ, {"JIRA_SITE": "https://x.atlassian.net", "JIRA_EMAIL": "me@example.com",
                                          "JIRA_API_TOKEN": "fake"}):
            self.assertEqual(jira.config()["email"], "me@example.com", "no .env needed")

    def test_two_sessions_comments_on_one_ticket_both_wait(self):
        self.propose("Evidence.")
        code, out = self.cli(worker, "propose", "jira", TICKET, "--session", "work-ENG-412", "--body", "Blocked.")
        self.assertEqual(code, 0, out)
        self.assertEqual(sorted(p["body"] for p in approvals.every()), ["Blocked.", "Evidence."])

    def test_a_scoped_token_goes_through_the_gateway(self):
        self.env.write_text("JIRA_SITE=acme.atlassian.net\nJIRA_EMAIL=me@example.com\nJIRA_API_TOKEN=fake\n")
        fake = self.jira({"/_edge/tenant_info": {"cloudId": "c-123"}, "/ex/jira/c-123/rest/api/2/issue/ENG-412/comment": {"id": "7"}})
        code, out = self.cli(tester, "approve", self.propose())
        self.assertEqual(code, 0, out)
        self.assertEqual([c["url"] for c in fake.calls], ["https://acme.atlassian.net/_edge/tenant_info",
                                                          "https://api.atlassian.com/ex/jira/c-123/rest/api/2/issue/ENG-412/comment"])
        self.assertNotIn("Authorization", fake.calls[0]["headers"], "tenant_info is asked without the token")

    def test_a_refused_token_says_which_scopes_and_leaves_it_to_try_again(self):
        self.jira({"/rest/api/2/issue/ENG-412/comment": 403})
        pid = self.propose()
        self.cli(tester, "approve", pid)
        p = approvals.load(pid)
        self.assertEqual(p["status"], "failed")
        self.assertIn("write:comment:jira", p["result"]["message"])
        self.assertNotIn("not-a-real-token", json.dumps(p))

    def test_a_screenshot_already_attached_by_a_failed_try_is_not_sent_again(self):
        fake = self.jira({"/rest/api/2/issue/ENG-412": {"fields": {"attachment": [{"filename": "01-upload.png", "size": len(PNG)}]}}})
        code, out = self.cli(tester, "approve", self.propose("Done.", self.shot))
        self.assertEqual(code, 0, out)
        self.assertNotIn(("POST", "/rest/api/2/issue/ENG-412/attachments"), fake.paths())
        self.assertEqual(json.loads(fake.calls[-1]["data"]), {"body": "Done.\n\n!01-upload.png|thumbnail!"},
                         "one the text doesn't place goes at the end")

    def test_only_pictures_go_up_and_only_to_the_hubs_own_site(self):
        elsewhere = self.tmp / "passport.png"
        elsewhere.write_bytes(PNG)
        with self.assertRaises(SystemExit):
            self.propose("x", elsewhere)
        key = self.runs / "id_ed25519"
        key.write_text("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5 a key of yours, as text")
        with self.assertRaises(SystemExit):
            self.propose("x", key)
        fake = self.jira()
        pid = self.propose("x", self.shot)
        p = approvals.load(pid)
        p["images"] = [str(key)]
        approvals.save(p)
        self.cli(tester, "approve", pid)
        self.assertEqual(approvals.load(pid)["status"], "failed")
        self.assertIn("Not a picture", approvals.load(pid)["result"]["message"])
        # A picture named in the file after it was proposed, from outside a run.
        p = approvals.load(pid)
        p["images"], p["status"] = [str(elsewhere)], "pending"
        approvals.save(p)
        self.cli(tester, "approve", pid)
        self.assertIn("Not in a test run's folder", approvals.load(pid)["result"]["message"])
        p = approvals.load(pid)
        p["images"], p["status"], p["pr"]["url"] = [], "pending", "https://evil.example/browse/ENG-412"
        approvals.save(p)
        self.cli(tester, "approve", pid)
        self.assertIn("isn't on the hub's Jira site", approvals.load(pid)["result"]["message"])
        self.assertEqual(fake.calls, [])

    def test_a_ticket_worker_proposes_a_comment_the_same_way_under_its_own_script(self):
        fake = self.jira()
        code, out = self.cli(worker, "propose", "jira", TICKET, "--session", "work-ENG-412", "--body", "Blocked on ENG-9.")
        self.assertEqual(code, 0, out)
        pid = out.split()[1]
        self.assertEqual(approvals.load(pid)["script"], str((SKILLS / "ticket-work/scripts/approval.py").resolve()))
        self.assertEqual(self.cli(worker, "approve", pid)[0], 0)
        self.assertEqual(json.loads(fake.calls[-1]["data"]), {"body": "Blocked on ENG-9."})

    def test_it_needs_a_ticket_and_its_screenshots(self):
        with self.assertRaises(SystemExit):
            self.cli(tester, "propose", "jira", URL, "--session", "t", "--body", "x")
        with self.assertRaises(SystemExit):
            self.cli(tester, "propose", "jira", TICKET, "--session", "t", "--body", "x", "--image", str(self.tmp / "gone.png"))


class JiraWiki(unittest.TestCase):
    def test_markdown_becomes_wiki_markup(self):
        md = ("## Result\nTested **all** of it on `main`, see [the run](https://ci.example/1).\n"
              "- one\n  - nested *note*\n1. first\n```python\nx = **1**\n```\n"
              "![Login](shots/02-login.png)")
        out = jira.wiki(md, {"shots/02-login.png": "02-login.png", "/tmp/03-more.png": "03-more.png"})
        self.assertEqual(out.split("\n"), [
            "h2. Result", "Tested *all* of it on {{main}}, see [the run|https://ci.example/1].",
            "* one", "** nested _note_", "# first", "{code:python}", "x = **1**", "{code}",
            "!02-login.png|thumbnail! _Login_", "", "!03-more.png|thumbnail!",
        ])

    def test_plain_text_is_not_read_as_markup(self):
        out = jira.wiki('returned {"ok": true} - [x] done, ***both***, a|b, [run](https://x/1)', {})
        self.assertEqual(out, 'returned \\{"ok": true\\} - \\[x\\] done, *_both_*, a\\|b, [run|https://x/1]')

    def test_tables_links_in_bold_and_markdown_escapes_come_out_as_jira_has_them(self):
        md = ("| Case | Result |\n|---|:---:|\n| login | **pass** |\n"
              "**Fixed in [PR 12](https://x/12)**\n"
              "a \\| b, \\[not a link\\], \\*not bold\\*\n"
              "![gone](elsewhere.png)")
        self.assertEqual(jira.wiki(md, {}).split("\n"), [
            "||Case||Result||", "|login|*pass*|",
            "*Fixed in [PR 12|https://x/12]*",
            "a \\| b, \\[not a link\\], \\*not bold\\*",
            "!\\[gone\\](elsewhere.png)",
        ])

    def test_report_shaped_markdown_comes_out_whole(self):
        md = ("- **`npm test`**: 42 passed\n"
              "[test\\_login\\_flow](https://ci/run/42)\n"
              "| a |  | c |\n|-|-|-|\n| 1 |  | 3 |\n"
              "\\# 12 fixed")
        self.assertEqual(jira.wiki(md, {}).split("\n"), [
            "* *{{npm test}}*: 42 passed",
            "[test\\_login\\_flow|https://ci/run/42]",
            "||a|| ||c||", "|1| |3|",
            "\\# 12 fixed",
        ])

    def test_a_row_of_dashes_further_down_a_table_is_a_row(self):
        self.assertEqual(jira.wiki("| case | result |\n|---|---|\n| a | pass |\n| - | - |", {}).split("\n"),
                         ["||case||result||", "|a|pass|", "|-|-|"])

    def test_screenshots_with_one_name_are_told_apart(self):
        self.assertEqual(list(jira.names(["/a/screens/01.png", "/a/terminal/01.png"]).values()), ["01.png", "01-2.png"])

    def test_env_values_read_as_tickets_reads_them(self):
        self.assertEqual(jira.parse_env("export A=1\nB='two # three'\nC=four # note\n# D=5\n"), {"A": "1", "B": "two # three", "C": "four"})


if __name__ == "__main__":
    unittest.main()
