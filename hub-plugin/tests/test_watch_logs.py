"""log-watcher's watch_logs.py: which log lines it reports and how often,
its docker and kubectl watches, and the limits it reads from Settings. No
docker or kubectl: stand-ins and canned lines take their place."""

import contextlib
import io
import json
import os
import signal
import string
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/log-watcher/scripts"


sys.path.insert(0, str(Path(__file__).resolve().parent))
from babysit_harness import load as load_script


def load(name):
    return load_script(name, SCRIPTS / f"{name}.py")


def run_script(name, *argv, env=None, cwd=None):
    return subprocess.run([sys.executable, str(SCRIPTS / f"{name}.py"), *argv],
                          capture_output=True, text=True, env=env, cwd=cwd)


# The limits are read from Settings as the module loads; none are set here.
watch_logs = load("watch_logs")

NOW = datetime(2026, 10, 8, 14, 0, 0, tzinfo=timezone.utc)


# --- watch_logs ---------------------------------------------------------------


class Clock:
    """A monotonic clock the test moves by hand."""

    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def filter_args(match=(), ignore=(), only_match=False, dedup=120):
    return SimpleNamespace(match=list(match), ignore=list(ignore), only_match=only_match, dedup=dedup)


class Watch(unittest.TestCase):
    """Captures what the watcher prints, on a clock the test controls."""

    def setUp(self):
        self.clock = Clock()
        patch = mock.patch.object(watch_logs.time, "monotonic", self.clock)
        patch.start()
        self.addCleanup(patch.stop)
        self.out = io.StringIO()
        redirect = contextlib.redirect_stdout(self.out)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def lines(self):
        return self.out.getvalue().splitlines()

    def feed(self, *texts, source="api", **kw):
        filt = kw.pop("filt", None) or watch_logs.Filter(filter_args(**kw))
        for text in texts:
            filt.feed(source, text)
        return filt


class Classify(Watch):
    def reported(self, text, **kw):
        return watch_logs.Filter(filter_args(**kw)).classify(text)

    def test_plain_error_words_are_errors(self):
        for text in ("ERROR db connection refused", "Traceback (most recent call last):",
                     "request timed out after 30s", "upstream timeout", "panic: runtime error",
                     "worker killed by signal 9", "out of memory: kill process", "Segmentation fault"):
            self.assertEqual(self.reported(text), "error", text)

    def test_structured_levels_are_errors(self):
        self.assertEqual(self.reported('{"level": "error", "msg": "charge declined"}'), "error")
        self.assertEqual(self.reported('{"level":"fatal","msg":"bye"}'), "error")
        self.assertEqual(self.reported('ts=1 level=error msg="charge declined"'), "error")
        self.assertEqual(self.reported('ts=1 level=crit msg="disk"'), "error")
        self.assertIsNone(self.reported('{"level":"info","msg":"charge ok"}'))
        self.assertIsNone(self.reported("ts=1 level=info msg=ready"))

    def test_5xx_statuses_are_errors_but_2xx_and_timings_are_not(self):
        self.assertEqual(self.reported('10.0.0.1 - - [08/Oct/2026] "GET /pay HTTP/1.1" 502 12'), "error")
        self.assertEqual(self.reported("handled request status=503 path=/pay"), "error")
        self.assertEqual(self.reported('{"status": 500, "path": "/pay"}'), "error")
        self.assertIsNone(self.reported('10.0.0.1 - - [08/Oct/2026] "GET /pay HTTP/1.1" 200 12'))
        self.assertIsNone(self.reported("handled request status=200 in 503ms"))

    def test_success_lines_that_mention_errors_are_not_errors(self):
        for text in ("sync finished with 0 errors", "batch done, no failures", "result errors=0",
                     "call returned error=nil", "errors: []"):
            self.assertIsNone(self.reported(text), text)

    def test_quiet_lines_and_partial_words_are_not_errors(self):
        for text in ("server listening on :8080", "GET /health 200", "terrors of the deep"):
            self.assertIsNone(self.reported(text), text)

    def test_match_patterns_win_over_errors_and_only_match_drops_the_rest(self):
        self.assertEqual(self.reported("ERROR order synced to ledger", match=["synced to ledger"]), "match")
        self.assertEqual(self.reported("Order SYNCED to ledger", match=["synced to ledger"]), "match")
        self.assertIsNone(self.reported("ERROR db down", match=["synced"], only_match=True))
        self.assertEqual(self.reported("synced to ledger", match=["synced"], only_match=True), "match")


