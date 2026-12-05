"""What pr-babysit's watcher (watch_pr.py) and approver (approval.py) share,
so neither loads the other: where a babysit keeps its files, the facts the
session saves with --set, and the [approval] events the watcher tells the
session about its settled proposals."""

import json
from pathlib import Path
from typing import NamedTuple

from agent_hub import approvals, files
from agent_hub import watch as hub_watch

LOGGER = approvals.LOGGER


def pr_key(forge, number):
    """The PR as proposals name it: host/project#number."""
    return f"{forge.host}/{forge.project}#{number}"


def pr_base(forge, number):
    return hub_watch.cache_base("pr-babysit", f"{forge.host}_{forge.project}_{number}")


# ------------------------------------------------------------ notes

# What the agent records with --set. A file apart from the state, because the
# running watcher rewrites the state on every poll and would undo a --set.
# base and base_remote: the branch the PR merges into, and the PR repo's own remote
# (a fork's being elsewhere); the watcher saves them, so a push lists only
# the branch's own commits.
NOTE_KEYS = ("lease_sha", "worktree", "clone", "branch", "remote", "base", "base_remote")


def notes_path(base, session):
    return Path(f"{base}.{session}.notes.json")


def load_notes(path):
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if k in NOTE_KEYS and isinstance(v, str)}


def set_notes(path, pairs):
    for pair in pairs:
        key, sep, _ = pair.partition("=")
        if not sep or key not in NOTE_KEYS:
            raise ValueError(f"--set takes KEY=VALUE with KEY one of {', '.join(NOTE_KEYS)}: {pair!r}")
    path.parent.mkdir(parents=True, exist_ok=True)
    # The agent's --set and the watcher saving the branch and remote can run
    # at once; read, change and write under one lock, so neither loses the
    # other's keys.
    with files.locked(f"{path}.lock"):
        notes = load_notes(path)
        for pair in pairs:
            key, _, value = pair.partition("=")
            if value:
                notes[key] = value
            else:
                notes.pop(key, None)
        files.write_atomic(path, json.dumps(files.stamp_session(notes)))
    return notes


def show_notes(notes):
    return ", ".join(f"{k} {notes[k]}" for k in NOTE_KEYS if k in notes)


# ------------------------------------------------------------ outcomes

class Outcome(NamedTuple):
    """One [approval] event. `ran` is true when the approval ran on the PR (a
    push, a reply, a retry), so the watcher polls it again at once rather
    than show the old head for up to a poll."""
    text: str
    ran: bool = False


def outcomes(key, session, tell=None):
    """Settled proposals of this babysit that the session hasn't heard about,
    as Outcomes. Each is reported once; settled ones other than failures then
    leave, a failure staying in the tray until it's proposed again or
    dismissed. `tell` gets each Outcome before its proposal is removed or
    saved as told: a watcher stopped in between tells it again on the next
    check, where telling after would lose it."""
    events = []
    for p in approvals.every():
        if not isinstance(p, dict) or not isinstance(p.get("pr"), dict) \
                or p["pr"].get("key") != key or p.get("session") != session:
            continue
        # One proposal that can't be read or settled mustn't cost the others
        # their events.
        pid = str(p.get("id"))
        try:
            event = outcome(p, tell)
        # SystemExit with a message is path_of() refusing an id that isn't
        # one. One with a code is the watcher ending (stdout closed, SIGTERM
        # from a re-arm) while it told this: that must end it, not be told
        # as a proposal that can't be read.
        except SystemExit as e:
            if e.code is None or isinstance(e.code, int):
                raise
            event = None
            if first_time("unreadable", pid):
                LOGGER.warning("proposal unreadable", id=pid, err=e)
                event = Outcome(f"proposal {pid} can't be read ({type(e).__name__}: {e}); "
                                f"dismiss it with approval.py dismiss {pid}")
                if tell:
                    tell(event)
        except (KeyError, TypeError, AttributeError) as e:
            event = None
            if first_time("unreadable", pid):
                LOGGER.warning("proposal unreadable", id=pid, err=e)
                event = Outcome(f"proposal {pid} can't be read ({type(e).__name__}: {e}); "
                                f"dismiss it with approval.py dismiss {pid}")
                if tell:
                    tell(event)
        except OSError as e:
            # Told once its file is settled, so the next check tries again.
            event = None
            if first_time("unsettled", pid):
                LOGGER.warning("outcome not settled", id=pid, err=e)
        if event:
            events.append(event)
    return events


