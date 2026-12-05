#!/usr/bin/env python3
"""watch_logs: stream a service's logs and print only the lines worth acting on.

Built to run under Claude Code's Monitor tool, where every stdout line becomes
a notification. So the output is filtered, de-duplicated and rate limited, and
the script reconnects on its own when a container restarts or pods roll.

Usage:
  watch_logs.py docker CONTAINER [CONTAINER ...] [options]
  watch_logs.py k8s --context CTX -n NS (--deployment NAME | -l SELECTOR) [options]

Options:
  --match REGEX     extra pattern to report (repeatable), tagged [match]
  --only-match      report only --match patterns, not the default error set
  --ignore REGEX    drop lines matching this (repeatable)
  --since TIME      start point: RFC3339 timestamp or duration like 5m (default: now)
  --dedup SECONDS   suppress repeats of the same message for this long (default 120)

Output lines:
  [watch] ...       attach, detach, reconnect notices
  [status] ...      container/pod state changes (exit, restart, CrashLoopBackOff)
  [error] SRC: ...  a default error pattern matched
  [match] SRC: ...  a --match pattern matched
  [repeat] ...      a suppressed message, with how often it repeated
  [unwatched] ...   the user stopped this watch from Monitors; it exits
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import Counter, deque
from datetime import datetime, timedelta, timezone
from pathlib import Path

# The skills share the plugin's lib/py, found from this file's real path.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "lib" / "py"))
from agent_hub import stops
from agent_hub.log import logger
from agent_hub.settings import setting

LOG = logger("watch_logs")

ERROR_RE = re.compile(
    r"\b(error|exception|traceback|fatal|panic|critical|unhandled|uncaught"
    r"|failed|failure|refused|timed? ?out|deadlock|oom|out of memory|killed"
    r"|segmentation fault|stack ?trace)\b"
    r"|(?-i:\b[A-Z]\w*(?:Error|Exception))(?::|$)"
    r'|"level"\s*:\s*"(error|fatal|critical)"'
    r"|\blevel=(error|fatal|crit)"
    r'|\b(status|code)[=:"\s]+5\d\d\b'
    r'|"\s5\d\d\s',
    re.IGNORECASE,
)
# Lines that contain an error word but report success.
BENIGN_RE = re.compile(
    r"\b(0|no) (errors?|failures?)\b|\berrors?[=:]\s*(0|nil|none|null|\[\])\b",
    re.IGNORECASE,
)
# Stack trace continuation lines, kept with the error that started them.
CONTINUATION_RE = re.compile(r"^(\s+\S|at |Caused by|File \"|\.\.\. \d+ more)")
# The unindented line naming the exception, which ends a Python trace and
# starts a Java one: "KeyError: 'id'", "java.lang.IllegalStateException: closed".
EXCEPTION_LINE_RE = re.compile(r"^(?:[a-z_]\w*\.)*[A-Z]\w*(?:Error|Exception)(?::|$)")
# The hub's Settings panel (its Log watcher section) keeps these limits and
# --dedup's default. Counts of lines and characters: a fraction from Settings
# is rounded down.
MAX_CONTINUATION = int(setting("logger.traceLines", 15, 0, 100))
MAX_LINE = int(setting("logger.lineChars", 400, 80, 2000))
FLOOD_WINDOW = 10
# Messages remembered for de-duplication at most. A service that logs a new
# message every line (an id the normalizer misses) would otherwise grow the
# table for as long as the watch runs; the longest unseen ones go first.
MAX_SEEN = 5000
FLOOD_LIMIT = setting("logger.floodLimit", 25, 5, 200)
POD_POLL = 20
# A docker or kubectl call that hangs (daemon wedged, API server unreachable)
# must not stop the watch for good.
RUN_TIMEOUT = 30
DOCKER_RETRY = 3
# kubectl logs failing at once (expired login, RBAC) is retried with a
# doubling wait; a stream that stayed up this long was working.
RECONNECT_FIRST = 5
RECONNECT_MOST = 120
STREAM_OK = 60

out_lock = threading.Lock()


def emit(line):
    with out_lock:
        try:
            print(line[:MAX_LINE] if len(line) > MAX_LINE else line, flush=True)
        except BrokenPipeError:
            # Nobody reads any more (the Monitor is gone): exit, as
            # agent_hub.watch's emitter does, rather than die on a trace.
            LOG.info("monitor gone")
            os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
            os._exit(0)
    if LOG.enabled("debug"):
        LOG.debug("event", text=line[:MAX_LINE])


def now_utc():
    return datetime.now(timezone.utc)


def rfc3339(dt):
    # A timestamp with no offset is taken as local time, as astimezone() does.
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def rfc3339_nano(dt):
    """For docker logs --since, which takes the fraction too: cut to whole
    seconds, a re-attach would read the last second before it again."""
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def parse_since(value):
    if not value:
        return now_utc()
    m = re.fullmatch(r"(\d+)([smh])", value)
    if m:
        unit = {"s": "seconds", "m": "minutes", "h": "hours"}[m.group(2)]
        return now_utc() - timedelta(**{unit: int(m.group(1))})
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def normalize(text):
    """Collapse ids, numbers and timestamps so repeats of one message match."""
    text = re.sub(r"\b[0-9a-f]{8}-[0-9a-f-]{27}\b", "<uuid>", text, flags=re.IGNORECASE)
    text = re.sub(r"\b[0-9a-f]{12,}\b", "<hex>", text, flags=re.IGNORECASE)
    # Short hashes and ids (git's 7-char abbrevs, 8-char trace ids) only when
    # they mix letters and digits, so plain words and numbers are left alone.
    text = re.sub(r"\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,11}\b", "<hex>", text, flags=re.IGNORECASE)
    text = re.sub(r"\d+", "<n>", text)
    return text


class Filter:
    def __init__(self, args):
        self.match = [re.compile(p, re.IGNORECASE) for p in args.match]
        self.ignore = [re.compile(p, re.IGNORECASE) for p in args.ignore]
        self.only_match = args.only_match
        self.dedup = args.dedup
        self.seen = {}  # normalized message -> [first_time, suppressed_count]
        self.window_start = time.monotonic()
        self.window_count = 0
        self.flood_dropped = 0
        self.continuing = {}  # source -> (remaining continuation lines, print them)
        self.lock = threading.Lock()

    def classify(self, text):
        for p in self.match:
            if p.search(text):
                return "match"
        if not self.only_match and ERROR_RE.search(text) and not BENIGN_RE.search(text):
            return "error"
        return None

    def feed(self, source, text):
        text = text.rstrip()
        if not text or any(p.search(text) for p in self.ignore):
            return
        with self.lock:
            tag = self.classify(text)
            # (lines left, whether to print them): a trace whose error was
            # suppressed as a repeat is swallowed rather than printed.
            left, keep = self.continuing.get(source, (0, False))
            exception_line = EXCEPTION_LINE_RE.match(text)
            if left and tag != "match" and (CONTINUATION_RE.match(text) or exception_line):
                # Right after the error, the exception line opens a Java trace;
                # after stack lines, it is the last line of a Python one.
                ends = exception_line and left < MAX_CONTINUATION
                self.continuing[source] = (0, False) if ends else (left - 1, keep)
                if keep:
                    self._send(f"    {text.strip()}")
                return
            if tag is None:
                self.continuing[source] = (0, False)
                return
            key = (tag, normalize(text))
            entry = self.seen.get(key)
            t = time.monotonic()
            if entry and t - entry[0] < self.dedup:
                entry[1] += 1
                # Seen again, so it is the last to be forgotten at MAX_SEEN.
                self.seen[key] = self.seen.pop(key)
                self.continuing[source] = (MAX_CONTINUATION, False)
                return
            if entry and entry[1]:
                if self._send(f"[repeat] x{entry[1] + 1} in last {self.dedup}s: {text}"):
                    self.remember(key, t)
                self.continuing[source] = (MAX_CONTINUATION, False)
                return
            self.continuing[source] = (MAX_CONTINUATION, True) if tag == "error" else (0, False)
            # Only one told counts as seen: one the flood limit dropped is
            # told fresh next time, not as a repeat of what was never seen.
            if self._send(f"[{tag}] {source}: {text}"):
                self.remember(key, t)

    def remember(self, key, t):
        """Starts key's window at t, newest last, so the oldest go first once
        there are MAX_SEEN."""
        self.seen.pop(key, None)
        self.seen[key] = [t, 0]
        while len(self.seen) > MAX_SEEN:
            del self.seen[next(iter(self.seen))]

    def _window(self, t):
        """A new flood window once the last is over, telling what it dropped."""
        if t - self.window_start > FLOOD_WINDOW:
            if self.flood_dropped:
                emit(f"[watch] flood: dropped {self.flood_dropped} lines in {FLOOD_WINDOW}s")
            self.window_start, self.window_count, self.flood_dropped = t, 0, 0

    def _send(self, line):
        """Whether the line went out: past FLOOD_LIMIT in a window it's dropped."""
        self._window(time.monotonic())
        self.window_count += 1
        if self.window_count > FLOOD_LIMIT:
            self.flood_dropped += 1
            return False
        emit(line)
        return True

    def notice(self, line):
        """A [watch] line, counted against the flood limit like any other."""
        with self.lock:
            self._send(line)

    def flush_repeats(self):
        """Report messages that kept repeating after their first report, and
        forget those whose window passed with no repeat: one seen again after
        that is reported fresh either way."""
        with self.lock:
            t = time.monotonic()
            # A burst followed by silence still says what it dropped.
            self._window(t)
            for key, entry in list(self.seen.items()):
                if t - entry[0] < self.dedup:
                    continue
                if entry[1]:
                    self._send(f"[repeat] x{entry[1]} in last {self.dedup}s: {key[1]}")
                    entry[0], entry[1] = t, 0
                else:
                    del self.seen[key]


