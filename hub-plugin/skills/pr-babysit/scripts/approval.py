#!/usr/bin/env python3
"""Approvals for pr-babysit: the babysitter proposes an action that goes out
under the user's name, and it runs only once the user approves it in the
Alt+A popup or the Agents tray, or on its own when Settings > Approvals says
auto.

  approval.py propose reply  <url> --session S --comment ID --body TEXT [--commit SHA] [--briefing TEXT]
  approval.py propose push   <url> --session S [--check NAME=ok|failed]... [--for SHA=TEXT]...
  approval.py propose retry  <url> --session S --job ID --name NAME [--reason TEXT]
  approval.py propose manual <url> --session S --job ID --name NAME [--stage STAGE]
  approval.py propose deploy <url> --session S --job ID --name NAME
  approval.py propose move   <url> --session S --onto SHA
  approval.py approve <id> [--body-file FILE] [--drop SHA]...
  approval.py reject <id>
  approval.py dismiss <id>
  approval.py list

A proposal holds exactly what will run: the reply's text and thread, the
commits and the lease, the job. Approving runs that and nothing else, so what
leaves the machine is what the user saw. What happened is written back into
the file; the babysit's watcher (watch_pr.py) reports it to the session as an
[approval] event. Anything a script can't do safely (dropping commits, moving
commits onto a new head) is handed back to the session that way instead of
run. The store, the locking, the time limit and the command line are
agent_hub.approvals', shared with the review and test skills' own approval.py.
The session's notes and the events the watcher tells are agent_hub.babysit's,
so this script never loads the watcher.
"""

import os
import re
import shlex
import sys
from pathlib import Path

# The skills share the plugin's lib/py, found from this file's real path.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "lib" / "py"))
from agent_hub import approvals, babysit
from agent_hub import forge as hub_forge
from agent_hub.approvals import emit, finish, git, in_time
from agent_hub.settings import choice

KINDS = ("reply", "push", "retry", "manual", "deploy", "move")
# A manual job whose name or stage says it deploys always waits for the user,
# whatever Settings say.
DEPLOYS = re.compile(r"deploy|release|prod", re.IGNORECASE)


# ------------------------------------------------------------ settings

def policy(kind):
    """'auto', 'ask' or 'off' for a kind of action, from Settings > Approvals."""
    if kind == "reply":
        return {"post": "auto", "draft": "ask", "off": "off"}[choice("approvals.reply", "draft", ("off", "draft", "post"))]
    if kind == "deploy":
        return "ask"
    return choice(f"approvals.{kind}", "ask", ("ask", "auto"))


# ------------------------------------------------------------ the forge

def forge_of(p):
    forge, _ = approvals.parse_url(p["pr"]["url"])
    return forge


def saved(url, session):
    forge, number = approvals.parse_url(url)
    return babysit.load_notes(babysit.notes_path(babysit.pr_base(forge, number), session))


SHA = re.compile(r"[0-9a-fA-F]{4,40}")


# A remote by its name: never an option, a path or a URL.
REMOTE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")


def sha_of(value, flag):
    """A commit the agent named, as a sha: anything else (an option such as
    --output=FILE) never reaches git's argv."""
    if not SHA.fullmatch(value or ""):
        raise SystemExit(f"{flag} needs a commit sha, not {value!r}")
    return value


def commit_info(cwd, sha):
    out = git(cwd, "show", "--numstat", "--format=%H%x00%s", "--end-of-options", sha_of(sha, "a commit"))
    head, *rest = out.splitlines()
    full, subject = head.split("\x00", 1)
    added = removed = files = 0
    for line in rest:
        parts = line.split("\t")
        if len(parts) == 3:
            files += 1
            added += int(parts[0]) if parts[0].isdigit() else 0
            removed += int(parts[1]) if parts[1].isdigit() else 0
    return {"sha": full, "subject": subject, "added": added, "removed": removed, "files": files}


def remote_head(cwd, remote, branch):
    out = git(cwd, "ls-remote", "--end-of-options", remote, f"refs/heads/{branch}")
    return out.split()[0] if out else ""


# ------------------------------------------------------------ proposing