class Feed(Watch):
    def test_reports_an_error_with_its_source(self):
        self.feed("starting up", "ERROR db connection refused  \n", "ready")
        self.assertEqual(self.lines(), ["[error] api: ERROR db connection refused"])

    def test_ignore_drops_a_line_even_when_it_is_an_error(self):
        self.feed("ERROR healthcheck failed", "ERROR db down", ignore=["healthcheck"])
        self.assertEqual(self.lines(), ["[error] api: ERROR db down"])

    def test_match_lines_are_tagged_match(self):
        self.feed("order 42 synced to ledger", match=["synced to ledger"])
        self.assertEqual(self.lines(), ["[match] api: order 42 synced to ledger"])

    def test_long_lines_are_cut_to_the_limit(self):
        self.feed("ERROR " + "x" * 1000)
        self.assertEqual(len(self.lines()[0]), watch_logs.MAX_LINE)


class Dedup(Watch):
    def test_repeats_that_differ_only_in_ids_and_numbers_are_reported_once(self):
        self.feed("ERROR timeout calling 10.0.0.5 after 3000ms for 3f2a9c1e-1b2c-4d5e-8f90-a1b2c3d4e5f6",
                  "ERROR timeout calling 10.0.0.7 after 3100ms for 0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0",
                  "ERROR timeout calling 10.0.0.9 after 2900ms for 9a8b7c6d-5e4f-3a2b-1c0d-e9f8a7b6c5d4")
        self.assertEqual(len(self.lines()), 1)

    def test_normalize_collapses_uuids_hex_ids_and_numbers(self):
        self.assertEqual(watch_logs.normalize("job 3f2a9c1e-1b2c-4d5e-8f90-a1b2c3d4e5f6 sha deadbeefcafe01 took 31ms"),
                         "job <uuid> sha <hex> took <n>ms")

    def test_normalize_collapses_short_hashes_but_not_words_or_numbers(self):
        self.assertEqual(watch_logs.normalize("deploy abc1234 trace 9f8e7d6c failed"), "deploy <hex> trace <hex> failed")
        self.assertEqual(watch_logs.normalize("deadbeef accepted after 1234567ms"), "deadbeef accepted after <n>ms")

    def test_after_the_window_a_repeated_message_is_reported_with_its_count(self):
        filt = self.feed("ERROR timeout after 1ms")
        self.clock.t += 1
        self.feed("ERROR timeout after 2ms", "ERROR timeout after 3ms", filt=filt)
        self.clock.t += 120
        self.feed("ERROR timeout after 4ms", filt=filt)
        self.assertEqual(self.lines(), ["[error] api: ERROR timeout after 1ms",
                                        "[repeat] x3 in last 120s: ERROR timeout after 4ms"])

    def test_a_message_whose_window_passed_quietly_is_forgotten(self):
        filt = self.feed("ERROR timeout after 1ms", "ERROR disk full")
        self.clock.t += 1
        self.feed("ERROR timeout after 2ms", filt=filt)
        self.clock.t += 120
        filt.flush_repeats()
        self.assertEqual([k[1] for k in filt.seen], ["ERROR timeout after <n>ms"], "kept while it has repeats to tell")
        self.clock.t += 120
        filt.flush_repeats()
        self.assertEqual(filt.seen, {})

    def test_the_table_of_messages_is_capped_oldest_first(self):
        with mock.patch.object(watch_logs, "MAX_SEEN", 3):
            filt = self.feed("ERROR a", "ERROR b", "ERROR c")
            self.clock.t += 1
            self.feed("ERROR a", "ERROR d", filt=filt)
        self.assertEqual([k[1] for k in filt.seen], ["ERROR c", "ERROR a", "ERROR d"])

    def test_after_a_quiet_window_the_message_is_reported_fresh(self):
        filt = self.feed("ERROR timeout after 1ms")
        self.clock.t += 121
        self.feed("ERROR timeout after 2ms", filt=filt)
        self.assertEqual(self.lines(), ["[error] api: ERROR timeout after 1ms", "[error] api: ERROR timeout after 2ms"])

    def test_an_error_and_a_match_with_the_same_text_are_counted_apart(self):
        filt = watch_logs.Filter(filter_args(match=["slow query"]))
        filt.feed("api", "slow query took 900ms")
        filt.feed("api", "slow query took 950ms")
        self.assertEqual(len(self.lines()), 1)
        self.assertEqual(filt.classify("ERROR slow query"), "match")

    def test_flush_reports_suppressed_repeats_once_the_window_has_passed(self):
        filt = self.feed("ERROR timeout after 1ms", "ERROR timeout after 2ms", "ERROR timeout after 3ms")
        self.clock.t += 60
        filt.flush_repeats()
        self.assertEqual(len(self.lines()), 1, "too soon to flush")
        self.clock.t += 60
        filt.flush_repeats()
        filt.flush_repeats()
        self.assertEqual(self.lines()[1:], ["[repeat] x2 in last 120s: ERROR timeout after <n>ms"])