def stream(cmd, source, filt):
    with subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace"
    ) as proc:
        for line in proc.stdout:
            filt.feed(source, line)
    return proc.returncode


# The last failure logged for each command, so one retried every few seconds
# logs at warn once and at debug after that.
last_failure = {}


def run(cmd):
    """(exit code, stdout, stderr). A timeout reads as 124 and a missing
    program as 127, the shell's codes, with the reason as stderr."""
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=RUN_TIMEOUT)
        code, out, err = r.returncode, r.stdout.strip(), r.stderr.strip()
    except subprocess.TimeoutExpired:
        code, out, err = 124, "", f"timed out after {RUN_TIMEOUT}s"
    except OSError as e:
        code, out, err = 127, "", str(e)
    if code:
        what = " ".join(cmd[:3])
        level = "debug" if last_failure.get(what) == err else "warn"
        last_failure[what] = err
        LOG.log(level, "command failed", cmd=cmd, exit=code, err=err[-4000:])
    return code, out, err


# --- docker -----------------------------------------------------------------


class DockerError(Exception):
    """docker could not say whether the container exists: daemon down, no
    docker, a timeout, or output it did not expect."""


NOT_FOUND_RE = re.compile(r"no such (object|container)", re.IGNORECASE)


def docker_state(container):
    code, out, err = run(
        ["docker", "inspect", "-f",
         "{{.State.Status}}|{{.State.ExitCode}}|{{.RestartCount}}|{{.State.OOMKilled}}",
         container]
    )
    if code:
        if NOT_FOUND_RE.search(err):
            return None
        raise DockerError(err.splitlines()[-1] if err else f"docker inspect exit {code}")
    try:
        status, exit_code, restarts, oom = out.split("|")
        return {"status": status, "exit": exit_code, "restarts": int(restarts), "oom": oom == "true"}
    except ValueError:
        LOG.warning("inspect unreadable", id=container, out=out[:200])
        raise DockerError(f"unexpected docker inspect output: {out[:200]!r}") from None


