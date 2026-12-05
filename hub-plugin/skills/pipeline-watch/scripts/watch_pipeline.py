#!/usr/bin/env python3
"""Watch one GitHub Actions workflow run or GitLab pipeline and print one line
per change, until it finishes (or, with --until fails, until a job fails).

The target is a pipeline URL
  https://github.com/<owner>/<repo>/actions/runs/<id>
  https://<gitlab host>/<group>/<project>/-/pipelines/<id>
or <host>/<project>@<ref>: the newest pipeline on that branch (or tag, or
full commit sha on GitHub) when the watch starts. A re-arm keeps watching
that same pipeline, not a newer one.

Polls through `gh api` / `glab api`, as the CLI is logged in for the host
(`gh auth login`, `glab auth login`, or a token in the environment, which the
CLI prefers). Read-only: it never runs, retries, cancels or approves
anything. What has been reported is kept in a cache file per
session, so re-arming the watcher never repeats an event.

Events: [watch] [setup] [auth] [busy] [error] [stage] [failed] [manual]
        [pipeline] [stopped] [unwatched]

[stage], [failed], [manual] and [pipeline] end with "| <progress>": every
stage in pipeline order with its state, e.g. "build ✓ · test ⏳ · deploy".
A [manual] wait, a finished pipeline, and the failure that ends an
--until fails watch also put a Needs-you note in the Agents tray.
"""

import argparse
import math
import re
import subprocess
import sys
import time
from pathlib import Path

# The skills share the plugin's lib/py, found from this file's real path.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "lib" / "py"))
from agent_hub import files, stops
from agent_hub import forge as hub_forge
from agent_hub import notes as tray_notes
from agent_hub import watch as hub_watch
from agent_hub.forge import ApiError, AuthError, duration, progress, stages
from agent_hub.log import logger
from agent_hub.settings import setting
from agent_hub.watch import flat

LOG = logger("watch_pipeline")

INTERVAL = 30
FORGES = {"github": hub_forge.GitHub, "gitlab": hub_forge.GitLab}


class SetupError(Exception):
    pass


emit = hub_watch.emitter(LOG)


def give_up(args, tag, msg):
    """The [setup] or [auth] line the watch ends on. A watch with a session
    may have been started from the Monitors popup with nobody reading the
    chat, so it also leaves a note in the Agents tray."""
    emit(tag, msg)
    if not args.once:
        tray_notes.tray_note(f"pipeline-watch {args.target}", f"Watch stopped: {msg}", LOG)
    return 2


def parse_target(text, kind=None):
    """(forge, pipeline id or None, ref or None) for a pipeline URL or
    host/project@ref. `kind` ("github"/"gitlab") says which host a
    self-managed name is, when the name doesn't."""
    text = text.strip()
    bare = text if "://" in text else f"https://{text}"
    parts = hub_forge.split_url(bare)
    if not parts or not parts[1] or any(c.isspace() for c in text):
        raise SetupError(f"not a pipeline URL or host/project@ref: {text}")
    host, path = parts

    project, at, ref = path.partition("@")
    if at:
        project = project.strip("/")
        if "/" not in project or not ref or "/-/" in project:
            raise SetupError(f"not a pipeline URL or host/project@ref: {text}")
        cls = FORGES.get(kind) or hub_forge.for_host(host)
        if cls is None:
            raise SetupError(f"can't tell whether {host} is GitHub or GitLab: give the pipeline's URL, "
                             "or pass --forge github|gitlab")
        return cls(host, project, log=LOG), None, ref

    m = re.match(r"(.+?)/actions/runs/(\d+)(?:/|$)", path)
    if m:
        return hub_forge.GitHub(host, m.group(1), log=LOG), int(m.group(2)), None
    m = re.match(r"(.+?)/-/pipelines/(\d+)(?:/|$)", path)
    if m:
        return hub_forge.GitLab(host, m.group(1), log=LOG), int(m.group(2)), None
    if re.search(r"/pull/\d+|/-/merge_requests/\d+", path):
        raise SetupError(f"{text} is a PR or MR, not a pipeline: watch it with /pr-babysit, "
                         "or give its pipeline's URL")
    raise SetupError(f"not a pipeline URL or host/project@ref: {text}")


