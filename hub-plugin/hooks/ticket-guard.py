#!/usr/bin/env python3
"""PreToolUse hook (the tracker's transition, edit and comment tools): holds a session
the hub started for a ticket to the ticket-work skill's tracker rules. It
allows one move per session and edits that set only the assignee, and denies
the rest with a reason the model reads.

A ticket session is one whose first prompt holds /dominus:ticket-work, which
is how the Tickets popup (Alt+J) starts it. Review and test sessions
(/dominus:review, /dominus:test) only read the ticket: they may not move or
edit it. None of them posts a comment: a comment is proposed, and the hub
posts exactly the approved text itself (agent_hub.jira), so every comment
tool is denied. Any other session is left alone. A bug here must never block
the user, so any error allows the call and logs."""

import fcntl
import json
import os
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib" / "py"))
from agent_hub import files
from agent_hub.log import logger

LOG = logger("ticket_guard")
# The skill a session was started on, by its first prompt's slash command.
MARKS = {"/dominus:ticket-work": "work", "/dominus:review": "review", "/dominus:test": "test"}
SKILLS = {skill: mark.removeprefix("/dominus:") for mark, skill in MARKS.items()}
MOVE, EDIT = "transitionJiraIssue", "editJiraIssue"
COMMAND_NAME = re.compile(r"<command-name>\s*(\S+?)\s*</command-name>")
# The label the hub puts over what was typed: My prompt:, My todo:, My ticket:.
LABEL_LINE = re.compile(r"^My [a-z]+:$")
# transitionJiraIssue arguments that say which move, not a field it sets.
MOVE_ARGS = {"transition", "transitionId", "transitionName"}
# The comment tool's name before the v2 server, and on it (which also edits a comment).
COMMENTS = {"addCommentToJiraIssue", "addOrEditJiraIssueComment"}
# editJiraIssue arguments that name the issue or shape the call, not a field it sets.
NOT_FIELDS = {"cloudId", "issueIdOrKey", "issueKey", "issueId", "contentFormat", "responseContentFormat",
              "notifyUsers", "returnIssue", "expand", "actionSource"}
# editJiraIssue arguments that hold fields by name.
FIELD_GROUPS = ("fields", "update", "additional_fields")
# executeWrite and executeDestructive run a deferred tool by name, so a move or
# an edit can come through either of them too.
EXECUTE = {"executeWrite", "executeDestructive"}
INNER_NAME = ("toolName", "tool_name", "tool", "name")
INNER_ARGS = ("inputs", "arguments", "args", "input", "toolInput", "params", "parameters")

MOVE_REASON = ("This session already moved the ticket once, and the ticket-work skill allows one move: to the "
               "started column. People move it on after review, so leave its status as it is. If the user wants "
               "it moved, tell them to move it in the tracker.")
READ_ONLY_REASON = ("The {skill} skill only reads the ticket: it never moves or edits it. People move it on after "
                    "review. If the user wants it changed, tell them to change it in the tracker.")
REVIEW_COMMENT_REASON = ("The review skill doesn't comment on the ticket: findings go to the PR through approvals, "
                         "or into the report.")
COMMENT_REASON = ("The {skill} skill doesn't post to the ticket itself: propose the comment with its approval.py "
                  "(`approval.py propose jira <ticket link> --session <S> --body <text>`), and the hub posts "
                  "exactly the text the user approves.")
COMMENT_EDIT_REASON = ("The {skill} skill never edits a comment already on the ticket. If the user wants one changed, "
                       "tell them to change it in the tracker.")
EDIT_REASON = ("The ticket-work skill only sets the assignee, and this edit also sets {fields}. Leave the ticket's "
               "other fields as they are. If the user wants them changed, tell them to change them in the tracker.")


def parsed(value):
    """MCP clients sometimes pass an object argument as a JSON string."""
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return value
    return value