class Continuation(Watch):
    TRACE = ["ERROR unhandled exception in handler",
             "Traceback (most recent call last):",
             '  File "app.py", line 3, in pay',
             "    charge(card)"]

    def test_stack_lines_follow_the_error_that_started_them(self):
        self.feed("ERROR NullPointerException in OrderService",
                  "\tat com.shop.OrderService.pay(OrderService.java:42)",
                  "Caused by: java.io.IOException: closed",
                  "\t... 12 more",
                  "INFO next request")
        self.assertEqual(self.lines(), ["[error] api: ERROR NullPointerException in OrderService",
                                        "    at com.shop.OrderService.pay(OrderService.java:42)",
                                        "    Caused by: java.io.IOException: closed",
                                        "    ... 12 more"])

    def test_a_trace_is_cut_after_the_limit(self):
        self.feed("ERROR boom", *[f"    at frame{i}" for i in range(30)])
        self.assertEqual(len(self.lines()), 1 + watch_logs.MAX_CONTINUATION)

    def test_indented_lines_without_an_error_before_them_are_dropped(self):
        self.feed("INFO config:", "    port: 8080", "    host: 0.0.0.0")
        self.assertEqual(self.lines(), [])

    def test_a_plain_line_ends_the_trace(self):
        self.feed("ERROR boom", "INFO request done", "    at frame")
        self.assertEqual(self.lines(), ["[error] api: ERROR boom"])

    def test_another_sources_lines_do_not_end_the_trace(self):
        filt = self.feed("ERROR boom")
        filt.feed("worker", "INFO tick")
        filt.feed("api", "    at frame")
        self.assertEqual(self.lines(), ["[error] api: ERROR boom", "    at frame"])

    def test_a_suppressed_repeat_drops_its_trace_too(self):
        self.feed(*self.TRACE, *self.TRACE)
        self.assertEqual(len(self.lines()), len(self.TRACE),
                         "one error line, its traceback line reported as an error, two stack lines")

    # The last line of a Python traceback names the exception ("KeyError: 'id'")
    # with no word break before "Error" and no indent; it stays with its trace.
    def test_a_python_traceback_keeps_its_exception_line(self):
        self.feed("Traceback (most recent call last):", '  File "app.py", line 3, in pay',
                  "    order['id']", "KeyError: 'id'", "KeyError: 'name'")
        self.assertEqual(self.lines(), ["[error] api: Traceback (most recent call last):",
                                        '    File "app.py", line 3, in pay',
                                        "    order['id']",
                                        "    KeyError: 'id'",
                                        "[error] api: KeyError: 'name'"])

    def test_a_java_exception_line_opens_its_trace(self):
        self.feed("ERROR request failed", "java.lang.IllegalStateException: closed",
                  "\tat com.shop.Pay.run(Pay.java:9)")
        self.assertEqual(self.lines(), ["[error] api: ERROR request failed",
                                        "    java.lang.IllegalStateException: closed",
                                        "    at com.shop.Pay.run(Pay.java:9)"])

    def test_a_class_name_ending_in_error_without_a_colon_is_not_an_error(self):
        self.assertIsNone(watch_logs.Filter(filter_args()).classify("registered ValidationError handler"))


class Flood(Watch):
    def test_more_than_the_limit_in_one_window_is_dropped_and_then_counted(self):
        filt = watch_logs.Filter(filter_args())
        for letter in string.ascii_letters[:30]:
            filt.feed("api", f"ERROR in module {letter * 3}")
        self.assertEqual(len(self.lines()), watch_logs.FLOOD_LIMIT)
        self.clock.t += watch_logs.FLOOD_WINDOW + 1
        filt.feed("api", "ERROR after the flood")
        self.assertEqual(self.lines()[-2:], [f"[watch] flood: dropped 5 lines in {watch_logs.FLOOD_WINDOW}s",
                                             "[error] api: ERROR after the flood"])


