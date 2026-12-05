#!/usr/bin/env python3
"""Watch a GitHub PR or GitLab MR and print one line per event worth acting on.

Polls through `gh api` / `glab api`, as the CLI is logged in for the host
(`gh auth login`, `glab auth login`, or a token in the environment, which the
CLI prefers). What has been reported is kept in a cache file, so re-arming
the watcher after a Monitor timeout never repeats an event.

Events: [watch] [saved] [settings] [setup] [busy] [auth] [error] [push] [failed]
        [manual] [stuck] [stage] [pipeline] [behind] [conflict] [comment] [review]
        [approval] [merged] [closed] [unwatched]

[settings] says what Settings let the agent do on its own, again whenever
that changes. [approval] is a proposal of this session's settled in the
tray or Alt+A. approval.py's own lines ([proposed], [auto], [failed],
[refused]) come from that script, not this watcher.

Facts the babysitting agent must not lose (lease_sha, worktree, clone) are
kept with --set in a notes file beside the state, and printed again on the
[watch] line, so a re-arm or a summarized conversation gets them back.

Pipeline events end with "| <progress>": every stage in pipeline order with
its state, e.g. "CI ✓ · QA ⏳ · EU". A stage is a GitLab stage, or on GitHub
the part of the check name before " / " (a reusable workflow call).
"""

import argparse
import hashlib
import itertools
import json
import math
import os
import re
import signal
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path

# The skills share the plugin's lib/py, found from this file's real path.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "lib" / "py"))
from agent_hub import babysit, files, stops
from agent_hub import forge as hub_forge
from agent_hub import notes as tray_notes
from agent_hub import watch as hub_watch
from agent_hub.babysit import (
    NOTE_KEYS,
    load_notes,
    notes_path,
    pr_base,
    set_notes,
    show_notes,
)
from agent_hub.forge import (
    UNFINISHED,
    ApiError,
    AuthError,
    age_minutes,
    duration,
    parse_remote,
    progress,
    stages,
)
from agent_hub.log import logger

# The hub's Settings panel keeps the defaults for --interval, --stuck-after
# and what the babysitter may do on its own.
from agent_hub.settings import choice, setting
from agent_hub.watch import flat

LOG = logger("watch_pr")


def run_of(c):
    """What tells one run of a check from another of the same id (a commit
    status posted again), or ''."""
    return f"#{c['run']}" if c.get("run") else ""


def babysit_settings():
    """What Settings say the babysitting agent may do on its own, as the
    [settings] event tells it."""
    fix = choice("prBabysit.autoFix", True, (True, False))
    rebase = choice("prBabysit.autoRebase", "off", ("off", "clean", "always"))
    reply = choice("approvals.reply", "draft", ("off", "draft", "post"))
    return ", ".join([
        "auto-fix on" if fix else "auto-fix off: ask before fixing any comment",
        {"off": "auto rebase off: rebase only for a conflict or when the host requires it",
         "clean": "auto rebase when clean: rebase whenever behind, but abort and ask on a conflict",
         "always": "auto rebase always: rebase whenever behind, resolving conflicts"}[rebase],
        {"off": "replies off: never propose replies, keep them for the briefing",
         "draft": "replies drafted: propose each reply for approval",
         "post": "replies posted: propose each reply, it posts without asking"}[reply],
    ])


def tray_note(title, message):
    """A Needs-you row in the Agents tray, as notify.sh writes one."""
    tray_notes.tray_note(title, message, LOG)


APPROVAL_CHECK = 2


def approval_outcomes(forge, number, session, tell=None):
    """The settled approvals not yet told, each given to `tell` before its
    proposal leaves (babysit.outcomes)."""
    # A broken approvals folder mustn't end the watch; the next check tries
    # again, and the same error is told once.
    try:
        return babysit.outcomes(babysit.pr_key(forge, number), session, tell)
    except (OSError, ValueError, KeyError) as e:
        said = f"couldn't read the approvals folder: {e}"
        if said in TOLD:
            return []
        TOLD.add(said)
        if tell:
            tell(babysit.Outcome(said))
        return [babysit.Outcome(said)]