def watch_container(container, since, filt):
    told = None  # why the container can't be watched, as last told, so a retry loop tells it once
    # Streams in a row that failed at once with the container still running
    # (a logging driver docker logs can't read): backed off and told once,
    # rather than "attached" every two seconds.
    quick = 0
    while True:
        try:
            state = docker_state(container)
        except DockerError as e:
            if told != str(e):
                told = str(e)
                emit(f"[watch] {container}: docker failed, retrying: {e}")
            time.sleep(DOCKER_RETRY)
            continue
        if state is None:
            if told != "missing":
                told = "missing"
                emit(f"[status] {container}: container not found, waiting for it")
            time.sleep(DOCKER_RETRY)
            continue
        told = None
        if state["status"] != "running":
            # Stopped while a failing stream was backed off: said once, as
            # a stop after a stream is.
            if quick:
                quick = 0
                emit(f"[status] {container}: {state['status']}")
            time.sleep(2)
            continue
        if not quick:
            emit(f"[watch] attached to {container} (since {rfc3339(since)})")
        started = time.monotonic()
        restarts = state["restarts"]
        code = stream(["docker", "logs", "-f", "--since", rfc3339_nano(since), container], container, filt)
        since = now_utc()
        try:
            state = docker_state(container)
        except DockerError:
            # Told by the next pass round the loop.
            state = {"status": "running"}
        if state is None:
            emit(f"[status] {container}: container removed")
        elif state["status"] == "running" and state.get("restarts", restarts) > restarts:
            emit(f"[status] {container}: restarted ({state['restarts']} total)")
        elif state["status"] != "running":
            oom = " (OOM killed)" if state["oom"] else ""
            emit(f"[status] {container}: {state['status']}, exit code {state['exit']}{oom}")
        elif code and time.monotonic() - started < STREAM_OK:
            quick += 1
            if quick == 1:
                emit(f"[watch] {container}: docker logs fails as soon as it starts (exit {code}) while it runs, retrying")
            LOG.warning("log stream ended at once", id=container, tries=quick)
            time.sleep(min(RECONNECT_FIRST * 2 ** (quick - 1), RECONNECT_MOST))
            continue
        quick = 0
        time.sleep(2)