class Since(unittest.TestCase):
    def setUp(self):
        patch = mock.patch.object(watch_logs, "now_utc", return_value=NOW)
        patch.start()
        self.addCleanup(patch.stop)

    def test_no_since_means_now(self):
        self.assertEqual(watch_logs.parse_since(None), NOW)

    def test_durations_count_back_from_now(self):
        self.assertEqual(watch_logs.parse_since("30s"), NOW - timedelta(seconds=30))
        self.assertEqual(watch_logs.parse_since("5m"), NOW - timedelta(minutes=5))
        self.assertEqual(watch_logs.parse_since("2h"), NOW - timedelta(hours=2))

    def test_a_utc_timestamp_is_kept(self):
        self.assertEqual(watch_logs.rfc3339(watch_logs.parse_since("2026-10-08T12:30:00Z")), "2026-10-08T12:30:00Z")

    def test_a_timestamp_with_an_offset_is_converted_to_utc(self):
        self.assertEqual(watch_logs.rfc3339(watch_logs.parse_since("2026-10-08T14:30:00+02:00")), "2026-10-08T12:30:00Z")


class Docker(Watch):
    def test_a_container_watch_that_dies_is_told(self):
        # Each container has its own thread; one that dies mustn't go quiet.
        with mock.patch.object(watch_logs, "watch_container", side_effect=KeyError("State")):
            watch_logs.watch_container_or_say("api", NOW, watch_logs.Filter(filter_args()))
        self.assertEqual(self.lines(), ["[watch] api: the watch on it stopped (KeyError: 'State'); re-arm to watch it again"])

    def test_inspect_output_becomes_a_state(self):
        with mock.patch.object(watch_logs, "run", return_value=(0, "exited|137|3|true", "")) as run:
            self.assertEqual(watch_logs.docker_state("api"), {"status": "exited", "exit": "137", "restarts": 3, "oom": True})
        self.assertEqual(run.call_args.args[0][:2], ["docker", "inspect"])
        self.assertEqual(run.call_args.args[0][-1], "api")
        with mock.patch.object(watch_logs, "run", return_value=(1, "", "Error: No such object: api")):
            self.assertIsNone(watch_logs.docker_state("api"))
        with mock.patch.object(watch_logs, "run", return_value=(1, "", "Error response from daemon: No such container: api")):
            self.assertIsNone(watch_logs.docker_state("api"))

    def test_other_inspect_failures_and_unreadable_output_are_docker_errors(self):
        for result, why in (((1, "", "permission denied while trying to connect\nto the Docker daemon socket"),
                             "to the Docker daemon socket"),
                            ((124, "", "timed out after 30s"), "timed out after 30s"),
                            ((0, "running|0", ""), "unexpected docker inspect output: 'running|0'"),
                            ((0, "running|0|x|false", ""), "unexpected docker inspect output")):
            with mock.patch.object(watch_logs, "run", return_value=result), self.assertRaisesRegex(watch_logs.DockerError, why):
                watch_logs.docker_state("api")

    def watch_one(self, *states, sleeps_before_stop=2):
        """Run watch_container until its given sleep; return the stream calls."""
        sleeps = []

        def sleep(seconds):
            sleeps.append(seconds)
            if len(sleeps) == sleeps_before_stop:
                raise StopIteration

        with mock.patch.object(watch_logs, "docker_state", side_effect=list(states)), \
                mock.patch.object(watch_logs, "stream", return_value=0) as stream, \
                mock.patch.object(watch_logs, "now_utc", return_value=NOW), \
                mock.patch.object(watch_logs.time, "sleep", sleep), \
                self.assertRaises(StopIteration):
            watch_logs.watch_container("api", NOW - timedelta(minutes=5), watch_logs.Filter(filter_args()))
        return stream.call_args_list

    def test_a_restart_by_the_restart_policy_is_said_though_it_runs_again(self):
        running = {"status": "running", "exit": "0", "restarts": 0, "oom": False}
        again = {"status": "running", "exit": "0", "restarts": 1, "oom": False}
        self.watch_one(running, again, again)
        self.assertIn("[status] api: restarted (1 total)", self.lines())

    def test_a_crash_reports_the_exit_code_and_oom(self):
        running = {"status": "running", "exit": "0", "restarts": 0, "oom": False}
        dead = {"status": "exited", "exit": "137", "restarts": 0, "oom": True}
        calls = self.watch_one(running, dead, running, dead)
        # To the microsecond: whole seconds would read the last one back.
        self.assertEqual(calls[0].args[0], ["docker", "logs", "-f", "--since", "2026-10-08T13:55:00.000000Z", "api"])
        self.assertEqual(self.lines()[:2], ["[watch] attached to api (since 2026-10-08T13:55:00Z)",
                                            "[status] api: exited, exit code 137 (OOM killed)"])
        self.assertEqual(calls[1].args[0][4], "2026-10-08T14:00:00.000000Z", "reattaches from when the stream ended")

    def test_waits_for_a_missing_container_and_notices_its_removal(self):
        running = {"status": "running", "exit": "0", "restarts": 0, "oom": False}
        self.watch_one(None, None, running, None, sleeps_before_stop=3)
        self.assertEqual(self.lines(), ["[status] api: container not found, waiting for it",
                                        "[watch] attached to api (since 2026-10-08T13:55:00Z)",
                                        "[status] api: container removed"])

    def test_a_docker_failure_is_told_once_until_it_changes_and_the_watch_goes_on(self):
        running = {"status": "running", "exit": "0", "restarts": 0, "oom": False}
        down = watch_logs.DockerError("Cannot connect to the Docker daemon")
        calls = self.watch_one(down, down, watch_logs.DockerError("timed out after 30s"), running, running,
                               sleeps_before_stop=4)
        self.assertEqual(self.lines(), ["[watch] api: docker failed, retrying: Cannot connect to the Docker daemon",
                                        "[watch] api: docker failed, retrying: timed out after 30s",
                                        "[watch] attached to api (since 2026-10-08T13:55:00Z)"])
        self.assertEqual(len(calls), 1)

    def test_run_times_out_and_a_missing_program_is_a_failure_not_a_crash(self):
        with mock.patch.object(watch_logs, "RUN_TIMEOUT", 0.2):
            self.assertEqual(watch_logs.run([sys.executable, "-c", "import time; time.sleep(5)"]),
                             (124, "", "timed out after 0.2s"))
        code, out, err = watch_logs.run(["/nonexistent/docker", "inspect"])
        self.assertEqual((code, out), (127, ""))
        self.assertIn("No such file or directory", err)

    def test_stream_feeds_every_line_and_returns_the_exit_code(self):
        filt = watch_logs.Filter(filter_args())
        code = watch_logs.stream([sys.executable, "-c",
                          "import sys; print('ok'); print('ERROR on stdout'); "
                          "print('FATAL on stderr', file=sys.stderr); sys.exit(3)"], "api", filt)
        self.assertEqual(code, 3)
        self.assertEqual(sorted(self.lines()), ["[error] api: ERROR on stdout", "[error] api: FATAL on stderr"])