TOLD = set()


emit = hub_watch.emitter(LOG)


def run(cmd, cwd=None):
    return hub_forge.run(cmd, cwd, log=LOG)


class GitHub(hub_forge.GitHub):
    log = LOG

    def snapshot(self, number):
        pr = self.api(f"{self.repo()}/pulls/{number}")
        sha = pr["head"]["sha"]
        snap = {
            "state": "merged" if pr.get("merged") else ("closed" if pr["state"] == "closed" else "open"),
            "url": pr["html_url"],
            "title": pr["title"],
            "branch": pr["head"]["ref"],
            "base": pr["base"]["ref"],
            "sha": sha,
            "fork": (pr["head"].get("repo") or {}).get("full_name") != pr["base"]["repo"]["full_name"],
            "checks": [],
            "comments": [],
            "reviews": [],
        }
        if snap["state"] != "open":
            return snap

        ms = pr.get("mergeable_state")
        known = pr.get("mergeable") is not None and ms != "unknown"
        snap["conflict"] = ms == "dirty" if known else None
        snap["needs_rebase"] = ms == "behind" if known else None
        cmp = self.api(f"{self.repo()}/compare/{urllib.parse.quote(snap['base'])}...{sha}")
        snap["behind"] = cmp.get("behind_by", 0)

        snap["checks"] = self.checks(sha)
        snap["runs_open"] = self.runs_open
        threads = self.thread_comments(number)
        conversation, snap["reviews"] = self.conversation(number)
        snap["comments"] = threads + conversation
        return snap

    def checks(self, sha):
        """Check runs, outside CI statuses, and workflow runs waiting for a
        maintainer, as jobs."""
        checks = [self.check(c) for c in self.pages(f"{self.repo()}/commits/{sha}/check-runs", key="check_runs")]
        # The combined status gives its first 30; a commit with more is read
        # whole, or a red one past them would pass for green.
        path = f"{self.repo()}/commits/{sha}/status"
        combined = self.api(path)
        statuses = combined.get("statuses", [])
        if (combined.get("total_count") or 0) > len(statuses):
            statuses = self.pages(path, key="statuses")
        for s in statuses:
            state = {"success": "success", "pending": "pending"}.get(s["state"], "failed")
            checks.append({
                "id": f"status:{s['context']}",
                # Each status posted has its own id: a run again on this head
                # is told again.
                "run": str(s.get("id") or ""),
                "name": s["context"],
                "group": s["context"],
                "job": s["context"],
                "status": state,
                "url": s.get("target_url") or "",
                "waited": age_minutes(s.get("created_at")) if state == "pending" else 0,
                "started": s.get("created_at"),
                "finished": s.get("updated_at") if state != "pending" else None,
                "allow_failure": False,
            })
        # A run waiting for first-time-contributor approval has no check runs
        # yet. Environment approvals are already a "waiting" check run.
        runs = self.api(f"{self.repo()}/actions/runs?head_sha={sha}&per_page=100")
        # A workflow run still going whose jobs have no check runs yet (one
        # queued behind another, a matrix not expanded) keeps the head from
        # reading as finished on the checks seen so far.
        self.runs_open = any(r.get("status") not in ("completed", "action_required")
                             for r in runs.get("workflow_runs", []))
        for r in runs.get("workflow_runs", []):
            # GitHub says so in the conclusion, with the status completed.
            if r.get("conclusion") == "action_required" or r["status"] == "action_required":
                checks.append({
                    "id": f"run:{r['id']}",
                    "name": f"workflow {r['name']} (action required)",
                    "status": "manual",
                    "url": r["html_url"],
                    "waited": 0,
                    "allow_failure": False,
                })
        return checks

    def thread_comments(self, number):
        """Every comment in the review threads on the diff, resolved or not."""
        comments = []
        for t in self.review_threads(number):
            line = t.get("line") or t.get("originalLine")
            for c in t["comments"]["nodes"]:
                author = c.get("author") or {}
                # GraphQL drops the "[bot]" suffix that REST logins carry.
                bot = "[bot]" if author.get("__typename") == "Bot" else ""
                comments.append({
                    "id": f"rc:{c['databaseId']}",
                    "author": author.get("login", "ghost") + bot,
                    "where": f"{t['path']}:{line}" if line else t["path"],
                    "body": c["body"],
                    "url": c["url"],
                    "resolved": t["isResolved"],
                    "thread": t.get("id"),
                })
        return comments

    def conversation(self, number):
        """(comments, reviews): the conversation's comments and review
        summaries, then the approvals and change requests."""
        # Conversation comments and review summaries cannot be resolved, so
        # they always count as open.
        comments, reviews = [], []
        for c in self.pages(f"repos/{self.project}/issues/{number}/comments"):
            comments.append({
                "id": f"ic:{c['id']}",
                "author": c["user"]["login"],
                "where": "",
                "body": c["body"],
                "url": c["html_url"],
                "resolved": False,
            })
        for r in self.pages(f"{self.repo()}/pulls/{number}/reviews"):
            if r["state"] in ("APPROVED", "CHANGES_REQUESTED"):
                reviews.append({
                    "id": f"rv:{r['id']}",
                    "author": r["user"]["login"],
                    "state": r["state"].replace("_", " ").lower(),
                    "url": r["html_url"],
                })
            if r.get("body"):
                comments.append({
                    "id": f"rv:{r['id']}",
                    "author": r["user"]["login"],
                    "where": "review summary",
                    "body": r["body"],
                    "url": r["html_url"],
                    "resolved": False,
                })
        return comments, reviews

    THREADS_QUERY = """
    query($owner: String!, $name: String!, $number: Int!, $after: String) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          reviewThreads(first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id isResolved path line originalLine
              comments(first: 100) { pageInfo { hasNextPage endCursor } nodes { databaseId author { login __typename } body url } }
            }
          }
        }
      }
    }"""

    THREAD_COMMENTS_QUERY = """
    query($id: ID!, $after: String) {
      node(id: $id) {
        ... on PullRequestReviewThread {
          comments(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { databaseId author { login __typename } body url } }
        }
      }
    }"""

    def graphql(self, query, **fields):
        cmd = [self.cli, "api", "graphql", "--hostname", self.host, "-f", f"query={query}"]
        for k, v in fields.items():
            # -F types numbers; -f keeps a cursor a string.
            cmd += ["-F" if isinstance(v, int) else "-f", f"{k}={v}"]
        return json.loads(run(cmd))["data"]

    def review_threads(self, number):
        # Resolved state exists only in GraphQL, not on the REST comments API.
        owner, name = self.project.split("/", 1)
        threads, after = [], None
        while True:
            fields = {"owner": owner, "name": name, "number": number, **({"after": after} if after else {})}
            page = self.graphql(self.THREADS_QUERY, **fields)["repository"]["pullRequest"]["reviewThreads"]
            for t in page["nodes"]:
                more = t["comments"]
                while (more.get("pageInfo") or {}).get("hasNextPage"):
                    more = self.graphql(self.THREAD_COMMENTS_QUERY, id=t["id"],
                                        after=more["pageInfo"]["endCursor"])["node"]["comments"]
                    t["comments"]["nodes"] += more["nodes"]
            threads += page["nodes"]
            if not page["pageInfo"]["hasNextPage"]:
                return threads
            after = page["pageInfo"]["endCursor"]