def fetch_comment(url, cid):
    """The comment a reply answers, as the forge has it now."""
    forge, number = approvals.parse_url(url)
    kind, _, num = cid.partition(":")
    if isinstance(forge, hub_forge.GitHub):
        path = {"rc": f"repos/{forge.project}/pulls/comments/{num}",
                "ic": f"repos/{forge.project}/issues/comments/{num}",
                "rv": f"repos/{forge.project}/pulls/{number}/reviews/{num}"}.get(kind)
    else:
        path = f"{forge.proj()}/merge_requests/{number}/notes/{num}" if kind == "note" else None
    if not path or not num.isdigit():
        raise SystemExit(f"Not a comment id from a [comment] event: {cid}")
    c = forge.api(path)
    author = (c.get("user") or c.get("author") or {})
    where = ""
    if c.get("path"):
        line = c.get("line") or c.get("original_line")
        where = f"{c['path']}:{line}" if line else c["path"]
    pos = c.get("position") or {}
    if isinstance(pos, dict) and (pos.get("new_path") or pos.get("old_path")):
        line = pos.get("new_line") or pos.get("old_line")
        where = f"{pos.get('new_path') or pos.get('old_path')}:{line}" if line else pos.get("new_path") or pos.get("old_path")
    thread = {"id": cid, "author": author.get("login") or author.get("username") or "", "where": where,
              "body": c.get("body") or "", "url": c.get("html_url") or c.get("url") or url}
    if kind == "rc":
        # GitHub takes a reply only to a thread's first comment. The watcher
        # tells every comment in a thread, and a later one names the first as
        # in_reply_to_id.
        thread["reply_to"] = str(c.get("in_reply_to_id") or num)
    return thread


def build(args):
    pr = approvals.pr_info(args.url)
    notes = saved(args.url, args.session)
    p = approvals.new(args.kind, args.session, pr, Path(__file__).resolve())
    if args.kind == "reply":
        build_reply(p, args, notes)
    elif args.kind == "move":
        build_move(p, args, notes)
    elif args.kind == "push":
        build_push(p, args, notes)
    else:
        build_job(p, args)
    p["where"] = f"{pr['repo']} {pr['ref']}"
    return p


def build_reply(p, args, notes):
    if not args.comment or args.body is None:
        raise SystemExit("A reply needs --comment and --body")
    c = fetch_comment(args.url, args.comment)
    p["thread"] = c
    p["body"] = args.body
    if args.briefing:
        p["briefing"] = args.briefing
    p["title"] = f"Reply to @{c['author']}" + (f" on {c['where']}" if c["where"] else "")
    if args.commit:
        if not notes.get("worktree"):
            raise SystemExit("--commit needs the worktree saved with watch_pr.py --set worktree=...")
        p["commit"] = commit_info(notes["worktree"], args.commit)
    p["key"] = f"reply:{c['id']}"


def branch_facts(p, notes):
    """What a push or a move needs from the session's notes, into `p`."""
    need = [k for k in ("worktree", "lease_sha", "branch", "remote") if not notes.get(k)]
    if need:
        raise SystemExit(f"Save {', '.join(need)} first: watch_pr.py <url> --session <id> --set KEY=VALUE")
    wt = notes["worktree"]
    if not (os.path.isabs(wt) and os.path.isdir(wt)):
        raise SystemExit(f"The saved worktree {wt!r} isn't a folder: save it again with --set worktree=<path>")
    remote = notes["remote"]
    if not REMOTE_NAME.fullmatch(remote) or remote not in git(wt, "remote").split():
        raise SystemExit(f"The saved remote {remote!r} isn't one of the worktree's remotes (git remote): save it again")
    lease = sha_of(notes["lease_sha"], "lease_sha")
    p.update(worktree=wt, remote=remote, branch=notes["branch"], lease=lease,
             base=notes.get("base", ""), base_remote=notes.get("base_remote", ""),
             local=git(wt, "branch", "--show-current"))


def build_move(p, args, notes):
    branch_facts(p, notes)
    if not args.onto:
        raise SystemExit("A move needs --onto <sha>, the PR's new head")
    p["onto"] = sha_of(args.onto, "--onto")
    count = int(git(p["worktree"], "rev-list", "--count", f"{p['lease']}..HEAD") or 0)
    p["title"] = f"Move {count} local commit{'s' if count != 1 else ''} onto {args.onto[:7]}"
    p["key"] = "move"


