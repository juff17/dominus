"""log-watcher's discover_link.py: the Kibana Discover links it builds, long
and short. No Kibana: a canned response stands in for the short-link API."""

import io
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib.parse import unquote

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/log-watcher/scripts"


sys.path.insert(0, str(Path(__file__).resolve().parent))
from babysit_harness import load as load_script


def load(name):
    return load_script(name, SCRIPTS / f"{name}.py")


def run_script(name, *argv, env=None, cwd=None):
    return subprocess.run([sys.executable, str(SCRIPTS / f"{name}.py"), *argv],
                          capture_output=True, text=True, env=env, cwd=cwd)


discover_link = load("discover_link")


# --- discover_link ------------------------------------------------------------

TIME = {"from": "2026-10-08T13:45:00.000Z", "to": "2026-10-08T14:30:00.000Z"}
G = "(filters:!(),refreshInterval:(pause:!t,value:0),time:(from:'2026-10-08T13:45:00.000Z',to:'2026-10-08T14:30:00.000Z'))"


def link_args(esql=None, kql=None, data_view=None, columns=(), space=None, kibana="https://kibana.example.com"):
    return SimpleNamespace(kibana=kibana, space=space, esql=esql, kql=kql, data_view=data_view, columns=list(columns))


def link_state(link):
    """Split a Discover link into its base and its decoded _g and _a."""
    base, _, query = link.partition("#/?")
    params = query.split("&")
    assert len(params) == 2, params
    return base, {k: unquote(v) for k, v in (p.split("=", 1) for p in params)}


class Rison(unittest.TestCase):
    def test_encodes_each_kind_of_value(self):
        self.assertEqual(discover_link.rison({"a": True, "b": False, "c": None, "d": 0, "e": [], "f": [1, "x"]}),
                         "(a:!t,b:!f,c:!n,d:0,e:!(),f:!(1,'x'))")

    def test_escapes_bang_and_quote_inside_strings(self):
        self.assertEqual(discover_link.rison("it's done!"), "'it!'s done!!'")
        self.assertEqual(discover_link.rison(""), "''")

    def test_rejects_what_it_cannot_encode(self):
        with self.assertRaises(TypeError):
            discover_link.rison(object())


class Times(unittest.TestCase):
    def test_times_are_pinned_to_utc_with_milliseconds(self):
        self.assertEqual(discover_link.iso_utc("2026-10-08T14:02:00Z"), "2026-10-08T14:02:00.000Z")
        self.assertEqual(discover_link.iso_utc("2026-10-08T16:02:00+02:00"), "2026-10-08T14:02:00.000Z")
        self.assertEqual(discover_link.iso_utc("2026-10-08T14:02:00"), "2026-10-08T14:02:00.000Z", "no zone means UTC")

    def test_fractional_seconds_are_truncated(self):
        self.assertEqual(discover_link.iso_utc("2026-10-08T14:02:00.750Z"), "2026-10-08T14:02:00.000Z")