def watch_container_or_say(container, since, filt):
    """A container's watch thread. One that stops on an error is told, so the
    watch doesn't go quiet on that container while the others carry on."""
    try:
        watch_container(container, since, filt)
    except Exception as e:
        LOG.error("container watch died", id=container, err=e)
        emit(f"[watch] {container}: the watch on it stopped ({type(e).__name__}: {e}); re-arm to watch it again")


def run_docker(args, filt):
    since = parse_since(args.since)
    threads = [
        threading.Thread(target=watch_container_or_say, args=(c, since, filt), daemon=True)
        for c in args.containers
    ]
    for t in threads:
        t.start()
    while True:
        time.sleep(15)
        filt.flush_repeats()


# --- kubernetes -------------------------------------------------------------


def kubectl(args, *rest):
    config = ["--kubeconfig", args.kubeconfig] if getattr(args, "kubeconfig", None) else []
    return ["kubectl", *config, "--context", args.context, "-n", args.namespace, *rest]


# A deployment or context that doesn't exist won't appear by waiting; any
# other failure (off the VPN, an expired login, a timeout) may pass.
GONE_RE = re.compile(r"NotFound|not found|does not exist", re.IGNORECASE)


def resolve_selector(args):
    if args.selector:
        return args.selector
    told, wait = None, RECONNECT_FIRST
    while True:
        code, out, err = run(kubectl(args, "get", "deploy", args.deployment, "-o",
                                     "jsonpath={.spec.selector.matchLabels}"))
        if not code and out:
            labels = json.loads(out)
            return ",".join(f"{k}={v}" for k, v in labels.items())
        if not code or GONE_RE.search(err):
            # On stdout, as every event is: the Monitor reads nothing else.
            # [setup]: it exits, and the skill doesn't re-arm a watch that
            # can't start.
            emit(f"[setup] cannot read deployment {args.deployment}: {err or 'no selector'}")
            LOG.error("deployment unreadable", id=args.deployment, err=err or "no selector")
            sys.exit(1)
        reason = err.splitlines()[-1] if err else f"exit {code}"
        if reason != told:
            emit(f"[watch] cannot reach {args.context}: {reason}, retrying")
            told = reason
        time.sleep(wait)
        wait = min(wait * 2, RECONNECT_MOST)