def base_refs(wt, p):
    """The PR base's remote-tracking branch, when the watcher saved it and
    the worktree has it; else nothing more, so every commit past the lease
    is listed."""
    if not (p.get("base") and p.get("base_remote")):
        return []
    ref = f"refs/remotes/{p['base_remote']}/{p['base']}"
    try:
        git(wt, "rev-parse", "--verify", "--quiet", ref)
    except RuntimeError:
        return []
    return [ref]


def mid_rebase(wt):
    """Whether a rebase in the worktree stopped part way (a conflict, an edit
    or break stop, a commit made in place of --continue): its HEAD then
    lacks the rest of the branch's commits."""
    return any(Path(wt, git(wt, "rev-parse", "--git-path", d)).exists() for d in ("rebase-merge", "rebase-apply"))


def build_push(p, args, notes):
    branch_facts(p, notes)
    wt, lease = p["worktree"], p["lease"]
    if not p["local"] or mid_rebase(wt):
        raise SystemExit("The worktree is in the middle of a rebase, or on no branch: finish it (git rebase --continue) "
                         "or abort it first")
    head = git(wt, "rev-parse", "HEAD")
    every = git(wt, "rev-list", "--reverse", f"{lease}..{head}").split()
    if not every:
        raise SystemExit(f"Nothing to push: {p['local']} has no commits past {lease[:7]}")
    if git(wt, "status", "--porcelain", "--untracked-files=no"):
        raise SystemExit("The worktree has uncommitted changes; commit or drop them first")
    # The branch's own commits: after a rebase, lease..HEAD holds the base's
    # new commits too, which aren't this push's to list, or to drop. Only the
    # PR's base branch is left out (on the PR repo's remote, a fork's being
    # elsewhere): another branch merged in by mistake is listed, as pushed.
    shas = git(wt, "rev-list", "--reverse", head, "--not", lease, *base_refs(wt, p)).split()
    base = len(every) - len(shas)
    notes_for = dict(pair.split("=", 1) for pair in args.for_ or [] if "=" in pair)
    p["commits"] = []
    for sha in shas:
        info = commit_info(wt, sha)
        info["note"] = next((v for k, v in notes_for.items() if sha.startswith(k)), "")
        p["commits"].append(info)
    p["head"] = head
    p["checks"] = []
    for pair in args.check or []:
        name, _, state = pair.rpartition("=")
        p["checks"].append({"name": name or state, "ok": state in ("ok", "passed", "pass")})
    try:
        p["remote_head"] = remote_head(wt, p["remote"], p["branch"])
    except RuntimeError:
        p["remote_head"] = ""
    # None for a plain push, the old commits after a rebase.
    p["removes"] = [commit_info(wt, sha) for sha in git(wt, "rev-list", f"{head}..{lease}").split()]
    n = len(shas)
    p["title"] = f"Push {n} commit{'s' if n != 1 else ''} to {p['branch']}" + (
        f", rebased onto {base} newer commit{'s' if base != 1 else ''} of its base" if base else "")
    p["command"] = push_command(p)
    p["key"] = "push"


def build_job(p, args):
    if not args.job or not args.name:
        raise SystemExit(f"A {args.kind} needs --job and --name")
    jid = str(args.job)
    # Only a job's own forms: it goes into an API path.
    if not re.fullmatch(r"\d+|run:\d+|status:.+", jid):
        raise SystemExit(f"--job needs a job id (digits, or run:<digits>), not {jid!r}")
    if jid.startswith("status:"):
        raise SystemExit(f"{args.name} is an outside CI status; it can only be rerun from its own page")
    if jid.startswith("run:") and args.kind != "deploy":
        raise SystemExit("A run: id is a workflow waiting for approval: propose it as manual or deploy")
    p["job"] = {"id": args.job, "name": args.name, "reason": args.reason or "", "stage": args.stage or "",
                **job_facts(args.url, jid, args.kind)}
    verb = {"retry": "Retry", "manual": "Run", "deploy": "Approve"}[args.kind]
    envs = ", ".join(e["name"] for e in p["job"].get("environments", []))
    p["title"] = f"{verb} {p['job']['name']}" + (f" ({envs})" if envs else "")
    p["key"] = f"{args.kind}:{args.job}"