class GitLab(hub_forge.GitLab):
    log = LOG

    def snapshot(self, iid):
        mr = self.api(f"{self.proj()}/merge_requests/{iid}?include_diverged_commits_count=true")
        state = {"merged": "merged", "closed": "closed"}.get(mr["state"], "open")
        snap = {
            "state": state,
            "url": mr["web_url"],
            "title": mr["title"],
            "branch": mr["source_branch"],
            "base": mr["target_branch"],
            "sha": mr["sha"],
            "fork": mr.get("source_project_id") != mr.get("target_project_id"),
            "checks": [],
            "comments": [],
            "reviews": [],
        }
        if state != "open":
            return snap

        dms = mr.get("detailed_merge_status")
        known = dms not in ("checking", "unchecked", "preparing", "approvals_syncing", None)
        snap["conflict"] = bool(mr.get("has_conflicts")) or dms == "conflict" if known else None
        snap["needs_rebase"] = dms == "need_rebase" if known else None
        snap["behind"] = mr.get("diverged_commits_count") or 0

        pipeline = mr.get("head_pipeline")
        if pipeline and self.tests_head(iid, pipeline.get("ref"), pipeline.get("sha"), mr["sha"]):
            snap["checks"] += self.pipeline_jobs(pipeline["id"])

        for d in self.pages(f"{self.proj()}/merge_requests/{iid}/discussions"):
            for n in d["notes"]:
                if n.get("system"):
                    continue
                pos = n.get("position") or {}
                path = pos.get("new_path") or pos.get("old_path")
                line = pos.get("new_line") or pos.get("old_line")
                where = f"{path}:{line}" if path and line else (path or "")
                snap["comments"].append({
                    "id": f"note:{n['id']}",
                    "author": n["author"]["username"],
                    "where": where,
                    "body": n["body"],
                    "url": f"{mr['web_url']}#note_{n['id']}",
                    "resolved": bool(n.get("resolvable") and n.get("resolved")),
                    "thread": d.get("id"),
                })

        approvals = self.api(f"{self.proj()}/merge_requests/{iid}/approvals")
        for a in approvals.get("approved_by", []):
            user = a["user"]["username"]
            snap["reviews"].append({
                "id": f"approval:{user}",
                "author": user,
                "state": "approved",
                "url": mr["web_url"],
            })
        return snap

