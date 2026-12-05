#!/usr/bin/env python3
"""Approvals for review: each comment the reviewer drafts on someone else's
PR is posted, on its line, only once the user approves it in the Alt+A popup
or the Agents tray, edited or as it is. It always asks.

  approval.py propose comment <pr-url> --session S --path FILE --line N [--side RIGHT|LEFT] --body TEXT
  approval.py approve <id> [--body-file FILE]
  approval.py reject <id>
  approval.py dismiss <id>
  approval.py list

The store, the locking, the time limit and the command line are
agent_hub.approvals', shared with pr-babysit's and test's approval.py.
"""

import hashlib
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "lib" / "py"))
from agent_hub import approvals
from agent_hub import forge as hub_forge

KINDS = ("comment",)


def build(args):
    if not args.path or not args.line or args.body is None:
        raise SystemExit("A comment needs --path, --line and --body")
    if args.line < 1:
        raise SystemExit("--line is a line number in the file, from 1")
    side = (args.side or "RIGHT").upper()
    if side not in ("RIGHT", "LEFT"):
        raise SystemExit("--side is RIGHT (the new file) or LEFT (the old one)")
    pr = approvals.pr_info(args.url)
    p = approvals.new(args.kind, args.session, pr, Path(__file__).resolve())
    forge, number = approvals.parse_url(args.url)
    p["comment"] = {"path": args.path, "line": args.line, "side": side, **pinned(forge, number)}
    if not isinstance(forge, hub_forge.GitHub):
        p["comment"].update(gitlab_place(forge, number, args.path, args.line, side))
    p["body"] = args.body
    p["title"] = f"Comment on {args.path}:{args.line}"
    # Two different comments on one line are two proposals; the same one
    # proposed again replaces the first.
    digest = hashlib.sha256(args.body.encode()).hexdigest()[:12]
    p["key"] = f"comment:{side}:{args.path}:{args.line}:{digest}"
    p["where"] = f"{pr['repo']} {pr['ref']}"
    return p


def pinned(forge, number):
    """The diff the reviewer read, so the comment lands on the line it was
    written about however the PR moves on: GitHub's head commit, or GitLab's
    diff refs, which name that version of the MR's diff."""
    if isinstance(forge, hub_forge.GitHub):
        return {"sha": approvals.head_now(forge, number)}
    refs = forge.api(f"{forge.proj()}/merge_requests/{number}").get("diff_refs") or {}
    if not all(refs.get(k) for k in ("base_sha", "start_sha", "head_sha")):
        raise SystemExit("GitLab gave no diff refs for the MR; try again once its diff is ready")
    return {"sha": refs["head_sha"], "refs": {k: refs[k] for k in ("base_sha", "start_sha", "head_sha")}}


HUNK = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")


def gitlab_place(forge, number, path, line, side):
    """Where GitLab places the comment in the MR's diff: the file's old and
    new paths (a renamed file's differ), and both lines for one the change
    kept, without which GitLab refuses it ("line_code can't be blank").
    Nothing more when the file or line isn't in the diff: the post says why."""
    for page in range(1, 11):
        try:
            files = forge.api(f"{forge.proj()}/merge_requests/{number}/diffs?per_page=100&page={page}")
        except (hub_forge.ApiError, hub_forge.AuthError) as e:
            # A GitLab before 15.7 has no /diffs, or it failed this once: the
            # comment goes as it would have, on the line alone.
            approvals.LOGGER.warning("mr diff not read", url=f"{forge.proj()}/merge_requests/{number}", err=e)
            return {}
        if not isinstance(files, list):
            return {}
        for f in files:
            if not isinstance(f, dict) or (f.get("new_path") if side == "RIGHT" else f.get("old_path")) != path:
                continue
            kept = kept_line(str(f.get("diff") or ""), line, side)
            return {"old_path": f.get("old_path") or path, "new_path": f.get("new_path") or path,
                    **({"lines": kept} if kept else {})}
        if len(files) < 100:
            return {}
    return {}


def kept_line(diff, line, side):
    """[old, new] for a line the change kept, from one file's unified diff;
    None for one it added or removed, or one outside it."""
    old = new = 0
    for text in diff.splitlines():
        m = HUNK.match(text)
        if m:
            old, new = int(m.group(1)), int(m.group(2))
            continue
        if not (old or new) or text.startswith("\\"):
            continue
        if text.startswith("+"):
            new += 1
        elif text.startswith("-"):
            old += 1
        else:
            if (new if side == "RIGHT" else old) == line:
                return [old, new]
            old, new = old + 1, new + 1
    return None


def propose(args):
    approvals.submit(build(args))
    return 0


def run_comment(p):
    """One review comment on one line of the PR's diff, as the user."""
    forge, number = approvals.parse_url(p["pr"]["url"])
    c, body = p["comment"], p["body"]
    if isinstance(forge, hub_forge.GitHub):
        approvals.api(forge, f"repos/{forge.project}/pulls/{number}/comments", "POST",
                      {"body": body, "commit_id": c["sha"], "path": c["path"], "side": c["side"]}, {"line": c["line"]})
    else:
        refs = c.get("refs") or {}
        if not refs.get("head_sha"):
            raise RuntimeError("The proposal names no version of the MR's diff; propose the comment again")
        line = "new_line" if c["side"] == "RIGHT" else "old_line"
        kept = c.get("lines")
        approvals.api(forge, f"{forge.proj()}/merge_requests/{number}/discussions", "POST",
                      {"body": body, "position[position_type]": "text", "position[base_sha]": refs["base_sha"],
                       "position[start_sha]": refs["start_sha"], "position[head_sha]": refs["head_sha"],
                       "position[new_path]": c.get("new_path") or c["path"],
                       "position[old_path]": c.get("old_path") or c["path"]},
                      {"position[old_line]": kept[0], "position[new_line]": kept[1]} if kept
                      else {f"position[{line}]": c["line"]})
    return f"Posted the comment on {c['path']}:{c['line']}"


def approve(pid, body=None):
    return approvals.approve(pid, run_comment, body=body, editable=KINDS)


def propose_args(pr):
    pr.add_argument("--path", help="the file, as the diff names it")
    pr.add_argument("--line", type=int, help="the line in that file the comment is on")
    pr.add_argument("--side", help="RIGHT, the new file (the default), or LEFT, the old one")
    pr.add_argument("--body", help="the comment, exactly as it will be posted")


def main(argv=None):
    return approvals.cli(argv, __doc__, KINDS, propose_args, propose, lambda pid, body, args: approve(pid, body))


if __name__ == "__main__":
    sys.exit(main())