# The token lacks the right; a 403 for a rate limit isn't that, and passes.
NO_ACCESS = re.compile(r"^(?!.*rate limit).*(Resource not accessible by (personal access token|integration)|HTTP 403)",
                       re.IGNORECASE | re.DOTALL)


def job_facts(url, jid, kind):
    """What the forge says about a job, over what the agent passed: its real
    name and stage (which decide whether it deploys), the commit it runs on,
    and for a GitHub deployment the environments waiting, which are all that
    approving it will approve."""
    forge, number = approvals.parse_url(url)
    facts = {}
    if isinstance(forge, hub_forge.GitHub):
        if jid.startswith("run:"):
            r = forge.api(f"repos/{forge.project}/actions/runs/{jid[4:]}") or {}
            facts.update(sha=r.get("head_sha", ""), run_id=jid[4:])
        else:
            j = forge.api(f"repos/{forge.project}/actions/jobs/{jid}") or {}
            if j.get("name"):
                facts["name"] = j["name"]
            facts.update(sha=j.get("head_sha", ""), run_id=j.get("run_id", ""))
            if kind == "deploy":
                if not facts["run_id"]:
                    raise SystemExit(f"Nothing you can approve is waiting on {jid}: GitHub names no workflow run for it")
                pending = forge.api(f"repos/{forge.project}/actions/runs/{facts['run_id']}/pending_deployments") or []
                facts["environments"] = [{"id": d["environment"]["id"], "name": d["environment"].get("name", "")}
                                         for d in pending if d.get("current_user_can_approve")]
                if not facts["environments"]:
                    raise SystemExit(f"Nothing you can approve is waiting on {jid}")
        # GitHub has no stages: the watcher's is the part of the job's name
        # before " / ", and with none the agent's guess isn't shown either.
        name = facts.get("name", "")
        facts["stage"] = name.partition(" / ")[0] if " / " in name else ""
    else:
        j = forge.api(f"{forge.proj()}/jobs/{jid}") or {}
        if j.get("name"):
            facts["name"] = j["name"]
        if j.get("stage"):
            facts["stage"] = j["stage"]
        facts["sha"] = (j.get("commit") or {}).get("id") or (j.get("pipeline") or {}).get("sha") or ""
        # A merged-results pipeline's job runs on a merge commit made for the
        # MR: the head it tests is what run_job holds it to.
        ref = (j.get("pipeline") or {}).get("ref") or j.get("ref") or ""
        if facts["sha"] and forge.MERGE_REF.fullmatch(ref):
            head = approvals.head_now(forge, number)
            if forge.tests_head(number, ref, facts["sha"], head):
                facts["sha"] = head
    return {k: v for k, v in facts.items() if v not in (None, "") or k == "stage"}


def push_args(p):
    """The push approving runs: the proposed head, by its sha, onto the
    branch, only while the branch is still at the lease."""
    return ["push", "--no-follow-tags", "--no-recurse-submodules", f"--force-with-lease={p['branch']}:{p['lease']}",
            "--end-of-options", p["remote"], f"{p['head']}:refs/heads/{p['branch']}"]


def push_command(p):
    """What the popup shows for a push: exactly the command approving runs."""
    return shlex.join(["git", *push_args(p)])


def propose(args):
    mode = policy(args.kind)
    if mode == "off":
        emit("refused", "Settings > Approvals > Post a reply is off: keep the reply for the briefing")
        return 1
    if args.kind == "manual" and approvals.pr_info(args.url)["forge"] == "github":
        # GitHub's waiting jobs are environment or workflow approvals.
        args.kind, mode = "deploy", "ask"
    p = build(args)
    job = p.get("job") or {}
    if args.kind in ("manual", "retry") and DEPLOYS.search(f"{job.get('name', '')} {job.get('stage', '')}"):
        mode = "ask"
    # A retry makes a new job id, so "once" is per job name on the PR.
    retried = any(h.get("kind") == "retry" and h.get("pr") == p["pr"]["key"] and h.get("auto")
                  and (h.get("name") == job.get("name") or str(h.get("job")) == str(job.get("id"))) for h in approvals.history())
    if args.kind == "retry" and retried:
        mode = "ask"
    if p.get("removes") or p.get("briefing"):
        mode = "ask"
    approvals.submit(p, mode)
    if mode == "auto":
        result = approve(p["id"], auto=True)
        tag = "auto" if result["ok"] else "failed"
        emit(tag, f"{p['id']} {result['message']}")
        return 0 if result["ok"] else 1
    return 0