def pod_states(args, selector):
    code, out, _ = run(kubectl(args, "get", "pods", "-l", selector, "-o", "json"))
    if code:
        return None
    try:
        items = json.loads(out)["items"]
    except (ValueError, KeyError, TypeError) as e:
        # Read as a failed call: the next poll asks again.
        LOG.warning("pod list unreadable", err=e, out=out[:200])
        return None
    pods = {}
    for item in items:
        # One pod of an unexpected shape mustn't cost the others their
        # states; it's left out, and said once in the log.
        try:
            name, pod = pod_state(item)
        except (KeyError, TypeError, AttributeError) as e:
            said = f"{type(e).__name__}: {e}"
            if said not in UNREADABLE_PODS:
                UNREADABLE_PODS.add(said)
                LOG.warning("pod unreadable", err=said, item=json.dumps(item)[:200])
            continue
        pods[name] = pod
    return pods


# What pod_states() has warned about, for the watcher's life, as it polls
# every few seconds.
UNREADABLE_PODS = set()


def pod_state(item):
    """(name, state) for one item of kubectl's pod list."""
    name = item["metadata"]["name"]
    if not isinstance(name, str):
        raise TypeError(f"pod name is {type(name).__name__}")
    restarts, reasons, instances = 0, set(), {}
    for cs in item.get("status", {}).get("containerStatuses", []):
        restarts += cs.get("restartCount", 0)
        # Which run of the container is up: a restart or a new id is another,
        # and when it started says whether a stream began before it.
        started = cs.get("state", {}).get("running", {}).get("startedAt")
        instances[cs.get("name")] = (cs.get("restartCount", 0), cs.get("containerID"), started)
        for key in ("waiting", "terminated"):
            reason = cs.get("state", {}).get(key, {}).get("reason")
            if reason and reason != "Completed":
                reasons.add(reason)
    spec = item.get("spec", {})
    containers = len(spec.get("containers", [])) + len(spec.get("initContainers", []))
    return name, {"restarts": restarts, "reasons": reasons, "phase": item.get("status", {}).get("phase"),
                  "uid": item["metadata"].get("uid"), "containers": containers, "instances": instances}


def renewed_containers(old, new, stream_from=None):
    """The (pod, container) keys whose run changed between two pod states:
    restarted, or with a new id; (pod, None) for a pod made again, all of
    its containers. kubectl follows one run of a container, so these are
    the ones a stream no longer reads. A run that started before the stream
    (`stream_from`, a UTC datetime) is the one it reads, so isn't."""
    out = set()
    for n in new.keys() & old.keys():
        if new[n].get("uid") != old[n].get("uid"):
            out.add((n, None))
            continue
        was = old[n].get("instances", {})
        for c, (count, cid, started) in new[n].get("instances", {}).items():
            if c not in was or (count, cid) == tuple(was[c][:2]):
                continue
            at = _utc(started)
            if stream_from and at and at < stream_from:
                continue
            out.add((n, c))
    return out


def _utc(text):
    """A Kubernetes time (2026-12-05T10:00:00Z) as a UTC datetime, or None."""
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def report_pod_changes(old, new):
    for name in sorted(new.keys() - old.keys()):
        emit(f"[status] pod added: {name} ({new[name]['phase']})")
    for name in sorted(old.keys() - new.keys()):
        emit(f"[status] pod gone: {name}")
    for name in sorted(new.keys() & old.keys()):
        a, b = old[name], new[name]
        if b["restarts"] > a["restarts"]:
            emit(f"[status] {name}: restarted ({b['restarts']} total)")
        for reason in sorted(b["reasons"] - a["reasons"]):
            emit(f"[status] {name}: {reason}")