def parse_url(url):
    parsed = hub_forge.parse_pr_url(url, github=GitHub, gitlab=GitLab)
    if parsed is None:
        emit("setup", f"not a PR or MR URL: {url}")
        sys.exit(2)
    return parsed


def find_remote(forge, cwd):
    try:
        out = run(["git", "remote", "-v"], cwd=cwd)
    except (ApiError, AuthError, OSError):
        return None
    # A remote's port is its ssh or https port, not the web one, so only the
    # host name is compared.
    want = (forge.host.partition(":")[0].lower(), forge.project.lower())
    by_path = set()
    for line in out.splitlines():
        name, url = line.split()[:2]
        host, project = parse_remote(url)
        if (host.lower(), project.lower()) == want:
            return name
        alias = "." not in host or re.match(rf"{re.escape(want[0])}[-_]", host.lower())
        if project.lower() == want[1] and alias:
            by_path.add(name)
    # An ssh host alias (git@github-work:org/repo, for a second identity)
    # names no web host: the one remote with the project's path is it.
    return by_path.pop() if len(by_path) == 1 else None


# How long a re-arm waits for the same session's older watcher to let go.
TAKEOVER_S = 10


def holder_path(base):
    # Not a .json: session_state() clears the PR's other *.json files.
    return Path(f"{base}.lock-holder")


def take_lock(base, session):
    """The PR's lock, which one session's watcher holds at a time, or None
    while another session's holds it. A re-arm can start while the watcher it
    replaces (its Monitor timed out) is still being stopped: the same
    session's older watcher is stopped and waited for, so the re-arm takes
    over rather than end at [busy]."""
    path = f"{base}.lock"
    lock = hub_watch.take_lock(path)
    if lock is None:
        try:
            held = json.loads(holder_path(base).read_text())
        except (OSError, ValueError):
            held = {}
        if not isinstance(held, dict) or held.get("session") != session:
            return None
        lock = take_over(path, held.get("pid"), session)
    if lock is not None:
        # Who holds it, for a re-arm of the same session to find. The lock
        # file itself can't say: every try at the lock truncates it.
        try:
            files.write_atomic(holder_path(base), json.dumps({"session": session, "pid": os.getpid()}))
        except OSError as e:
            LOG.warning("lock holder not written", path=str(holder_path(base)), err=e)
    return lock