class Links(unittest.TestCase):
    def test_esql_link_pins_the_time_and_carries_the_query(self):
        base, state = link_state(discover_link.full_link(link_args(esql="FROM logs-* | LIMIT 10"), TIME))
        self.assertEqual(base, "https://kibana.example.com/app/discover")
        self.assertEqual(state["_g"], G)
        self.assertEqual(state["_a"], "(dataSource:(type:'esql'),query:(esql:'FROM logs-* | LIMIT 10'))")

    def test_query_punctuation_is_escaped_so_the_link_survives(self):
        esql = 'FROM logs-* | WHERE message == "it\'s 50% off & #1!" | KEEP @timestamp'
        link = discover_link.full_link(link_args(esql=esql), TIME)
        query = link.partition("#/?")[2]
        for raw in (" ", '"', "#", "|"):
            self.assertNotIn(raw, query, f"{raw!r} must be percent-encoded")
        self.assertEqual(query.count("&"), 1, "only the separator between _g and _a")
        _, state = link_state(link)
        self.assertEqual(state["_a"],
                         "(dataSource:(type:'esql'),query:(esql:'FROM logs-* | WHERE message == \"it!'s 50% off & #1!!\" | KEEP @timestamp'))")

    def test_kql_link_carries_data_view_columns_and_sort(self):
        args = link_args(kql='service.name:"pay" and log.level:error', data_view="dv-123", columns=["message", "host.name"])
        _, state = link_state(discover_link.full_link(args, TIME))
        self.assertEqual(state["_a"],
                         "(columns:!('message','host.name'),dataSource:(dataViewId:'dv-123',type:'dataView'),"
                         "filters:!(),interval:'auto',query:(language:'kuery',query:'service.name:\"pay\" and log.level:error'),"
                         "sort:!(!('@timestamp','desc')))")

    def test_a_space_goes_in_the_path_unless_it_is_the_default(self):
        self.assertEqual(discover_link.base_url("https://k.example.com/", "prod"), "https://k.example.com/s/prod")
        self.assertEqual(discover_link.base_url("https://k.example.com/", "default"), "https://k.example.com")
        self.assertEqual(discover_link.base_url("https://k.example.com", None), "https://k.example.com")


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class ShortLinks(unittest.TestCase):
    def short(self, args, key="test-key", **urlopen):
        env = {k: v for k, v in os.environ.items() if k != "KIBANA_API_KEY"}
        if key:
            env["KIBANA_API_KEY"] = key
        with mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(discover_link._OPENER, "open", **urlopen) as opened:
            return discover_link.short_link(args, TIME), opened

    def test_posts_the_locator_and_returns_the_short_url(self):
        (link, err), opened = self.short(link_args(esql="FROM logs-*", space="prod"),
                                         return_value=FakeResponse(b'{"slug": "pay-errors"}'))
        self.assertEqual((link, err), ("https://kibana.example.com/s/prod/r/s/pay-errors", None))
        req = opened.call_args.args[0]
        self.assertEqual((req.full_url, req.get_method()), ("https://kibana.example.com/s/prod/api/short_url", "POST"))
        self.assertEqual(req.get_header("Kbn-xsrf"), "true")
        self.assertEqual(req.get_header("Authorization"), "ApiKey test-key")
        self.assertEqual(json.loads(req.data), {"locatorId": "DISCOVER_APP_LOCATOR", "humanReadableSlug": True,
                                                "params": {"timeRange": TIME, "query": {"esql": "FROM logs-*"}}})

    def test_kql_params_carry_the_data_view(self):
        _, opened = self.short(link_args(kql="level:error", data_view="dv-1", columns=["message"]),
                               return_value=FakeResponse(b'{"slug": "s"}'))
        self.assertEqual(json.loads(opened.call_args.args[0].data)["params"],
                         {"timeRange": TIME, "dataViewId": "dv-1", "columns": ["message"],
                          "query": {"language": "kuery", "query": "level:error"}})

    def test_the_key_never_follows_a_redirect_nor_goes_over_http(self):
        handlers = discover_link._OPENER.handlers
        self.assertTrue(any(isinstance(h, discover_link._NoRedirect) for h in handlers))
        req = discover_link.urllib.request.Request("https://k.example.com/x")
        self.assertIsNone(discover_link._NoRedirect().redirect_request(req, None, 302, "Found", {}, "http://sso/"))
        (link, err), opened = self.short(link_args(esql="FROM logs-*", kibana="http://kibana.example.com"))
        self.assertEqual((link, err), (None, "short link failed: the API key only goes to an https:// Kibana"))
        opened.assert_not_called()

    def test_no_key_means_no_request(self):
        (link, err), opened = self.short(link_args(esql="FROM logs-*"), key=None)
        self.assertEqual((link, err), (None, "KIBANA_API_KEY is not set"))
        opened.assert_not_called()

    def test_failures_come_back_as_messages(self):
        for kw in ({"side_effect": discover_link.urllib.error.URLError("refused")},
                   {"return_value": FakeResponse(b'{"no": "slug"}')},
                   {"return_value": FakeResponse(b"<html>")}):
            (link, err), _ = self.short(link_args(esql="FROM logs-*"), **kw)
            self.assertIsNone(link)
            self.assertTrue(err.startswith("short link failed:"), err)


class LinkCommandLine(unittest.TestCase):
    def setUp(self):
        self.env = {k: v for k, v in os.environ.items() if k != "KIBANA_API_KEY"}

    def link(self, *argv):
        return run_script("discover_link", *argv, env=self.env)

    def test_prints_one_pinned_link(self):
        r = self.link("--kibana", "https://k.example.com", "--space", "prod",
                      "--from", "2026-10-08T15:45:00+02:00", "--to", "2026-10-08T14:30:00Z",
                      "--kql", "level:error", "--data-view", "dv-1", "--columns", "message,,host.name")
        self.assertEqual(r.returncode, 0, r.stderr)
        base, state = link_state(r.stdout.strip())
        self.assertEqual(base, "https://k.example.com/s/prod/app/discover")
        self.assertEqual(state["_g"], G)
        self.assertIn("columns:!('message','host.name')", state["_a"])

    def test_short_without_a_key_still_prints_the_full_link(self):
        r = self.link("--kibana", "https://k.example.com", "--from", "2026-10-08T13:45:00Z",
                      "--to", "2026-10-08T14:30:00Z", "--esql", "FROM logs-*", "--short")
        self.assertEqual(r.returncode, 0)
        self.assertEqual(len(r.stdout.splitlines()), 1)
        self.assertEqual(r.stderr.strip(), "# KIBANA_API_KEY is not set")

    def test_bad_arguments_exit_2(self):
        ok = ["--from", "2026-10-08T13:45:00Z", "--to", "2026-10-08T14:30:00Z"]
        for argv, why in ((["--kibana", "https://k", *ok, "--kql", "x"], "--kql needs --data-view"),
                          (["--kibana", "k.example.com", *ok, "--esql", "x"], "must start with http"),
                          (["--kibana", "https://k", "--from", "2026-10-08T14:30:00Z", "--to", "2026-10-08T14:30:00Z",
                            "--esql", "x"], "--from must be before --to"),
                          (["--kibana", "https://k", *ok, "--esql", "x", "--kql", "y"], "not allowed"),
                          (["--kibana", "https://k", *ok], "one of the arguments")):
            r = self.link(*argv)
            self.assertEqual(r.returncode, 2, argv)
            self.assertIn(why, r.stderr, argv)


if __name__ == "__main__":
    unittest.main()