def resolve(forge, ref):
    found = forge.latest_run(ref) if isinstance(forge, hub_forge.GitHub) else forge.latest_pipeline(ref)
    if not found:
        raise SetupError(f"no pipeline on {ref} in {forge.host}/{forge.project}")
    return found["id"]


# A finished pipeline's result, in the words the events use.
GITHUB_RESULT = {"success": "passed", "neutral": "passed", "skipped": "skipped", "cancelled": "canceled"}
GITLAB_RESULT = {"success": "passed", "failed": "failed", "canceled": "canceled", "skipped": "skipped"}


def snapshot(forge, pid):
    """The pipeline and its jobs, the same shape from either host."""
    if isinstance(forge, hub_forge.GitHub):
        r = forge.workflow_run(pid)
        # A first-time contributor's run waits for a maintainer before any
        # job starts. GitHub says so in its conclusion, the status being
        # completed: it isn't over, nor failed.
        waits = r.get("conclusion") == "action_required" or r["status"] == "action_required"
        done = r["status"] == "completed" and not waits
        return {
            "id": pid,
            "url": r["html_url"],
            "name": r.get("name") or r.get("display_title") or f"run {pid}",
            "ref": r.get("head_branch") or "",
            "sha": r.get("head_sha") or "",
            "status": "action required" if waits else r["status"].replace("_", " "),
            "result": GITHUB_RESULT.get(r.get("conclusion"), "failed") if done else None,
            "approval": waits,
            "jobs": forge.run_jobs(pid),
        }
    p = forge.pipeline(pid)
    result = GITLAB_RESULT.get(p["status"])
    return {
        "id": pid,
        "url": p["web_url"],
        "name": p.get("name") or f"pipeline {pid}",
        "ref": p.get("ref") or "",
        "sha": p.get("sha") or "",
        "status": p["status"].replace("_", " "),
        "result": result,
        "approval": False,
        "jobs": forge.pipeline_jobs(pid),
    }


once = hub_watch.once


def title(forge, snap):
    return f"{forge.project.rsplit('/', 1)[-1]} {snap['ref'] or snap['name']}"


def report(forge, snap, state, until, note):
    """Prints what is new since the last poll. Returns why the watch is over
    ("finished" or "stopped"), or None to go on. `note(title, message)`
    puts a row in the Agents tray."""
    groups = stages(snap["jobs"])
    tail = f" | {progress(groups)}" if groups else ""
    # Stages that started or finished before this session first looked are
    # not news; the [watch] line's progress already shows them.
    first = not state.get("seen")
    state["seen"] = True

    if snap["approval"] and once(state, "run:approval"):
        emit("manual", f"workflow run \"{flat(snap['name'], 120)}\" needs a maintainer's approval to run "
                       f"id=run:{snap['id']} {snap['url']}{tail}")
        note(title(forge, snap), "Workflow run needs approval to run")

    finished = snap["result"] is not None
    for g in groups:
        if g["started"] and once(state, f"stage:{g['name']}:started") and not (first or finished):
            emit("stage", f"{g['name']} started | {progress(groups, g['name'])}")
        if g["done"] and once(state, f"stage:{g['name']}:done") and not (first or finished):
            emit("stage", f"{g['name']} {g['status']} | {progress(groups, g['name'])}")

    stop_on = None
    for j in snap["jobs"]:
        optional = " (allowed to fail)" if j["allow_failure"] else ""
        if j["status"] == "failed" and once(state, f"{j['id']}:failed"):
            emit("failed", f"{j['name']}{optional} id={j['id']} {j['url']}{tail}")
        if j["status"] == "failed" and not j["allow_failure"] and stop_on is None:
            stop_on = j
        if j["status"] == "manual" and once(state, f"{j['id']}:manual"):
            what = ("is waiting for a deployment approval" if isinstance(forge, hub_forge.GitHub)
                    else "is waiting for someone to run it")
            optional = " (optional)" if j["allow_failure"] else ""
            emit("manual", f"{j['name']}{optional} {what} id={j['id']} {j['url']}{tail}")
            note(title(forge, snap), f"{j['job']} {what}")

    if finished:
        if once(state, f"pipeline:{snap['result']}"):
            counted = [j for j in snap["jobs"] if not j["allow_failure"]]
            failed = [j["name"] for j in counted if j["status"] == "failed"]
            detail = f", {len(failed)} of {len(counted)} jobs failed: {', '.join(failed)}" if failed else ""
            emit("pipeline", f"{snap['result']} \"{flat(snap['name'], 120)}\" on {snap['ref']} at {snap['sha'][:8]}"
                             f"{duration(snap['jobs'])}{detail} {snap['url']}{tail}")
            note(title(forge, snap), f"Pipeline {snap['result']}")
        return "finished"
    if until == "fails" and stop_on is not None:
        if once(state, "stopped"):
            emit("stopped", f"{stop_on['name']} failed, so the watch ends as asked (until it fails) "
                            f"id={stop_on['id']} {stop_on['url']}{tail}")
            note(title(forge, snap), f"Pipeline failing: {stop_on['job']} failed")
        return "stopped"
    return None