def take_over(path, pid, session):
    if isinstance(pid, int) and pid != os.getpid() and is_watcher(pid, session):
        try:
            os.kill(pid, signal.SIGTERM)
            LOG.info("old watcher stopped", pid=pid, session=session)
        except OSError as e:
            LOG.warning("old watcher not stopped", pid=pid, session=session, err=e)
    deadline = time.monotonic() + TAKEOVER_S
    while time.monotonic() < deadline:
        lock = hub_watch.take_lock(path)
        if lock is not None:
            return lock
        time.sleep(0.2)
    LOG.warning("old watcher kept the lock", pid=pid, session=session)
    return None


def is_watcher(pid, session):
    """Whether `pid` is a watch_pr.py for `session`, so a pid the holder
    file names that now belongs to something else is never signalled.

    The pid is only meaningful while both watchers share a pid namespace.
    They do: Claude Code's sandbox can give each command one of its own, but
    the hub never sandboxes a monitor's session (launch() in
    ghostty/agents/launch.ts leaves --settings off for kind 'monitor'). In a
    session the user sandboxed themselves the old watcher's pid names some
    other process or none, which this check refuses, so the re-arm waits
    out TAKEOVER_S and says [busy] rather than signal a stranger."""
    try:
        argv = Path(f"/proc/{pid}/cmdline").read_bytes().decode(errors="replace").split("\0")
    except OSError:
        return False
    named = any(Path(a).name == "watch_pr.py" for a in argv)
    return named and (f"--session={session}" in argv
                      or any(a == "--session" and b == session for a, b in itertools.pairwise(argv)))


def preflight(forge):
    problem = forge.problem()
    if problem:
        emit("setup", problem)
        sys.exit(2)


def session_state(base, session):
    """State file for this session. Other sessions' files for the PR (state and
    notes) are removed, so a new session starts clean and reports everything
    still open."""
    return hub_watch.session_state(base, session, keep=(notes_path(base, session),))


SETS = ("comments", "events")


def load_state(path):
    state = hub_watch.load_state(path, SETS)
    # "resolved" came later: a state saved before it has none, which mustn't
    # make the whole state unreadable (every comment told again). Such a
    # watcher never kept a resolved thread's comments, so the replies made
    # while it was resolved are taken as read on its first poll (UPGRADED).
    if state is not None:
        if "resolved" not in state:
            state[UPGRADED] = True
        state["resolved"] = set(state.get("resolved") or [])
    return state


# Not saved: set on a state from before "resolved" until its first report.
UPGRADED = "_upgraded"


def save_state(path, state):
    rest = {k: v for k, v in state.items() if k not in ("resolved", UPGRADED)}
    hub_watch.save_state(path, {**rest, "resolved": state.get("resolved") or set()}, (*SETS, "resolved"))


once = hub_watch.once