# ------------------------------------------------------------ approving

def run_reply(p, forge):
    t, body = p["thread"], p["body"]
    kind, _, num = t["id"].partition(":")
    number = p["pr"]["number"]
    if isinstance(forge, hub_forge.GitHub):
        if kind == "rc":
            root = t.get("reply_to") or num
            approvals.api(forge, f"repos/{forge.project}/pulls/{number}/comments/{root}/replies", "POST", {"body": body})
        else:
            approvals.api(forge, f"repos/{forge.project}/issues/{number}/comments", "POST", {"body": body})
    else:
        discussion = None
        for d in forge.pages(f"{forge.proj()}/merge_requests/{number}/discussions"):
            if any(str(n["id"]) == num for n in d["notes"]):
                discussion = d["id"]
                break
        if not discussion:
            raise RuntimeError(f"The thread for note {num} is gone")
        approvals.api(forge, f"{forge.proj()}/merge_requests/{number}/discussions/{discussion}/notes", "POST", {"body": body})
    return f"Posted the reply to @{t['author']}"


def lfs_first(wt, p):
    """git-lfs uploads a branch's large files from its pre-push hook, which
    approve turns off (approvals.SAFE_GIT): in a repo that tracks files with
    LFS they go first, else the branch would point at files the forge
    doesn't have. Without git-lfs installed this fails, and nothing is
    pushed. Any .gitattributes in the tree may name them, not only the top
    one's."""
    try:
        git(wt, "grep", "-q", "filter=lfs", p["head"], "--", ":(glob)**/.gitattributes")
    except approvals.GitError as e:
        if e.code == 1:
            return  # none names LFS
        raise
    in_time("the large files")
    git(wt, "lfs", "push", "--end-of-options", p["remote"], p["head"])


def run_push(p):
    wt = p["worktree"]
    if p.get("command") and p["command"] != push_command(p):
        raise RuntimeError("The push to run isn't the one shown; propose it again")
    head = git(wt, "rev-parse", "HEAD")
    if head != p["head"]:
        raise RuntimeError(f"{p['local']} moved since the proposal ({p['head'][:7]} → {head[:7]}); propose it again")
    now = remote_head(wt, p["remote"], p["branch"])
    if now != p["lease"]:
        raise RuntimeError(f"Someone pushed to {p['branch']} since {p['lease'][:7]} (now {now[:7] or 'gone'}); nothing was pushed")
    removes = git(wt, "rev-list", f"{p['head']}..{p['lease']}").split()
    if removes != [c["sha"] for c in p.get("removes", [])]:
        raise RuntimeError("The commits this push would take off the branch changed; propose it again")
    lfs_first(wt, p)
    # After the large files, which may have taken most of the time.
    in_time("the push")
    git(wt, *push_args(p))
    n = len(p["commits"])
    return f"Pushed {n} commit{'s' if n != 1 else ''} to {p['branch']}, now at {p['head'][:7]}", {"head": p["head"]}


