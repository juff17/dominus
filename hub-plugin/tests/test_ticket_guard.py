"""ticket-guard.py, the PreToolUse hook on the tracker's write tools: in a
session the hub started for a ticket it allows one move and edits that set
only the assignee, and it never blocks a call on its own error."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parents[1] / "hooks/ticket-guard.py"
HANDOFF = """From the hub: Ask through AskUserQuestion.
Ticket: ENG-412 (jira)
Link: https://acme.atlassian.net/browse/ENG-412
Site: https://acme.atlassian.net
Assign to: account 5b10ac8d82e05b22cc7d4ef5 (Jane Doe)
Unassigned: yes
Started column: In Progress (status ids 3, 10001)
Board: Payments, Sprint 42
Folder: ~/projects
My prompt:
/dominus:ticket-work https://acme.atlassian.net/browse/ENG-412"""
MOVE = {"cloudId": "https://acme.atlassian.net", "issueIdOrKey": "ENG-412", "transition": {"id": "21"}}
ASSIGN = {"accountId": "5b10ac8d82e05b22cc7d4ef5"}
COMMENT = {"cloudId": "https://acme.atlassian.net", "issueIdOrKey": "ENG-412", "commentBody": "Tested on abc1234: all pass."}


class Guard(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.logs = self.tmp / "logs"
        self.env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CODE_SESSION_ID"}
        self.env.update(XDG_RUNTIME_DIR=str(self.tmp / "run"), AGENT_HUB_LOG_DIR=str(self.logs))
        self.transcript = self.tmp / "session.jsonl"
        self.start(HANDOFF)

    def start(self, prompt):
        """A transcript as Claude writes it: a meta caveat, then the first prompt."""
        self.transcript.write_text("".join(json.dumps(e) + "\n" for e in [
            {"type": "user", "isMeta": True, "message": {"role": "user", "content": "Caveat: local commands"}},
            {"type": "user", "message": {"role": "user", "content": prompt}},
        ]))

    def result(self, tool_use_id, error):
        entry = {"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": tool_use_id, "is_error": error, "content": "done"}]}}
        with open(self.transcript, "a") as f:
            f.write(json.dumps(entry) + "\n")

    def run_hook(self, stdin):
        r = subprocess.run([str(HOOK)], input=stdin, env=self.env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout) if r.stdout.strip() else None

    def hook(self, tool, tool_input, session="s1", tool_use_id="toolu_1"):
        return self.run_hook(json.dumps({
            "hook_event_name": "PreToolUse", "session_id": session, "transcript_path": str(self.transcript),
            "tool_name": tool, "tool_input": tool_input, "tool_use_id": tool_use_id}))

    def assertDenied(self, out, says):
        self.assertIsNotNone(out)
        decision = out["hookSpecificOutput"]
        self.assertEqual(decision["hookEventName"], "PreToolUse")
        self.assertEqual(decision["permissionDecision"], "deny")
        self.assertIn(says, decision["permissionDecisionReason"])

    def test_other_sessions_are_left_alone(self):
        self.start("fix the flaky tray test")
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE))
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE, tool_use_id="toolu_2"))
        self.assertIsNone(self.hook("mcp__atlassian__editJiraIssue", {"fields": {"summary": "x"}}))

    def test_first_move_allowed_second_denied(self):
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE))
        self.result("toolu_1", error=False)
        out = self.hook("mcp__jira__transitionJiraIssue", {**MOVE, "transition": {"id": "31"}}, tool_use_id="toolu_2")
        self.assertDenied(out, "allows one move")

    def test_the_role_is_the_command_the_prompt_runs_not_one_it_mentions(self):
        # A tester whose instructions mention the reviewer's command is still a tester.
        self.start("/dominus:test https://acme.atlassian.net/browse/ENG-412 --fix\nFrom the hub: unlike /dominus:review, comment once.")
        self.assertIsNone(self.hook("addCommentToJiraIssue", COMMENT), "a tester's one comment")
        self.start("From the hub: Ask first. Unlike /dominus:ticket-work, read only.\n\nMy prompt:\n/dominus:review https://x/pull/1")
        self.assertDenied(self.hook("transitionJiraIssue", MOVE), "review skill only reads")
        self.start("<command-message>dominus:ticket-work</command-message>\n<command-name>/dominus:ticket-work</command-name>")
        self.assertIsNone(self.hook("transitionJiraIssue", MOVE), "typed as a slash command")

    def test_a_call_naming_no_move_is_an_edit_and_the_one_move_may_fill_its_required_fields(self):
        sprint = {"cloudId": "https://acme.atlassian.net", "issueIdOrKey": "ENG-412", "sprintId": 42}
        self.assertDenied(self.hook("transitionJiraIssue", sprint), "also sets sprintId")
        # The fields its transition requires, which the skill asks the user for.
        self.assertIsNone(self.hook("transitionJiraIssue", {**MOVE, "fields": {"resolution": {"name": "Done"}}}), "the move")
        self.assertDenied(self.hook("transitionJiraIssue", MOVE, tool_use_id="toolu_2"), "one move")
        # A transition whose id can't be read is still the one move.
        self.start(HANDOFF)
        odd = {**MOVE, "transition": {"id": 0}}
        self.assertIsNone(self.hook("transitionJiraIssue", odd, session="s9"))
        self.assertDenied(self.hook("transitionJiraIssue", MOVE, session="s9", tool_use_id="toolu_3"), "one move")

    def test_moves_are_counted_per_session(self):
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE))
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE, session="s2", tool_use_id="toolu_2"))

    def test_a_failed_move_does_not_use_up_the_move(self):
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE))
        self.result("toolu_1", error=True)
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE, tool_use_id="toolu_2"))
        self.result("toolu_2", error=False)
        self.assertDenied(self.hook("mcp__atlassian__transitionJiraIssue", MOVE, tool_use_id="toolu_3"), "one move")

    def test_a_move_through_execute_write_counts(self):
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE))
        out = self.hook("mcp__atlassian__executeWrite", {"toolName": "transitionJiraIssue", "arguments": MOVE},
                        tool_use_id="toolu_2")
        self.assertDenied(out, "one move")

    def test_assignee_only_edit_allowed(self):
        for args in ({"cloudId": "acme", "issueIdOrKey": "ENG-412", "fields": {"assignee": ASSIGN}},
                     {"issueIdOrKey": "ENG-412", "assignee": ASSIGN},
                     {"issueIdOrKey": "ENG-412", "fields": json.dumps({"assignee": ASSIGN})}):
            with self.subTest(args=args):
                self.assertIsNone(self.hook("mcp__atlassian__editJiraIssue", args))

    def test_edit_with_other_fields_denied(self):
        for args in ({"issueIdOrKey": "ENG-412", "fields": {"assignee": ASSIGN, "summary": "Retry payouts"}},
                     {"issueIdOrKey": "ENG-412", "summary": "Retry payouts"},
                     {"issueIdOrKey": "ENG-412", "update": {"summary": [{"set": "Retry payouts"}]}}):
            with self.subTest(args=args):
                self.assertDenied(self.hook("mcp__atlassian__editJiraIssue", args), "summary")

    def test_the_atlassian_plugin_is_held_to_the_same_rules(self):
        plugin = "mcp__plugin_atlassian_atlassian__"
        move = {"cloudId": "https://acme.atlassian.net", "issueIdOrKey": "ENG-412", "transitionId": "21"}
        self.assertIsNone(self.hook(plugin + "transitionJiraIssue", move))
        self.result("toolu_1", error=False)
        self.assertDenied(self.hook(plugin + "transitionJiraIssue", move, tool_use_id="toolu_2"), "one move")
        moves = json.loads(next((self.tmp / "run/agent-hub/ticket-guard").glob("s1.json")).read_text())
        self.assertEqual(moves[0]["transition"], "21")
        edit = {"issueIdOrKey": "ENG-412", "fields": {"assignee": ASSIGN}, "actionSource": "model_tool_call"}
        self.assertIsNone(self.hook(plugin + "editJiraIssue", edit))
        extra = {"issueIdOrKey": "ENG-412", "additional_fields": {"Story Points": 8}}
        self.assertDenied(self.hook(plugin + "editJiraIssue", extra), "Story Points")

    def test_an_edit_through_execute_write_inputs_is_checked(self):
        call = {"name": "editJiraIssue", "cloudId": "acme",
                "inputs": {"issueIdOrKey": "ENG-412", "fields": {"summary": "Retry payouts"}}}
        self.assertDenied(self.hook("mcp__plugin_atlassian_atlassian__executeWrite", call), "summary")

    def test_execute_destructive_is_unwrapped_like_execute_write(self):
        plugin = "mcp__plugin_atlassian_atlassian__"
        self.assertIsNone(self.hook(plugin + "transitionJiraIssue", MOVE))
        call = {"name": "transitionJiraIssue", "cloudId": "acme", "inputs": MOVE}
        self.assertDenied(self.hook(plugin + "executeDestructive", call, tool_use_id="toolu_2"), "one move")
        edit = {"name": "editJiraIssue", "cloudId": "acme",
                "inputs": {"issueIdOrKey": "ENG-412", "fields": {"summary": "Retry payouts"}}}
        self.assertDenied(self.hook(plugin + "executeDestructive", edit), "summary")
        comment = {"name": "addOrEditJiraIssueComment", "inputs": {**COMMENT, "commentId": "10042"}}
        self.assertDenied(self.hook(plugin + "executeDestructive", comment), "never edits a comment")

    def test_the_hook_runs_on_both_execute_tools(self):
        hooks = json.loads((HOOK.parent / "hooks.json").read_text())["hooks"]["PreToolUse"]
        matcher = next(e["matcher"] for e in hooks if any("ticket-guard" in h["command"] for h in e["hooks"]))
        for tool in ("executeWrite", "executeDestructive"):
            self.assertRegex(f"mcp__plugin_atlassian_atlassian__{tool}", f"^(?:{matcher})$")

    def test_v2_comment_tool_is_guarded(self):
        self.start("/dominus:review https://acme.atlassian.net/browse/ENG-412 --feedback")
        self.assertDenied(self.hook("mcp__atlassian__addOrEditJiraIssueComment", COMMENT), "doesn't comment")
        self.start("/dominus:test https://acme.atlassian.net/browse/ENG-412 --fix")
        self.assertIsNone(self.hook("mcp__plugin_atlassian_atlassian__addOrEditJiraIssueComment", COMMENT,
                                    session="t1"))
        self.result("toolu_1", error=False)
        out = self.hook("mcp__plugin_atlassian_atlassian__addOrEditJiraIssueComment", COMMENT, session="t1",
                        tool_use_id="toolu_2")
        self.assertDenied(out, "one comment")

    def test_no_session_edits_a_comment_already_there(self):
        for skill in ("ticket-work", "test"):
            with self.subTest(skill=skill):
                self.start(f"/dominus:{skill} https://acme.atlassian.net/browse/ENG-412")
                out = self.hook("mcp__atlassian__addOrEditJiraIssueComment", {**COMMENT, "commentId": "10042"},
                                session=skill)
                self.assertDenied(out, f"The {skill} skill never edits a comment")

    def test_other_tools_pass(self):
        self.assertIsNone(self.hook("mcp__atlassian__executeWrite", {"toolName": "lookupJiraAccountId"}))

    def test_malformed_input_allowed_and_logged(self):
        self.assertIsNone(self.run_hook("{not json"))
        self.assertIn("WARN ticket_guard: check failed", (self.logs / "ticket_guard.log").read_text())

    def test_a_worker_may_comment(self):
        self.assertIsNone(self.hook("mcp__atlassian__addCommentToJiraIssue", COMMENT))

    def test_review_and_test_sessions_never_move_or_edit(self):
        for skill in ("review", "test"):
            with self.subTest(skill=skill):
                self.start(f"/dominus:{skill} https://acme.atlassian.net/browse/ENG-412 --fix\nTicket: ENG-412 (jira)")
                self.assertDenied(self.hook("mcp__atlassian__transitionJiraIssue", MOVE, session=skill), "only reads")
                edit = {"issueIdOrKey": "ENG-412", "fields": {"assignee": ASSIGN}}
                self.assertDenied(self.hook("mcp__atlassian__editJiraIssue", edit, session=skill), "only reads")

    def test_a_review_session_never_comments(self):
        self.start("/dominus:review https://acme.atlassian.net/browse/ENG-412 --feedback")
        self.assertDenied(self.hook("mcp__atlassian__addCommentToJiraIssue", COMMENT), "doesn't comment")

    def test_a_test_session_comments_once(self):
        self.start("/dominus:test https://acme.atlassian.net/browse/ENG-412 --fix")
        self.assertIsNone(self.hook("mcp__atlassian__addCommentToJiraIssue", COMMENT))
        self.result("toolu_1", error=False)
        out = self.hook("mcp__atlassian__addCommentToJiraIssue", COMMENT, tool_use_id="toolu_2")
        self.assertDenied(out, "one comment")

    def test_a_failed_comment_does_not_use_it_up(self):
        self.start("/dominus:test https://acme.atlassian.net/browse/ENG-412 --fix")
        self.assertIsNone(self.hook("mcp__atlassian__addCommentToJiraIssue", COMMENT))
        self.result("toolu_1", error=True)
        self.assertIsNone(self.hook("mcp__atlassian__addCommentToJiraIssue", COMMENT, tool_use_id="toolu_2"))

    def test_missing_transcript_allowed(self):
        self.transcript.unlink()
        self.assertIsNone(self.hook("mcp__atlassian__transitionJiraIssue", MOVE))


if __name__ == "__main__":
    unittest.main()