def report(snap, state, me, stuck_after):
    sha, short = snap["sha"], snap["sha"][:8]
    # Stages already finished when a head is first seen are not news.
    fresh = state.get("sha") != sha
    groups = stages(snap["checks"])
    line = progress(groups)
    tail = f" | {line}" if line else ""

    if state.get("sha") and state["sha"] != sha:
        emit("push", f"head moved to {short}")
    state["sha"] = sha

    behind, rebase, conflict = snap.get("behind"), snap.get("needs_rebase"), snap.get("conflict")
    if conflict is not None and conflict != state.get("conflict"):
        if conflict:
            emit("conflict", f"{snap['branch']} has merge conflicts with {snap['base']}")
        state["conflict"] = conflict
    lagging = bool(behind) or bool(rebase)
    if rebase is not None and (lagging, rebase) != tuple(state.get("lagging") or (False, False)):
        if lagging:
            need = ", and the host requires a rebase before merge" if rebase else ""
            emit("behind", f"{snap['branch']} is {behind} commit(s) behind {snap['base']}{need}")
        state["lagging"] = [lagging, rebase]

    blocking = [c for c in snap["checks"] if not c["allow_failure"]]
    for c in snap["checks"]:
        tag = None
        if c["status"] == "failed":
            tag = "failed"
        elif c["status"] == "manual" and not c["allow_failure"]:
            tag = "manual"
        if tag and once(state, f"{sha}:{c['id']}{run_of(c)}:{c['status']}"):
            note = " (allowed to fail)" if c["allow_failure"] else ""
            emit(tag, f"{c['name']}{note} id={c['id']} {c['url']}{tail}")
        if (c["status"] == "pending" and c["waited"] >= stuck_after
                and once(state, f"{sha}:{c['id']}:stuck")):
            emit("stuck", f"{c['name']} has waited {int(c['waited'])} min for a runner "
                          f"id={c['id']} {c['url']}{tail}")

    finished = bool(blocking) and not any(c["status"] in UNFINISHED for c in blocking) and not snap.get("runs_open")
    for g in groups:
        # The pipeline event carries the last stages, so they are not sent twice.
        if g["done"] and once(state, f"{sha}:stage:{g['name']}") and not (fresh or finished):
            emit("stage", f"{g['name']} {g['status']} for {short} | {progress(groups, g['name'])}")
            if choice("prBabysit.notifyStage", False, (True, False)):
                tray_note(f"{snap['branch']}: {g['name']} {g['status']}", progress(groups, g["name"]))
    if finished:
        failed = [c["name"] for c in blocking if c["status"] == "failed"]
        canceled = [c["name"] for c in blocking if c["status"] == "canceled"]
        result, names = ("failed", failed) if failed else ("canceled", canceled) if canceled else ("passed", [])
        # Told again when more checks finish than were seen at first (an
        # outside CI's status, a CLA bot's, landing before the rest).
        # Which runs ended how: a retried job (a new id) or a status posted
        # again is another ending, told even when it ends as before.
        runs = hashlib.sha1("\n".join(sorted(f"{c['id']}{run_of(c)}={c['status']}" for c in blocking)).encode()).hexdigest()[:12]
        if once(state, f"{sha}:pipeline:{result}:{len(blocking)}:{runs}"):
            detail = f": {', '.join(names)}" if names else ""
            emit("pipeline", f"{result} for {short}{duration(blocking)}, {len(names)} of "
                             f"{len(blocking)} checks {result if names else 'failed'}{detail}{tail}")

    for r in snap["reviews"]:
        if r["author"] != me and once(state, f"review:{r['id']}"):
            emit("review", f"@{r['author']} {r['state']} {r['url']}")

    # A resolved thread's comments, when first seen, are kept aside
    # ("resolved"): told if it's reopened, not now. One added to a thread
    # seen before is news even while it's resolved, as a reply to a resolved
    # thread doesn't reopen it.
    quiet = state.setdefault("resolved", set())
    if state.pop(UPGRADED, False):
        quiet.update(c["id"] for c in snap["comments"] if c["resolved"] and c["id"] not in state["comments"])
    known = {c["thread"] for c in snap["comments"] if c.get("thread") and (c["id"] in state["comments"] or c["id"] in quiet)}
    for c in snap["comments"]:
        if c["id"] in state["comments"]:
            continue
        if c["resolved"] and (c["id"] in quiet or c.get("thread") not in known):
            quiet.add(c["id"])
            continue
        state["comments"].add(c["id"])
        if c["author"] == me:
            continue
        where = f" on {c['where']}" if c["where"] else ""
        emit("comment", f"@{c['author']}{where}: \"{flat(c['body'], 240)}\" id={c['id']} {c['url']}")