POD_JSON = {"items": [
    {"metadata": {"name": "api-1"}, "status": {"phase": "Running", "containerStatuses": [
        {"name": "app", "restartCount": 2, "state": {"waiting": {"reason": "CrashLoopBackOff"}}},
        {"name": "migrate", "restartCount": 1, "state": {"terminated": {"reason": "Completed"}}}]}},
    {"metadata": {"name": "api-2"}, "status": {"phase": "Pending"}},
]}


class Kubernetes(Watch):
    k8s = SimpleNamespace(context="staging", namespace="pay", deployment="payments-api", selector=None)

    def test_kubectl_commands_carry_context_and_namespace(self):
        self.assertEqual(watch_logs.kubectl(self.k8s, "get", "pods"),
                         ["kubectl", "--context", "staging", "-n", "pay", "get", "pods"])

    def test_a_deployment_becomes_its_label_selector(self):
        with mock.patch.object(watch_logs, "run", return_value=(0, '{"app":"payments","tier":"api"}', "")) as run:
            self.assertEqual(watch_logs.resolve_selector(self.k8s), "app=payments,tier=api")
        self.assertIn("payments-api", run.call_args.args[0])
        self.assertEqual(watch_logs.resolve_selector(SimpleNamespace(selector="app=x")), "app=x")

    def test_an_unreadable_deployment_stops_the_watch_with_an_event(self):
        # The event goes to stdout, which the Monitor reads; stderr it doesn't.
        with mock.patch.object(watch_logs, "run", return_value=(1, "", "not found")), \
                self.assertRaises(SystemExit) as stop:
            watch_logs.resolve_selector(self.k8s)
        self.assertEqual(stop.exception.code, 1)
        gone = 'error: context "staging" does not exist'
        with mock.patch.object(watch_logs, "run", return_value=(1, "", gone)), self.assertRaises(SystemExit):
            watch_logs.resolve_selector(self.k8s)
        self.assertEqual(self.lines(), ["[setup] cannot read deployment payments-api: not found",
                                        f"[setup] cannot read deployment payments-api: {gone}"])

    def test_an_unreachable_cluster_is_told_once_and_retried_until_it_answers(self):
        # Off the VPN, then an expired login, then back: each new reason is
        # told once, and the wait doubles.
        down = (1, "", "Unable to connect to the server: dial tcp 10.0.0.1:443: i/o timeout")
        expired = (1, "", "error: You must be logged in to the server (Unauthorized)")
        answers = [down, down, expired, (0, '{"app":"payments"}', "")]
        with mock.patch.object(watch_logs, "run", side_effect=answers), \
                mock.patch.object(watch_logs.time, "sleep") as sleep:
            self.assertEqual(watch_logs.resolve_selector(self.k8s), "app=payments")
        self.assertEqual(self.lines(), [
            "[watch] cannot reach staging: Unable to connect to the server: dial tcp 10.0.0.1:443: i/o timeout, retrying",
            "[watch] cannot reach staging: error: You must be logged in to the server (Unauthorized), retrying",
        ])
        self.assertEqual([c.args[0] for c in sleep.call_args_list], [5, 10, 20])

    def test_only_the_container_that_restarted_is_renewed_and_only_after_the_stream_began(self):
        def pod(uid="u1", app=(0, "c1", "2026-12-05T10:00:00Z"), side=(0, "s1", "2026-12-05T10:00:00Z")):
            return {"uid": uid, "instances": {"app": app, "sidecar": side}}
        old = {"api-1": pod()}
        self.assertEqual(watch_logs.renewed_containers(old, {"api-1": pod(app=(1, "c2", "2026-12-05T10:05:00Z"))}),
                         {("api-1", "app")}, "the sidecar's lines are still replayed")
        self.assertEqual(watch_logs.renewed_containers(old, {"api-1": pod(uid="u2")}), {("api-1", None)})
        began = datetime(2026, 12, 5, 10, 6, tzinfo=timezone.utc)
        self.assertEqual(watch_logs.renewed_containers(old, {"api-1": pod(app=(1, "c2", "2026-12-05T10:05:00Z"))}, began), set(),
                         "a run that started before the stream is the one it reads")
        replays = watch_logs.Replays()
        filt = SimpleNamespace(feed=lambda source, text: None)
        lines = ["[pod/api-1/app] boot\n", "[pod/api-1/sidecar] tick\n"]
        watch_logs.feed_prefixed(SimpleNamespace(stdout=iter(lines)), filt, replays)
        replays.restart(0, {"api-1"}, {("api-1", "app")})
        self.assertEqual(set(replays.owed), {("api-1", "sidecar")})
        # A stream that read nothing leaves what the others owe in place.
        replays.forget({"api-1"}, {("api-1", "app")})
        self.assertEqual(replays.owed[("api-1", "sidecar")]["tick"], 1)

    def test_pod_states_sum_restarts_and_skip_completed(self):
        with mock.patch.object(watch_logs, "run", return_value=(0, json.dumps(POD_JSON), "")):
            self.assertEqual(watch_logs.pod_states(self.k8s, "app=x"), {
                "api-1": {"restarts": 3, "reasons": {"CrashLoopBackOff"}, "phase": "Running", "uid": None, "containers": 0,
                          "instances": {"app": (2, None, None), "migrate": (1, None, None)}},
                "api-2": {"restarts": 0, "reasons": set(), "phase": "Pending", "uid": None, "containers": 0, "instances": {}},
            })
        with mock.patch.object(watch_logs, "run", return_value=(1, "", "")):
            self.assertIsNone(watch_logs.pod_states(self.k8s, "app=x"))

    def test_a_malformed_pod_is_skipped_and_logged_once(self):
        broken = [{"status": {"phase": "Running"}}, {"metadata": {}}, "not a pod", {"metadata": {"name": None}}]
        listing = json.dumps({"items": [*broken, *POD_JSON["items"]]})
        with mock.patch.object(watch_logs, "run", return_value=(0, listing, "")), \
                mock.patch.object(watch_logs, "UNREADABLE_PODS", set()), mock.patch.object(watch_logs, "LOG") as log:
            for _ in range(2):
                self.assertEqual(set(watch_logs.pod_states(self.k8s, "app=x")), {"api-1", "api-2"})
        warned = [c for c in log.warning.call_args_list if c.args == ("pod unreadable",)]
        self.assertEqual(len(warned), 4, "one per kind of fault, not one per poll")

    def test_a_pod_list_that_does_not_parse_reads_as_a_failed_call(self):
        for out in ("<html>proxy error</html>", "[]", '{"kind": "Status"}'):
            with mock.patch.object(watch_logs, "run", return_value=(0, out, "")):
                self.assertIsNone(watch_logs.pod_states(self.k8s, "app=x"), out)

    def test_pod_changes_report_adds_removals_restarts_and_new_reasons(self):
        old = {"api-1": {"restarts": 1, "reasons": {"OOMKilled"}, "phase": "Running"},
               "api-2": {"restarts": 0, "reasons": set(), "phase": "Running"}}
        new = {"api-1": {"restarts": 2, "reasons": {"OOMKilled", "CrashLoopBackOff"}, "phase": "Running"},
               "api-3": {"restarts": 0, "reasons": set(), "phase": "Pending"}}
        watch_logs.report_pod_changes(old, new)
        self.assertEqual(self.lines(), ["[status] pod added: api-3 (Pending)",
                                        "[status] pod gone: api-2",
                                        "[status] api-1: restarted (2 total)",
                                        "[status] api-1: CrashLoopBackOff"])

    def test_unchanged_pods_report_nothing(self):
        pods = {"api-1": {"restarts": 1, "reasons": {"OOMKilled"}, "phase": "Running"}}
        watch_logs.report_pod_changes(pods, pods)
        self.assertEqual(self.lines(), [])

    def test_prefixed_lines_are_tagged_with_their_pod(self):
        proc = SimpleNamespace(stdout=iter(["[pod/api-7d9f-abc/app] ERROR charge failed\n",
                                            "[pod/api-7d9f-abc/app] INFO fine\n",
                                            "error: You must be logged in to the server\n"]))
        watch_logs.feed_prefixed(proc, watch_logs.Filter(filter_args()))
        self.assertEqual(self.lines(), ["[error] api-7d9f-abc: ERROR charge failed",
                                        "[error] kubectl: error: You must be logged in to the server"])


    def test_a_restart_for_a_new_pod_set_drops_what_it_reads_back_once(self):
        # The pod set changed: the new stream reads back the old pod's last
        # seconds, then goes on. Only what's new reaches the filter.
        replays, fed = watch_logs.Replays(), []
        filt = SimpleNamespace(feed=lambda source, text: fed.append((source, text)))
        old = ["[pod/api-1/app] ERROR charge failed\n", "[pod/api-1/app] INFO fine\n"]
        watch_logs.feed_prefixed(SimpleNamespace(stdout=iter(old)), filt, replays)
        replays.restart(0)
        again = [*old, "[pod/api-2/app] ERROR charge failed\n", "[pod/api-1/app] ERROR charge failed\n"]
        watch_logs.feed_prefixed(SimpleNamespace(stdout=iter(again)), filt, replays)
        self.assertEqual(fed, [("api-1", "ERROR charge failed"), ("api-1", "INFO fine"),
                               ("api-2", "ERROR charge failed"), ("api-1", "ERROR charge failed")])
        # A pod gone from the set is forgotten, and owes nothing.
        replays.restart(0, {"api-2"})
        self.assertNotIn(("api-1", "app"), replays.recent)
        self.assertEqual(set(replays.owed), {("api-2", "app")})

    def test_a_restarted_container_owes_nothing_its_new_instance_sends_again(self):
        replays, fed = watch_logs.Replays(), []
        filt = SimpleNamespace(feed=lambda source, text: fed.append((source, text)))
        boot = ["[pod/api-1/app] starting\n", "[pod/api-1/app] ERROR no db\n"]
        watch_logs.feed_prefixed(SimpleNamespace(stdout=iter(boot)), filt, replays)
        replays.restart(0, {"api-1"}, {("api-1", "app")})
        watch_logs.feed_prefixed(SimpleNamespace(stdout=iter(boot)), filt, replays)
        self.assertEqual(fed, [("api-1", "starting"), ("api-1", "ERROR no db")] * 2, "the second run's lines are its own")