def unwrap(tool, args):
    """The tracker tool a call runs and its arguments, looking inside
    executeWrite and executeDestructive."""
    name = tool.rsplit("__", 1)[-1]
    if name not in EXECUTE:
        return name, args
    inner = next((args[k] for k in INNER_NAME if isinstance(args.get(k), str)), "")
    inner_args = next((parsed(args[k]) for k in INNER_ARGS if k in args), {})
    return inner.rsplit("__", 1)[-1], inner_args if isinstance(inner_args, dict) else {}


def entries(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                entry = json.loads(line)
            except ValueError:
                continue  # A half-written last line while Claude appends.
            if isinstance(entry, dict):
                yield entry


def blocks(entry):
    message = entry.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return [b for b in content if isinstance(b, dict)] if isinstance(content, list) else []


def skill_of(text):
    """Which of MARKS a first prompt runs: as a slash command typed
    (<command-name>), as the hub sends one with claude --bg (its first word),
    or as typed under the hub's paragraph (the line after "My prompt:", the
    hub's settings/prompts.ts compose). A mention anywhere else, such as the
    user's own instructions for the role, says nothing."""
    typed = COMMAND_NAME.search(text)
    if typed:
        return MARKS.get(typed.group(1))
    lines = text.lstrip().splitlines()
    starts = lines[:1] + [lines[i + 1] for i, line in enumerate(lines[:-1]) if LABEL_LINE.match(line)]
    for line in starts:
        words = line.split(None, 1)
        if words and words[0] in MARKS:
            return MARKS[words[0]]
    return None


def session_skill(transcript):
    """Which of MARKS the first prompt the user (or the hub) sent runs:
    work, review, test, or None. Meta entries and tool results are user
    entries too, so they're skipped."""
    if not transcript:
        return None
    for entry in entries(transcript):
        if entry.get("type") != "user" or entry.get("isMeta"):
            continue
        texts = [b.get("text", "") for b in blocks(entry) if b.get("type") == "text"]
        if texts:
            return skill_of(texts[0])
    return None


def failed(transcript, tool_use_id):
    """Whether a call's result came back as an error: the tracker refused it,
    or the user rejected it. A move that failed doesn't use up the one move."""
    if not tool_use_id or not transcript:
        return False
    for entry in entries(transcript):
        for b in blocks(entry):
            if b.get("type") == "tool_result" and b.get("tool_use_id") == tool_use_id:
                return bool(b.get("is_error"))
    return False


def set_fields(args):
    """The fields an editJiraIssue call sets, whichever shape it takes:
    {fields: {...}}, {update: {...}} or the fields at the top level."""
    keys = set()
    for k, v in args.items():
        if k in NOT_FIELDS:
            continue
        if k in FIELD_GROUPS:
            v = parsed(v)
            if isinstance(v, dict):
                keys |= set(v)
                continue
            if not v:
                continue
        keys.add(k)
    return keys


def state_dir():
    return files.runtime_dir() / "ticket-guard"


def state_file(session, what="moves"):
    folder = state_dir()
    folder.mkdir(parents=True, exist_ok=True)
    tail = "" if what == "moves" else f".{what}"
    return folder / (re.sub(r"[^A-Za-z0-9_.-]", "_", session) + tail + ".json")


def issue_of(args):
    return args.get("issueIdOrKey") or args.get("issueKey")


def claim_once(event, what, record):
    """Takes the session's one `what` (moves or comments) for this call,
    keeping `record` about it. Returns the earlier one that still holds, or
    None when this call got it. One whose call failed doesn't use it up.
    Locked, so two calls sent in one turn can't both read "none yet"."""
    session = event.get("session_id")
    if not isinstance(session, str) or not session:
        raise ValueError("no session_id")
    transcript = event.get("transcript_path")
    fd = os.open(state_file(session, what), os.O_RDWR | os.O_CREAT, 0o600)
    with os.fdopen(fd, "r+", encoding="utf-8") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        text = f.read()
        claims = json.loads(text) if text.strip() else []
        done = [c for c in claims if not failed(transcript, c.get("toolUseId"))]
        if done:
            return done[0]
        claims.append({**record, "toolUseId": event.get("tool_use_id"),
                       "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
        f.seek(0)
        f.truncate()
        json.dump(claims, f)
    return None


def check_move(event, args, started):
    issue = issue_of(args)
    move = parsed(args.get("transition"))
    transition = (move.get("id") if isinstance(move, dict) else move) or args.get("transitionId") \
        or args.get("transitionName")
    named = any(args.get(k) is not None for k in MOVE_ARGS)
    others = sorted(set_fields({k: v for k, v in args.items() if k not in MOVE_ARGS}) - {"assignee"})
    # A move can carry a comment (update.comment): that's a comment, which
    # only the hub posts, once the user approves it.
    if "comment" in others:
        LOG.info("comment in a move denied", id=issue, ms=round((time.monotonic() - started) * 1000))
        return COMMENT_REASON.format(skill="ticket-work")
    # A call that names no transition moves nothing: what it sets (a
    # sprint, the backlog) is an edit, and held to an edit's rule.
    if not named:
        if others:
            LOG.info("edit as a move denied", id=issue, fields=others, ms=round((time.monotonic() - started) * 1000))
            return EDIT_REASON.format(fields=", ".join(others))
        return None
    # The one move may fill the fields its transition requires (the skill
    # asks the user for them first, references/jira.md); it's still the one
    # move, however its transition is spelled.
    before = claim_once(event, "moves", {"id": issue, "transition": transition, "fields": others})
    ms = round((time.monotonic() - started) * 1000)
    if before:
        LOG.info("move denied", id=issue, transition=transition, before=before.get("id"), ms=ms)
        return MOVE_REASON
    LOG.info("move allowed", id=issue, transition=transition, fields=others, ms=ms)
    return None


def check_edit(args, started):
    issue = issue_of(args)
    others = sorted(set_fields(args) - {"assignee"})
    ms = round((time.monotonic() - started) * 1000)
    if others:
        LOG.info("edit denied", id=issue, fields=others, ms=ms)
        return EDIT_REASON.format(fields=", ".join(others))
    LOG.info("edit allowed", id=issue, ms=ms)
    return None


def check(event, started):
    """The reason to deny the call, or None to let it through."""
    tool, args = event.get("tool_name"), event.get("tool_input")
    if not isinstance(tool, str) or not isinstance(args, dict):
        raise TypeError("tool_name or tool_input missing")
    name, args = unwrap(tool, args)
    if name not in (MOVE, EDIT, *COMMENTS):
        return None
    skill = session_skill(event.get("transcript_path"))
    if not skill:
        LOG.debug("not a ticket session", tool=tool)
        return None
    issue = issue_of(args)
    if name in COMMENTS and args.get("commentId"):
        LOG.info("comment edit denied", id=issue, skill=skill, comment=args.get("commentId"))
        return COMMENT_EDIT_REASON.format(skill=SKILLS[skill])
    if name in COMMENTS:
        LOG.info("comment denied", id=issue, skill=skill)
        return REVIEW_COMMENT_REASON if skill == "review" else COMMENT_REASON.format(skill=SKILLS[skill])
    if skill == "work":
        return check_move(event, args, started) if name == MOVE else check_edit(args, started)
    LOG.info("change denied", id=issue, skill=skill, tool=name)
    return READ_ONLY_REASON.format(skill=skill)


def main():
    started = time.monotonic()
    try:
        event = json.load(sys.stdin)
        if not isinstance(event, dict):
            raise TypeError("hook input is not an object")
        reason = check(event, started)
    except Exception as e:
        LOG.warning("check failed", err=e, ms=round((time.monotonic() - started) * 1000))
        return 0
    if reason:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                                 "permissionDecisionReason": reason}}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
