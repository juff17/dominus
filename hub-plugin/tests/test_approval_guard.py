"""approval-guard.py, the PreToolUse(Bash) hook: an agent may propose, list,
reject or dismiss with any skill's approval.py, but a command that approves
is denied, so only the user approves, from the tray or Alt+A."""

import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parents[1] / "hooks/approval-guard.py"
_spec = importlib.util.spec_from_file_location("approval_guard", HOOK)
approval_guard = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(approval_guard)
HOOKS_JSON = Path(__file__).resolve().parents[1] / "hooks/hooks.json"
SCRIPT = "${CLAUDE_PLUGIN_ROOT}/skills/pr-babysit/scripts/approval.py"


class Guard(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.logs = Path(tmp.name) / "logs"
        self.env = dict(os.environ, AGENT_HUB_LOG_DIR=str(self.logs))

    def hook(self, command, tool="Bash", tool_input=None):
        payload = {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": tool_input or {"command": command}}
        r = subprocess.run([str(HOOK)], input=json.dumps(payload), env=self.env, capture_output=True, text=True,
                           timeout=30)
        self.assertEqual((r.returncode, r.stderr), (0, ""))
        return json.loads(r.stdout)["hookSpecificOutput"]["permissionDecision"] if r.stdout.strip() else "allow"

    def test_approving_is_denied_from_any_skill_and_however_it_is_run(self):
        for command in (
            f"python3 {SCRIPT} approve 1795-reply-abc",
            "python3 hub-plugin/skills/review/scripts/approval.py approve 1-comment-x --body-file /tmp/b",
            "cd /x && ./approval.py approve 1-jira-y",
            f"python3 {SCRIPT} list; python3 {SCRIPT} approve 2-push-z",
            f"bash -c 'python3 {SCRIPT} approve 3-retry-q'",
            f"python3 '{SCRIPT}' 'approve' 4-x",
        ):
            self.assertEqual(self.hook(command), "deny", command)
        log = (self.logs / "approval_guard.log").read_text()
        self.assertIn("INFO approval_guard: approve denied", log)

    def test_run_as_a_module_or_with_options_before_it_is_still_seen(self):
        scripts = "hub-plugin/skills/pr-babysit/scripts"
        for command in (
            f"cd {scripts} && python3 -m approval approve 123-push-abc",
            f"PYTHONPATH={scripts} python3 -m approval approve 123-push-abc",
            f"python3 -m runpy {scripts}/approval.py approve 1-x",
        ):
            self.assertEqual(self.hook(command), "deny", command)
        self.assertEqual(self.hook(f"cd {scripts} && python3 -m approval list"), "allow")
        # The state folder moved for a run with options before the script.
        self.assertEqual(self.hook(f"XDG_STATE_HOME=/tmp/f python3 -u {SCRIPT} propose push https://x/pull/1 --session s"), "deny")

    def test_paths_to_the_api_or_settings_spelled_any_way_are_seen(self):
        run = os.environ.get("XDG_RUNTIME_DIR") or "/tmp"
        state = os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state")
        for command in (
            f"cat {run}/agent-hub/api.tok?n",
            f"curl --unix-socket {run}/agent-hub/api.so* http://x/v1/health",
            f"cd {run}/agent-hub && cat ./api.t*",
            f"cd {state}/agent-hub && printf x > settings.json",
            f"printf x > {state}/agent-hub//settings.json",
            f"cp mine.json {state}/agent-hub/./setting?.json",
        ):
            self.assertEqual(self.hook(command), "deny", command)
        for command in (
            "rm -f *.json",
            f"ls {state}/agent-hub/",
            f"cat {state}/agent-hub/settings.json",
        ):
            self.assertEqual(self.hook(command), "allow", command)

    def test_everything_else_an_agent_does_with_approvals_goes_through(self):
        for command in (
            f'python3 {SCRIPT} propose reply https://github.com/u/r/pull/1 --session s --comment rc:5 --body "please approve"',
            f"python3 {SCRIPT} list",
            f"python3 {SCRIPT} reject 1-reply-abc",
            f"python3 {SCRIPT} dismiss 1-reply-abc",
            f"python3 {SCRIPT} list | jq '.[] | select(.status == \"approve\")'",
            "git log --grep approve",
            "echo 'approval.py; approve'",
        ):
            self.assertEqual(self.hook(command), "allow", command)

    def test_an_unclosed_quote_still_cannot_slip_an_approve_through(self):
        self.assertEqual(self.hook(f"python3 {SCRIPT} approve 1-x --body-file 'oops"), "deny")
        self.assertEqual(self.hook(f"python3 {SCRIPT} propose reply --body 'oops"), "allow")

    def test_other_tools_and_bad_input_are_left_alone(self):
        self.assertEqual(self.hook(f"python3 {SCRIPT} approve 1-x", tool="Read"), "allow")
        r = subprocess.run([str(HOOK)], input="not json", env=self.env, capture_output=True, text=True, timeout=30)
        self.assertEqual((r.returncode, r.stdout), (0, ""))

    def test_text_that_only_mentions_approve_goes_through(self):
        for command in (
            'grep -rn "approval.py approve" .',
            "grep -rn 'approval.py approve' hub-plugin | head -5",
            'git commit -m "Guard: deny approval.py approve from agents"',
            "git commit -m \"$(cat <<'EOF'\nDeny approval.py approve\n\nIt's the user's call (always).\nEOF\n)\"",
            "git commit -F - <<'EOF'\npython3 approval.py approve 1-x\nEOF",
            'gh pr create --title "Guard" --body "Agents can\'t run approval.py approve any more"',
            "gh pr create --title t --body \"$(cat <<'EOF'\n## Summary\n- `approval.py approve` is denied\nEOF\n)\"",
            "cat <<EOF > notes.md\napproval.py approve is the user's\nEOF",
            'echo "run approval.py approve yourself" && ls',
            "rg -e 'approval\\.py approve' docs/",
            f"python3 {SCRIPT} propose reply https://x/pull/1 --session s --comment rc:1 --body 'see approval.py approve'",
            "python3 -c 'print(\"approve\")'",
            "bash -c 'echo approval.py approve'",
            "echo $((1 << 2)); ls",
            "(( n = 1 << 3 )); echo ok",
            "# approval.py approve\nls",
        ):
            self.assertFalse(approval_guard.runs_approve(command), command)

    def test_approve_is_found_wherever_the_shell_runs_it(self):
        for command in (
            f"AGENT_HUB_DEBUG=1 python3 {SCRIPT} approve 1-x",
            f"env -i PATH=/usr/bin python3 {SCRIPT} approve 1-x",
            f"/usr/bin/env python3 {SCRIPT} approve 1-x",
            f"env -S 'python3 {SCRIPT} approve 1-x'",
            f"python3.12 -u {SCRIPT} approve 1-x",
            f"python -X utf8 -W ignore {SCRIPT} approve 1-x",
            f"sudo -u me {SCRIPT} approve 1-x",
            f"timeout 30 {SCRIPT} approve 1-x",
            f"nohup nice -n 5 {SCRIPT} approve 1-x &",
            f"echo 1-x | xargs -I ID python3 {SCRIPT} approve ID",
            f"ls || {SCRIPT} approve 1-x",
            f"ls\n{SCRIPT} approve 1-x",
            f"( cd /tmp && {SCRIPT} approve 1-x )",
            f"{{ {SCRIPT} approve 1-x; }}",
            f"if true; then {SCRIPT} approve 1-x; fi",
            f"{SCRIPT} approve 1-x 2>&1 >/dev/null",
            f">/dev/null {SCRIPT} approve 1-x",
            f"sh -c '{SCRIPT} approve 1-x'",
            f"bash -lc \"python3 {SCRIPT} approve 1-x\"",
            f"bash -euo pipefail -c '{SCRIPT} approve 1-x'",
            f"bash -c 'bash -c \"{SCRIPT} approve 1-x\"'",
            f"eval {SCRIPT} approve 1-x",
            f"echo `{SCRIPT} approve 1-x`",
            f"echo \"`{SCRIPT} approve 1-x`\"",
            f"echo $({SCRIPT} approve 1-x)",
            f"echo \"result: $({SCRIPT} approve 1-x)\"",
            f"echo ${{X:-$({SCRIPT} approve 1-x)}}",
            f"diff <({SCRIPT} approve 1-x) /dev/null",
            f"echo $(( $({SCRIPT} approve 1-x) + 1 ))",
            f"cat <<EOF\n$({SCRIPT} approve 1-x)\nEOF",
            f"bash <<'EOF'\n{SCRIPT} approve 1-x\nEOF",
            f"bash <<< '{SCRIPT} approve 1-x'",
            f"echo '{SCRIPT} approve 1-x' | bash",
            f"find . -exec python3 {SCRIPT} approve 1-x \\;",
            "python3 -c 'from agent_hub import approvals; approvals.approve(\"1-x\", run)'",
            "python3 -Ic 'import agent_hub.approvals as a; a.approve(\"1-x\", None)'",
            "python3 -c 'import subprocess; subprocess.run([\"approval.py\", \"approve\", \"1-x\"])'",
            "python3 - <<'EOF'\nfrom agent_hub import approvals\napprovals.approve('1-x', None)\nEOF",
        ):
            self.assertTrue(approval_guard.runs_approve(command), command)

    def test_the_api_socket_and_token_are_out_of_reach(self):
        for command in (
            "curl --unix-socket $XDG_RUNTIME_DIR/agent-hub/api.sock -X POST http://x/v1/proposals/1-x/approve",
            "cat /run/user/1000/agent-hub/api.token",
            'TOKEN=$(cat "$XDG_RUNTIME_DIR/agent-hub/api.token")',
            "socat - UNIX-CONNECT:/run/user/1000/agent-hub/api.sock",
            "bash -c 'curl --unix-socket ~/x/agent-hub/api.sock http://x/v1/health'",
            "DOMINUS_API_SOCKET=/tmp/s node client.js",
            "sudo cat /tmp/agent-hub/api.token",
            "echo x >> ~/.local/state/agent-hub/api-tokens.json",
            "cp mine.json $XDG_STATE_HOME/agent-hub/api-tokens.json",
        ):
            self.assertEqual(self.hook(command), "deny", command)
        log = (self.logs / "approval_guard.log").read_text()
        self.assertIn("INFO approval_guard: api use denied", log)

    def test_searching_code_for_the_api_files_goes_through(self):
        for command in (
            "grep -rn api.token ghostty/",
            "rg 'api\\.sock' docs",
            "git grep api.token",
            "ls ghostty/daemon",
            "echo the api",
        ):
            self.assertEqual(self.hook(command), "allow", command)

    def test_settings_that_approve_by_themselves_are_out_of_an_agents_reach(self):
        self.env["AGENT_HUB_SETTINGS"] = "/tmp/elsewhere/settings.json"
        for command in (
            """jq '."approvals.push" = "auto"' ~/.local/state/agent-hub/settings.json > /tmp/s && mv /tmp/s ~/.local/state/agent-hub/settings.json""",
            "echo '{}' > $XDG_STATE_HOME/agent-hub/settings.json",
            """python3 -c 'open("/home/u/.local/state/agent-hub/settings.json", "w")'""",
            "AGENT_HUB_SETTINGS=/tmp/x node set.js",
            # Settings of its own, by moving where approval.py looks.
            f"XDG_STATE_HOME=/tmp/x python3 {SCRIPT} propose push https://github.com/u/r/pull/1 --session s",
            f"export XDG_STATE_HOME=/tmp/x; python3 {SCRIPT} propose push https://github.com/u/r/pull/1 --session s",
            f"env HOME=/tmp/h python3 {SCRIPT} propose push https://github.com/u/r/pull/1 --session s",
        ):
            self.assertEqual(self.hook(command), "deny", command)
        for command in (
            "grep -n approvals ~/.local/state/agent-hub/settings.json",
            "cat ~/.local/state/agent-hub/settings.json",
            "jq . ~/.local/state/agent-hub/settings.json",
            'git commit -m "The guard keeps agents off agent-hub/settings.json"',
            'git commit -m "Guard denies HOME= before approval.py"',
        ):
            self.assertEqual(self.hook(command), "allow", command)
        self.assertEqual(self.hook("sed -i s/ask/auto/ ~/.local/state/agent-hub/settings.json"), "deny")
        # A test file only named like it isn't approval.py.
        self.assertEqual(self.hook("HOME=/tmp/h python3 -m pytest hub-plugin/tests/test_pr_babysit_approval.py"), "allow")
        for tool, field in (("Write", "file_path"), ("Edit", "file_path"), ("MultiEdit", "file_path")):
            self.assertEqual(self.hook("", tool, {field: str(Path.home() / ".local/state/agent-hub/settings.json")}), "deny", tool)
            self.assertEqual(self.hook("", tool, {field: "/tmp/elsewhere/settings.json"}), "deny", f"{tool} at the override")
            self.assertEqual(self.hook("", tool, {field: "/tmp/project/settings.json"}), "allow", f"{tool} of another settings.json")
        self.assertEqual(self.hook("", "Read", {"file_path": "/tmp/elsewhere/settings.json"}), "allow", "reading is fine")
        log = (self.logs / "approval_guard.log").read_text()
        self.assertIn("INFO approval_guard: settings change denied", log)

    def test_the_file_tools_cannot_read_or_write_the_api_token_or_socket(self):
        for tool, field in (("Read", "file_path"), ("Grep", "path"), ("Write", "file_path"), ("Edit", "file_path")):
            self.assertEqual(self.hook("", tool, {field: "/run/user/1000/agent-hub/api.token"}), "deny", tool)
            store = "/home/u/.local/state/agent-hub/api-tokens.json"
            want = "deny" if tool in ("Write", "Edit", "MultiEdit", "NotebookEdit") else "allow"
            self.assertEqual(self.hook("", tool, {field: store}), want, tool)
            self.assertEqual(self.hook("", tool, {field: "/run/user/1000/agent-hub/api.sock"}), "deny", tool)
        self.assertEqual(self.hook("", "Read", {"file_path": "/home/u/projects/dominus/ghostty/core/token.ts"}), "allow")
        self.assertEqual(self.hook("", "Grep", {"pattern": "x"}), "allow", "no path, the working folder")
        # The folder they're in, searched whole.
        runtime = Path(self.env.get("XDG_RUNTIME_DIR") or "/tmp") / "agent-hub"
        self.assertEqual(self.hook("", "Grep", {"pattern": ".", "path": str(runtime)}), "deny")

    def test_it_is_registered_for_bash_and_the_file_tools(self):
        entries = json.loads(HOOKS_JSON.read_text())["hooks"]["PreToolUse"]
        for tool in ("Bash", "Read", "Grep", "Write", "Edit", "MultiEdit", "NotebookEdit"):
            commands = [h["command"] for e in entries if tool in e["matcher"].split("|") for h in e["hooks"]]
            self.assertIn("${CLAUDE_PLUGIN_ROOT}/hooks/approval-guard.py", commands, tool)


if __name__ == "__main__":
    unittest.main()