def parse_args():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("url", help="PR or MR URL")
    ap.add_argument("-C", dest="cwd", default=".", help="local clone of the PR's repo (default: .)")
    interval = setting("prBabysit.interval", 60, 15, 600)
    stuck = setting("prBabysit.stuckAfter", 30, 5, 240)
    ap.add_argument("--interval", type=int, default=interval,
                    help=f"seconds between polls (default {interval}, from Settings)")
    ap.add_argument("--stuck-after", type=int, default=stuck,
                    help=f"minutes a job may wait for a runner before [stuck] (default {stuck}, from Settings)")
    ap.add_argument("--session", help="babysit session id; reuse it on every re-arm (required unless --once)")
    ap.add_argument("--once", action="store_true",
                    help="poll once and print events; no lock, state not saved")
    ap.add_argument("--set", action="append", metavar="KEY=VALUE",
                    help=f"save a fact for this session ({', '.join(NOTE_KEYS)}; empty VALUE clears it), "
                         "print what is saved, and exit; repeatable")
    args = ap.parse_args()
    if not args.once and not args.session:
        ap.error("--session is required unless --once")
    return ap, args


def save_facts(ap, args, forge, number):
    """--set: saves the facts and says what is saved now."""
    if not args.session:
        ap.error("--set needs --session")
    try:
        notes = set_notes(notes_path(pr_base(forge, number), args.session), args.set)
    except ValueError as e:
        ap.error(str(e))
    emit("saved", show_notes(notes) or "nothing")
    return 0


def whoami(forge, once=False):
    """The user's login on the forge, whose own comments and reviews are not
    news. Exits with [auth] or [setup] when the forge can't be reached, after
    a minute or so of trying (once: at the first failure)."""
    try:
        return hub_watch.first_call(forge.me, LOG, waits=() if once else hub_watch.FIRST_CALL_WAITS)
    except AuthError as e:
        emit("auth", f"{forge.login_hint()} ({e})")
        sys.exit(2)
    except (ApiError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError) as e:
        emit("setup", f"cannot reach {forge.host} through {forge.cli}: {e}")
        sys.exit(2)