def _babysits(p):
    """Whether pr-babysit's approval.py proposed it (another skill's, such
    as the review's comments, is that skill's to settle)."""
    script = p.get("script")
    return not isinstance(script, str) or Path(script).parent.parent.name == "pr-babysit"


def expire(key, why):
    """Removes the PR's pending, failed and handed-back proposals, from every
    babysit session, once the PR merged or closed and none of them can still
    apply (a move or drop handed back would otherwise wait on a watcher that
    has ended).
    One being approved right now is left to finish. Returns the ids removed."""
    gone = []
    for p in approvals.every():
        if not isinstance(p, dict) or not isinstance(p.get("pr"), dict) \
                or p["pr"].get("key") != key or p.get("status") not in ("pending", "failed", "handed"):
            continue
        if not _babysits(p):
            continue
        pid = str(p.get("id"))
        try:
            if approvals.remove(pid):
                gone.append(pid)
                LOGGER.info("proposal expired", id=pid, kind=p.get("kind"), why=why)
        # SystemExit with a message is path_of() refusing an id that isn't
        # one; one with a code is the watcher ending, which must go on.
        except SystemExit as e:
            if e.code is None or isinstance(e.code, int):
                raise
            LOGGER.warning("proposal not expired", id=pid, err=e)
        except OSError as e:
            LOGGER.warning("proposal not expired", id=pid, err=e)
    return gone


# What outcomes() has warned about, for the watcher's life, as it checks
# every couple of seconds.
WARNED = set()


def first_time(*what):
    if what in WARNED:
        return False
    WARNED.add(what)
    return True


def outcome(p, tell=None):
    """The Outcome for one settled proposal, or None, and the proposal saved
    as reported or removed, after `tell` has had the Outcome."""
    if p.get("status") == "pending" or p.get("reported"):
        if p.get("reported") and p.get("status") != "failed":
            approvals.remove(p["id"])
        return None
    r = p.get("result") or {}
    what = f"{p['kind']} {p['id']} ({p['title']})"
    event = None
    if p["status"] == "done":
        edited = f" with the {p['kind']} as the user edited it" if p.get("edited") else ""
        event = Outcome(f"{what} approved{edited}: {r.get('message', '')}", ran=True)
    elif p["status"] == "failed":
        event = Outcome(f"{what} failed: {r.get('message', '')}. Work out why, fix what you can, and propose it again")
    elif p["status"] == "rejected":
        event = Outcome(f"{what} rejected by the user; keep it for the briefing")
    elif p["status"] == "handed" and p["kind"] == "move":
        event = Outcome(f"{what} approved: rebase {p['local']} onto {p['onto']} "
                        f"(git rebase --onto {p['onto']} {p['lease']}), "
                        "run lint and tests, save the new lease_sha, then propose the push")
    elif p["status"] == "handed":
        shas = " ".join(s[:7] for s in r.get("drop", []))
        event = Outcome(f"{what} approved without {shas}: drop those commits from {p['local']}, "
                        "run lint and tests, then propose the push again")
    def told():
        if tell and event:
            tell(event)

    if p["status"] == "failed":
        return event if mark_reported(p, told) else None
    # One being approved right now keeps its file, and is told next time.
    return event if approvals.remove(p["id"], before=told) else None


def mark_reported(p, before=None):
    """Saves a failed proposal as told, under its lock, so the user pressing
    Again in the tray meanwhile isn't undone. False when that approval is
    running, or the proposal changed since it was read: what to tell then is
    its new outcome."""
    with approvals.locked(p["id"]) as mine:
        now = approvals.load(p["id"]) if mine else None
        if not now or now.get("status") != "failed" or now.get("result") != p.get("result") or now.get("reported"):
            return False
        if before:
            before()
        now["reported"] = True
        approvals.save(now)
        return True