# ------------------------------------------------------------------ state

def base_path(forge, pid, ref):
    target = str(pid) if pid else f"@{ref}"
    return hub_watch.cache_base("pipeline-watch", f"{forge.host}_{forge.project}_{target}", safe="A-Za-z0-9_.@-")


def session_state(base, session):
    """The state file for this session. Other sessions' files for the same
    target go, so a new session starts clean, but not those of a session
    still watching it: the lock is per session, so two may watch at once."""
    live = [old for old in hub_watch.state_files(base) if watching(base, old.name[len(base.name) + 1:-len(".json")])]
    return hub_watch.session_state(base, session, keep=live)


def watching(base, session):
    """Whether a watcher holds `session`'s lock on the target right now. The
    lock file of a watcher that has gone is left where it is: only a holder
    may remove one (files.try_lock), and each watcher removes its own as it
    ends."""
    return files.lock_held(Path(f"{base}.{session}.lock"))


load_state = hub_watch.load_state
save_state = hub_watch.save_state


# ------------------------------------------------------------------ main

def main(argv=None):
    stops.exit_on_sigterm(LOG)
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("target", help="pipeline URL, or host/project@ref")
    ap.add_argument("--until", choices=("finished", "fails"), default="finished",
                    help="stop when the pipeline finishes (default), or at the first failed job")
    ap.add_argument("--forge", choices=tuple(FORGES), help="which host a self-managed name in host/project@ref is")
    ap.add_argument("--interval", type=int, default=INTERVAL, help=f"seconds between polls (default {INTERVAL})")
    ap.add_argument("--session", help="watch session id; reuse it on every re-arm (required unless --once)")
    ap.add_argument("--once", action="store_true", help="poll once and print events; no lock, state not saved, no notes")
    args = ap.parse_args(argv)
    if not args.once and not args.session:
        ap.error("--session is required unless --once")
    if args.interval < 5:
        ap.error("--interval must be at least 5 seconds")
    if not args.once and stops.stopped_by_user([sys.argv[0], *(sys.argv[1:] if argv is None else argv)], LOG):
        emit("unwatched", "stopped by the user from Monitors; do not re-arm")
        return 0

    try:
        forge, pid, ref = parse_target(args.target, args.forge)
    except SetupError as e:
        return give_up(args, "setup", str(e))
    problem = forge.problem()
    if problem:
        return give_up(args, "setup", problem)

    if args.once:
        return watch(args, forge, pid, ref, None)
    base = base_path(forge, pid, ref)
    # One watcher per session, so a re-arm that overlaps the old one can't
    # tell an event twice.
    lock_path = Path(f"{base}.{args.session}.lock")
    lock = hub_watch.take_lock(lock_path)
    if lock is None:
        emit("busy", f"{args.target} is already being watched by session {args.session}")
        return 2
    with lock:
        try:
            return watch(args, forge, pid, ref, session_state(base, args.session))
        finally:
            # Removed while still held, so no other session needs to.
            lock_path.unlink(missing_ok=True)