def run_job(p, forge):
    job, kind = p["job"], p["kind"]
    jid = str(job["id"])
    if job.get("sha"):
        head = approvals.head_now(forge, p["pr"]["number"])
        if head != job["sha"]:
            raise RuntimeError(f"{job['name']} is from {job['sha'][:7]}, but the PR is at {head[:7]} now; nothing was run")
    if isinstance(forge, hub_forge.GitHub):
        if jid.startswith("status:"):
            raise RuntimeError(f"{job['name']} is an outside CI status; it can only be rerun from its own page")
        if jid.startswith("run:"):
            if kind != "deploy":
                raise RuntimeError("A workflow approval is only run as a deployment")
            approvals.api(forge, f"repos/{forge.project}/actions/runs/{jid[4:]}/approve", "POST")
            return f"Approved workflow run {job['name']}"
        if kind == "retry":
            approvals.api(forge, f"repos/{forge.project}/actions/jobs/{jid}/rerun", "POST")
            return f"Retried {job['name']}"
        # An environment approval: only the environments the user saw, and
        # only while every one of them still waits.
        run_id, wanted = job.get("run_id"), {e["id"] for e in job.get("environments", [])}
        pending = forge.api(f"repos/{forge.project}/actions/runs/{run_id}/pending_deployments") or []
        waiting = {d["environment"]["id"] for d in pending if d.get("current_user_can_approve")}
        if not wanted or not wanted <= waiting:
            raise RuntimeError(f"What {job['name']} waited on changed since it was proposed; nothing was approved")
        envs = sorted(wanted)
        cmd = [forge.cli, "api", "--hostname", forge.host, "-X", "POST",
               f"repos/{forge.project}/actions/runs/{run_id}/pending_deployments",
               "-f", "state=approved", "-f", "comment=Approved from pr-babysit"]
        for e in envs:
            cmd += ["-F", f"environment_ids[]={e}"]
        in_time("the approval")
        try:
            hub_forge.run(cmd, log=forge.log)
        except hub_forge.ApiError as e:
            # Being a reviewer isn't enough: the token itself needs the
            # right, and asking again won't give it one.
            if NO_ACCESS.search(str(e)):
                raise RuntimeError(f"{forge.cli}'s token may not approve deployments ({e}). Give it Deployments: "
                                   "Read and write (a fine-grained token) or repo (a classic one), or approve it on "
                                   "GitHub. Don't propose it again") from e
            raise
        return f"Approved the deployment for {job['name']}"
    action = {"retry": "retry", "manual": "play", "deploy": "play"}[kind]
    approvals.api(forge, f"{forge.proj()}/jobs/{jid}/{action}", "POST")
    return f"{'Retried' if action == 'retry' else 'Started'} {job['name']}"


def approve(pid, body=None, drop=(), auto=False):
    def before(p):
        if p["kind"] == "move":
            return finish(p, "handed", True, f"Approved: the session moves its commits onto {p['onto'][:7]}")
        if drop and p["kind"] == "push":
            gone = [c["sha"] for c in p["commits"] if any(c["sha"].startswith(d) for d in drop)]
            if gone:
                return finish(p, "handed", True, f"Approved without {len(gone)} commit(s): the session drops them, checks and asks again",
                              drop=gone)
        return None

    def run(p):
        forge = forge_of(p)
        if p["kind"] == "reply":
            return run_reply(p, forge)
        if p["kind"] == "push":
            return run_push(p)
        return run_job(p, forge)

    return approvals.approve(pid, run, body=body, editable=("reply",), before=before, auto=auto)


# ------------------------------------------------------------ command line

def propose_args(pr):
    pr.add_argument("--comment", help="reply: the comment's id from its [comment] event (rc:, ic:, rv: or note:)")
    pr.add_argument("--body", help="reply: the text to post, exactly")
    pr.add_argument("--commit", help="reply: the commit that addressed it")
    pr.add_argument("--briefing", help="reply: why it needs the user's call; such a reply always waits for them")
    pr.add_argument("--check", action="append", help="push: a check you ran, NAME=ok or NAME=failed")
    pr.add_argument("--for", dest="for_", action="append", help="push: SHA=what it addresses, e.g. '#8 @alice'")
    pr.add_argument("--job", help="retry, manual, deploy: the id from the event")
    pr.add_argument("--name", help="retry, manual, deploy: the job's name")
    pr.add_argument("--reason", help="retry: why it looks flaky")
    pr.add_argument("--stage", help="manual: the job's stage")
    pr.add_argument("--onto", help="move: the PR's new head")


def approve_args(ok):
    ok.add_argument("--drop", action="append", default=[], help="push: leave this commit out; hands the push back")


def main(argv=None):
    return approvals.cli(argv, __doc__, KINDS, propose_args, propose,
                 lambda pid, body, args: approve(pid, body, args.drop), approve_args)


if __name__ == "__main__":
    sys.exit(main())