def run_k8s(args, filt):
    # Without kubectl, -l would crash on its first stream and --deployment
    # retry "cannot reach" for ever: say it once and end.
    if not shutil.which("kubectl"):
        emit("[setup] cannot watch: kubectl is not installed. Install it, then start the watcher again.")
        LOG.error("kubectl missing", cmd=["kubectl"])
        sys.exit(1)
    selector = resolve_selector(args)
    since = parse_since(args.since)
    pods = pod_states(args, selector)
    wait = RECONNECT_FIRST
    while pods is None:
        if wait == RECONNECT_FIRST:
            emit(f"[watch] cannot reach {args.context}: its pods can't be listed, retrying")
        time.sleep(wait)
        wait = min(wait * 2, RECONNECT_MOST)
        pods = pod_states(args, selector)
    if not pods:
        emit(f"[status] no pods match {selector} in {args.context}/{args.namespace}")
    for name, p in sorted(pods.items()):
        if p["reasons"]:
            emit(f"[status] {name}: {', '.join(sorted(p['reasons']))}")

    # kubectl logs -l never picks up pods created after it starts, so restart
    # the stream whenever the pod set changes.
    failures = 0  # streams in a row that ended before STREAM_OK
    replays = Replays()
    while True:
        restart = None  # (monotonic since, pods) once the pod set changed
        forget = None  # (pods, renewed) when only what renewed containers owe goes
        where = f"{len(pods)} pod(s) {selector} in {args.context}/{args.namespace}"
        if not failures:
            emit(f"[watch] attached to {where} (since {rfc3339(since)})")
        # --tail=-1: with -l kubectl shows only each container's last 10
        # lines unless told, --since-time or not, and the first stream, a
        # reconnect or a new pod's start (a crash's first line before its
        # trace) would lose the rest. A restart for a new pod set reads back
        # the few seconds the old pods were streamed through already, which
        # Replays drops.
        # One request per container --all-containers streams, init and
        # sidecars too: 17 pods of three would pass kubectl's 50.
        streams = max(50, sum(p.get("containers", 1) for p in pods.values()) + 5)
        cmd = kubectl(args, "logs", "-f", "-l", selector, "--all-containers", "--prefix",
                      "--max-log-requests", str(streams), "--since-time", rfc3339(since), "--tail=-1")
        started = time.monotonic()
        # Kubernetes' times are whole seconds: a run started in the stream's
        # first second counts as before it.
        stream_from = now_utc().replace(microsecond=0) + timedelta(seconds=1)
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, errors="replace")
        reader = threading.Thread(target=feed_prefixed, args=(proc, filt, replays), daemon=True)
        reader.start()
        while proc.poll() is None:
            # After failures, the first look comes once the stream has
            # lasted STREAM_OK, so its coming back is told then.
            left = STREAM_OK - (time.monotonic() - started)
            try:
                proc.wait(timeout=min(POD_POLL, left + 0.05) if failures and left > 0 else POD_POLL)
                continue
            except subprocess.TimeoutExpired:
                pass
            filt.flush_repeats()
            if failures and time.monotonic() - started >= STREAM_OK:
                failures = 0
                filt.notice(f"[watch] log stream back for {where}")
            new = pod_states(args, selector)
            if new is None:
                continue
            report_pod_changes(pods, new)
            renewed = renewed_containers(pods, new, stream_from)
            if new.keys() != pods.keys() or renewed:
                pods = new
                since = now_utc() - timedelta(seconds=POD_POLL)
                # --since-time goes in whole seconds, rounded down: what's
                # owed reaches a second further back.
                restart = (time.monotonic() - POD_POLL - 1, set(pods), renewed)
                failures = 0
                proc.terminate()
                break
            pods = new
        else:
            failures = 0 if time.monotonic() - started >= STREAM_OK else failures + 1
            wait = min(RECONNECT_FIRST * 2 ** max(failures - 1, 0), RECONNECT_MOST)
            # Told once per run of failures: kubectl's own error comes through
            # the filter, which reports its repeats.
            if failures <= 1:
                filt.notice(f"[watch] log stream ended (exit {proc.returncode}), reconnecting")
            LOG.log("warn" if failures <= 1 else "debug", "log stream ended",
                    exit=proc.returncode, failures=failures, waitMs=wait * 1000)
            # From the newest line read (a second back: --since-time rounds
            # down), so what came between its end and the next stream is read
            # back, and what's read twice dropped. A stream that read nothing
            # moves nothing on.
            # A container that ended the stream by restarting is read again
            # from its new run, which replays none of the old one's lines.
            new = pod_states(args, selector)
            renewed = set()
            if new is not None:
                report_pod_changes(pods, new)
                renewed = renewed_containers(pods, new)
                pods = new
            last = replays.last
            if last and last[1] >= started:
                since = last[0] - timedelta(seconds=1)
                restart = (last[1] - 2, set(pods), renewed)
            elif renewed:
                forget = (set(pods), renewed)
            time.sleep(wait)
        reader.join(timeout=5)
        # Once the old stream's last lines are in, so they count as seen.
        if restart:
            replays.restart(*restart)
        elif forget:
            replays.forget(*forget)