def watch(args, forge, pid, ref, path):
    """Polls until the watch is over; `path` is the session's state file,
    None with --once."""
    poller = Poller(args, forge, path)
    resumed = bool(poller.state.get("pipeline"))
    try:
        # A network blip at a re-arm is waited out, not told as [setup].
        snap = hub_watch.first_call(lambda: poller.first_poll(pid, ref), poller.log,
                                    waits=() if args.once else hub_watch.FIRST_CALL_WAITS)
    except SetupError as e:
        return give_up(args, "setup", str(e))
    except AuthError as e:
        return give_up(args, "auth", f"{forge.login_hint()} ({e})")
    except (ApiError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError, AttributeError) as e:
        poller.log.error("first poll failed", err=e)
        return give_up(args, "setup", f"cannot read the pipeline on {forge.host} through {forge.cli}: {e}")
    poller.attached(snap, resumed)

    while True:
        over = poller.tell(snap) if snap is not None else None
        if over:
            poller.log.info("watch ended", why=over, result=snap["result"])
            return 0
        if args.once:
            return 0
        time.sleep(args.interval)
        try:
            snap = poller.poll()
        except AuthError as e:
            poller.log.error("token refused", err=e)
            return give_up(args, "auth", f"{forge.login_hint()} ({e})")


class Poller:
    """One watch's state, and the failures it has counted in a row."""

    def __init__(self, args, forge, path):
        self.args, self.forge, self.path = args, forge, path
        self.state = (load_state(path) if path else None) or {"events": set()}
        self.log = LOG.child(target=args.target, session=args.session)
        self.failures = self.unreported = 0
        # Failed polls in a row before [error] tells the user. This reads
        # pr-babysit's "Warn after failed checks" on purpose: Settings has no
        # pipeline-watch section, so one value serves both watchers until a
        # key of its own gets a row in ghostty/settings/catalog.ts. A fraction
        # means the next whole poll.
        self.error_after = math.ceil(setting("prBabysit.errorAfter", 5, 1, 20))

    def first_poll(self, pid, ref):
        """The pipeline this session watches, found once and kept, so a
        re-arm keeps watching it rather than a newer one, and its first
        snapshot."""
        if not self.state.get("pipeline"):
            self.state["pipeline"] = pid or resolve(self.forge, ref)
        return snapshot(self.forge, self.state["pipeline"])

    def attached(self, snap, resumed):
        args, groups = self.args, stages(snap["jobs"])
        emit("watch", f"{'resumed' if resumed else 'attached'} {snap['url']} \"{flat(snap['name'], 80)}\" "
                      f"on {snap['ref']} at {snap['sha'][:8]}, {snap['status']}, "
                      f"until it {'fails' if args.until == 'fails' else 'finishes'}, polling every {args.interval}s"
                      f"{f' | {progress(groups)}' if groups else ''}")
        self.log.info("watch started", pipeline=self.state["pipeline"], until=args.until, interval=args.interval,
                      once=args.once)

    def note(self, title, message):
        if not self.args.once:
            tray_notes.tray_note(title, message, self.log)

    def tell(self, snap):
        """Reports what is new and saves the state. Returns why the watch is
        over, or None to go on."""
        try:
            over = report(self.forge, snap, self.state, self.args.until, self.note)
            if self.path:
                save_state(self.path, self.state)
            self.unreported = 0
            return over
        # A job of an unexpected shape, or a state file that can't be
        # written, is tried again next poll, not a crash, and told as
        # [error] when it keeps failing.
        except (OSError, *hub_watch.SHAPE) as e:
            self.unreported += 1
            hub_watch.poll_failed(emit, self.log, self.unreported, self.error_after, e, "report failed")
            return None

    def poll(self):
        """The next snapshot, or None when the poll failed and will be tried
        again. A refused login is raised: retrying can't fix it."""
        try:
            started = time.monotonic()
            snap = snapshot(self.forge, self.state["pipeline"])
            self.failures = 0
            if self.log.enabled("debug"):
                self.log.debug("poll done", ms=round((time.monotonic() - started) * 1000), status=snap["status"])
            return snap
        # Off the network, a 5xx, or a body of an unexpected shape: retried.
        except hub_watch.RETRYABLE as e:
            self.failures += 1
            hub_watch.poll_failed(emit, self.log, self.failures, self.error_after, e)
            return None


if __name__ == "__main__":
    sys.exit(main())