class Watch:
    """One babysit's polls: the session's state and notes, and what this
    watcher has told so far."""

    def __init__(self, args, forge, number, base, remote, me):
        self.args, self.forge, self.number, self.base, self.remote, self.me = args, forge, number, base, remote, me
        self.path = None if args.once else session_state(base, args.session)
        self.state = (load_state(self.path) if self.path else None) or {"comments": set(), "events": set()}
        self.notes = load_notes(notes_path(base, args.session)) if self.path else {}
        self.failures, self.attached, self.said = 0, False, None
        # Settings may hold a fraction; 2.5 failed polls means the third.
        self.error_after = math.ceil(setting("prBabysit.errorAfter", 5, 1, 20))
        self.log = LOG.child(pr=babysit.pr_key(forge, number), session=args.session)
        self.log.info("watch started", interval=args.interval, stuckAfter=args.stuck_after, once=args.once)

    def attach(self, snap):
        """The [watch] line, once, and the branch and remote approval.py needs
        to propose a push."""
        notes = self.notes
        # The PR repo's own remote, before a fork's: the base branch is on it.
        upstream = self.remote
        # A remote saved with --set (a fork's) wins over the PR repo's.
        self.remote = notes.get("remote") or self.remote
        fork = " (from a fork)" if snap["fork"] else ""
        open_comments = sum(not c["resolved"] and c["author"] != self.me for c in snap["comments"])
        emit("watch", f"{'resumed' if self.state.get('sha') else 'attached'} {snap['url']} "
                      f"\"{flat(snap['title'], 80)}\", branch {snap['branch']}{fork} -> {snap['base']}, "
                      f"head {snap['sha']}, remote {self.remote}, "
                      f"{open_comments} open comment(s), polling every {self.args.interval}s"
                      f"{f' | saved: {show_notes(notes)}' if notes else ''}")
        self.attached = True
        # Where the PR merges into, so a push lists only its own commits.
        base = snap.get("base") or ""
        facts = (snap["branch"], self.remote, base, upstream)
        if self.path and (notes.get("branch"), notes.get("remote"), notes.get("base", ""), notes.get("base_remote")) != facts:
            self.notes = set_notes(notes_path(self.base, self.args.session),
                                   [f"branch={snap['branch']}", f"remote={self.remote}", f"base={base}",
                                    f"base_remote={upstream}"])

    def poll_once(self):
        """One poll and its events. Returns the exit code once the watch is
        over (the PR merged or closed, or the login refused), else None."""
        try:
            started = time.monotonic()
            snap = self.forge.snapshot(self.number)
            if self.log.enabled("debug"):
                self.log.debug("poll done", ms=round((time.monotonic() - started) * 1000), sha=snap["sha"],
                               state=snap["state"])
            if not self.attached:
                self.attach(snap)
            if not self.args.once and babysit_settings() != self.said:
                self.said = babysit_settings()
                emit("settings", self.said)
            report(snap, self.state, self.me, self.args.stuck_after)
            if self.path:
                save_state(self.path, self.state)
            # Only a whole poll counts: one whose events or saved state keep
            # failing (a full disk) reaches [error] like a failed call.
            self.failures = 0
            if snap["state"] != "open":
                return self.end(snap)
        except AuthError as e:
            emit("auth", f"{self.forge.login_hint()} ({e})")
            self.log.error("token refused", err=e)
            return 2
        # A body of an unexpected shape (None, a list) or a state file that
        # can't be written is retried like a failed call, not a crash.
        except hub_watch.RETRYABLE as e:
            self.failures += 1
            hub_watch.poll_failed(emit, self.log, self.failures, self.error_after, e)
        return None

    def end(self, snap):
        # Nothing waiting on the user can still apply to a merged or closed
        # PR, so it leaves the tray and Monitors with the watch.
        try:
            expired = babysit.expire(babysit.pr_key(self.forge, self.number), snap["state"])
        except OSError as e:
            expired = []
            self.log.warning("proposals not expired", err=e)
        emit(snap["state"], snap["url"])
        self.log.info("watch ended", state=snap["state"], expired=len(expired))
        return 0

    def wait_for_approvals(self):
        """Sits out the poll interval, telling settled approvals within a
        couple of seconds. One that ran (a push, a retry) changed the PR, so
        the wait ends there and the PR is polled at once, rather than show the
        old head for up to a poll."""
        interval = self.args.interval
        for _ in range(max(1, int(interval // APPROVAL_CHECK))):
            settled = approval_outcomes(self.forge, self.number, self.args.session,
                                        tell=lambda one: emit("approval", one.text))
            if any(one.ran for one in settled):
                return
            time.sleep(min(APPROVAL_CHECK, interval))


def main():
    stops.exit_on_sigterm(LOG)
    ap, args = parse_args()
    forge, number = parse_url(args.url)
    if args.set:
        return save_facts(ap, args, forge, number)
    if not args.once and stops.stopped_by_user(sys.argv, LOG):
        emit("unwatched", "stopped by the user from Monitors; do not re-arm")
        return 0
    remote = find_remote(forge, args.cwd)
    if remote is None:
        emit("setup", f"{os.path.abspath(args.cwd)} has no git remote for {forge.host}/{forge.project}. "
                      "Run from a clone of that repo, or pass -C <path>.")
        sys.exit(2)
    preflight(forge)

    base = pr_base(forge, number)
    # Held, unread, until the watch ends: it is what keeps a second watcher off.
    lock = None if args.once else take_lock(base, args.session)
    if not args.once and lock is None:
        emit("busy", f"{args.url} is already being babysat by another session")
        sys.exit(2)

    watch = Watch(args, forge, number, base, remote, whoami(forge, args.once))
    while True:
        code = watch.poll_once()
        if code is not None:
            return code
        if args.once:
            return 0
        watch.wait_for_approvals()


if __name__ == "__main__":
    sys.exit(main())