class Replays:
    """What each pod's container sent lately, so the stretch a restart for a
    new pod set reads back is dropped, rather than told again as repeats of
    errors that happened once. A container's replay comes before anything
    new from it, so the first line it doesn't owe ends its replay."""

    def __init__(self, keep=2 * POD_POLL):
        self.keep = keep
        self.recent = {}  # (pod, container) -> deque of (monotonic time, line)
        self.owed = {}  # (pod, container) -> Counter of lines the restart sends again
        self.last = None  # (when, monotonic) the newest line came
        self.lock = threading.Lock()

    def replayed(self, key, line):
        with self.lock:
            self.last = (now_utc(), time.monotonic())
            owed = self.owed.get(key)
            if owed:
                if owed[line]:
                    owed[line] -= 1
                    return True
                del self.owed[key]
            t = time.monotonic()
            q = self.recent.setdefault(key, deque())
            q.append((t, line))
            while q and t - q[0][0] > self.keep:
                q.popleft()
            return False

    def forget(self, pods, renewed):
        """What pods gone from the set and `renewed` containers sent goes,
        and what they owe: the rest still owe what the next stream reads
        again."""
        with self.lock:
            def kept(k):
                return k[0] in pods and k not in renewed and (k[0], None) not in renewed
            self.recent = {k: q for k, q in self.recent.items() if kept(k)}
            self.owed = {k: c for k, c in self.owed.items() if kept(k)}

    def restart(self, since, pods=None, renewed=()):
        """The stream starts again from `since`, a time.monotonic(), with
        `pods` (all, when None): a pod gone from the set is forgotten, and so
        is what a `renewed` container sent ((pod, container), or (pod, None)
        for all of a pod made again): its new run replays none of it."""
        with self.lock:
            if pods is not None:
                self.recent = {k: q for k, q in self.recent.items() if k[0] in pods}
            self.recent = {k: q for k, q in self.recent.items() if k not in renewed and (k[0], None) not in renewed}
            self.owed = {k: Counter(line for t, line in q if t >= since) for k, q in self.recent.items()}


def feed_prefixed(proc, filt, replays=None):
    for line in proc.stdout:
        # --prefix lines look like "[pod/NAME/CONTAINER] message"
        m = re.match(r"\[pod/([^/\]]+)/([^\]]+)\] ?(.*)", line)
        if m:
            if replays and replays.replayed((m.group(1), m.group(2)), m.group(3)):
                continue
            filt.feed(m.group(1), m.group(3))
        else:
            filt.feed("kubectl", line)


def main():
    stops.exit_on_sigterm(LOG)
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--match", action="append", default=[])
    common.add_argument("--only-match", action="store_true")
    common.add_argument("--ignore", action="append", default=[])
    common.add_argument("--since")
    common.add_argument("--dedup", type=int, default=setting("logger.dedup", 120, 0, 3600))
    sub = parser.add_subparsers(dest="source", required=True)

    d = sub.add_parser("docker", parents=[common])
    d.add_argument("containers", nargs="+")

    k = sub.add_parser("k8s", parents=[common])
    k.add_argument("--context", required=True)
    k.add_argument("-n", "--namespace", required=True)
    k.add_argument("--kubeconfig", help="the kubeconfig file kubectl reads (Settings › Monitors › Logs)")
    target = k.add_mutually_exclusive_group(required=True)
    target.add_argument("--deployment")
    target.add_argument("-l", "--selector")

    args = parser.parse_args()
    if args.only_match and not args.match:
        parser.error("--only-match needs at least one --match")
    # A re-arm gives --since the time it expired, as live-tail.md says.
    if stops.stopped_by_user(sys.argv, LOG, ignore=("--since",)):
        emit("[unwatched] stopped by the user from Monitors; do not re-arm")
        return
    filt = Filter(args)
    target = args.containers if args.source == "docker" else (args.deployment or args.selector)
    LOG.info("watch started", source=args.source, target=target, dedup=args.dedup)
    try:
        run_docker(args, filt) if args.source == "docker" else run_k8s(args, filt)
    except KeyboardInterrupt:
        LOG.info("watch ended", reason="interrupted")


if __name__ == "__main__":
    main()