class WatchCommandLine(unittest.TestCase):
    def test_bad_arguments_exit_2(self):
        for argv, why in ((["docker", "api", "--only-match"], "--only-match needs"),
                          (["k8s", "-n", "pay", "--deployment", "x"], "--context"),
                          (["k8s", "--context", "c", "-n", "pay", "--deployment", "x", "-l", "app=x"], "not allowed"),
                          (["k8s", "--context", "c", "-n", "pay"], "one of the arguments"),
                          ([], "required")):
            r = run_script("watch_logs", *argv)
            self.assertEqual(r.returncode, 2, argv)
            self.assertIn(why, r.stderr, argv)

    def test_docker_watch_end_to_end_against_a_fake_docker(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        bin_dir = Path(tmp.name)
        fake = bin_dir / "docker"
        fake.write_text(f"""#!/bin/sh
echo "$@" >> {bin_dir}/calls
case "$1" in
  inspect) echo "running|0|0|false" ;;
  logs) printf 'starting up\\nERROR db connection refused\\nall good\\n'; exec sleep 30 ;;
esac
""")
        fake.chmod(0o755)
        env = dict(os.environ, PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
        proc = subprocess.Popen([sys.executable, "-u", str(SCRIPTS / "watch_logs.py"), "docker", "api", "--since", "5m"],
                                stdout=subprocess.PIPE, text=True, env=env, start_new_session=True)
        stop = lambda: os.killpg(proc.pid, signal.SIGKILL)
        timer = threading.Timer(10, stop)
        timer.start()
        try:
            lines = [proc.stdout.readline().rstrip("\n") for _ in range(2)]
        finally:
            timer.cancel()
            stop()
            proc.wait()
            proc.stdout.close()
        self.assertRegex(lines[0], r"^\[watch\] attached to api \(since \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\)$")
        self.assertEqual(lines[1], "[error] api: ERROR db connection refused")
        calls = (bin_dir / "calls").read_text()
        self.assertRegex(calls, r"logs -f --since \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z api")



class Settings(unittest.TestCase):
    """The limits come from the hub's Settings file, else the built-in ones."""

    def load_with(self, text):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            path.write_text(text)
            return load_script("watch_logs", SCRIPTS / "watch_logs.py", {"AGENT_HUB_SETTINGS": str(path)})

    def test_saved_values_set_the_limits(self):
        m = self.load_with(json.dumps({"logger.traceLines": 30, "logger.lineChars": 120, "logger.floodLimit": 50}))
        self.assertEqual((m.MAX_CONTINUATION, m.MAX_LINE, m.FLOOD_LIMIT), (30, 120, 50))

    def test_out_of_range_or_missing_values_keep_the_built_in_ones(self):
        m = self.load_with(json.dumps({"logger.lineChars": 5, "logger.floodLimit": "50"}))
        self.assertEqual((m.MAX_CONTINUATION, m.MAX_LINE, m.FLOOD_LIMIT), (15, 400, 25))
        self.assertEqual((watch_logs.MAX_CONTINUATION, watch_logs.MAX_LINE, watch_logs.FLOOD_LIMIT), (15, 400, 25))

    def test_dedup_defaults_to_the_saved_value(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            path.write_text('{"logger.dedup": 300}')
            with mock.patch.dict(os.environ, {"AGENT_HUB_SETTINGS": str(path)}):
                self.assertEqual(watch_logs.setting("logger.dedup", 120, 0, 3600), 300)

    def test_a_whole_number_in_range_counts_as_settings_shows_it_but_fractions_and_bools_do_not(self):
        cases = ((45.5, 120), (45, 45), (0, 0), (0.0, 0.0), (True, 120), (False, 120), ("60", 120), (None, 120), (-0.5, 120))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with mock.patch.dict(os.environ, {"AGENT_HUB_SETTINGS": str(path)}):
                for value, want in cases:
                    path.write_text(json.dumps({"logger.dedup": value}))
                    got = watch_logs.setting("logger.dedup", 120, 0, 3600)
                    self.assertEqual((got, type(got)), (want, type(want)), value)
                path.write_text('{"logger.dedup": 1e400}')
                self.assertEqual(watch_logs.setting("logger.dedup", 120, 0, 3600), 120)

    def test_fractional_counts_read_as_the_defaults(self):
        m = self.load_with(json.dumps({"logger.traceLines": 2.9, "logger.lineChars": 100.5, "logger.floodLimit": 7.5}))
        self.assertEqual((m.MAX_CONTINUATION, m.MAX_LINE, m.FLOOD_LIMIT), (15, 400, 25))


if __name__ == "__main__":
    unittest.main()
