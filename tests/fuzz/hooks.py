import json
import os
import re
import socket
import sys
from urllib.parse import quote
from zlib import crc32

import requests.adapters
import schemathesis
import urllib3.connection

with open(os.environ["FUZZ_PLAN"], encoding="utf-8") as f:
    PLAN = json.load(f)

STREAM_SECONDS = 0.2
STRANGERS = ["0", "-1", "1", "x", "1e3", "4194303", "99999999999"]
REFUSED = (401, 403)
NAMES_ONE = re.compile(r"^(id|key|name|file|ref)|(Id|Key)$")
TAKES_ONE = re.compile(r"id|key|refs?|name|url|target|place|answering|selection", re.IGNORECASE)
TAKES_PLACE = re.compile(r"folder|path|worktree|repo|root", re.IGNORECASE)
IDS_KEPT = 60
known_ids = {}
open_socket = None
strangers_sent = 0


def refuse_network(event, args):
    if (event == "socket.connect" and args[1] != PLAN["socket"]) or event == "socket.getaddrinfo":
        raise OSError(f"The fuzzer has no network: {event}")


sys.addaudithook(refuse_network)


def open_dominusd(address=None, timeout=None, *args, **options):
    global open_socket
    open_socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    open_socket.settimeout(timeout)
    open_socket.connect(PLAN["socket"])
    return open_socket


socket.create_connection = open_dominusd
urllib3.connection.HTTPConnection._new_conn = lambda connection: open_dominusd(timeout=connection.timeout)
send_request = requests.adapters.HTTPAdapter.send


def draw_of(*parts):
    return crc32(repr(parts).encode(errors="replace"))


def caller_to_send():
    global strangers_sent
    if PLAN["token"] != "stranger":
        return PLAN["caller"]
    strangers_sent += 1
    return STRANGERS[draw_of(PLAN["seed"], strangers_sent) % len(STRANGERS)]


def send_as_caller(self, request, **options):
    request.headers["Connection"] = "close"
    if PLAN["bearer"]:
        request.headers["Authorization"] = f"Bearer {PLAN['bearer']}"
    if PLAN["caller"]:
        request.headers["Dominus-Caller"] = caller_to_send()
    response = send_request(self, request, **options)
    if response.headers.get("Content-Type", "").startswith("text/event-stream"):
        open_socket.settimeout(STREAM_SECONDS)
    return response


requests.adapters.HTTPAdapter.send = send_as_caller


def as_sent(node):
    if isinstance(node, list):
        return [as_sent(x) for x in node]
    if not isinstance(node, dict):
        return node
    ref = node.get("$ref")
    if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
        return {**node, "$ref": f"{ref}AsSent"}
    copy = {k: as_sent(v) for k, v in node.items()}
    if isinstance(node.get("properties"), dict):
        needed = node.get("required", [])
        copy["properties"] = {k: v if k in needed else {"anyOf": [v, {"type": "null"}]} for k, v in copy["properties"].items()}
    return copy


def send_bytes(context, value):
    return {"data": getattr(value, "data", value if isinstance(value, bytes) else str(value).encode())}


def bodies_of(node):
    if isinstance(node, dict):
        if isinstance(node.get("content"), dict):
            yield node["content"]
        for x in node.values():
            yield from bodies_of(x)
    elif isinstance(node, list):
        for x in node:
            yield from bodies_of(x)


@schemathesis.hook
def before_load_schema(context, raw_schema):
    for content in bodies_of(raw_schema):
        content.get("text/event-stream", {}).pop("schema", None)
        for media_type in content:
            if media_type.startswith("audio/"):
                schemathesis.serializer(media_type)(send_bytes)
    parts = raw_schema.get("components", {})
    schemas = parts.get("schemas", {})
    schemas.update({f"{name}AsSent": as_sent(s) for name, s in list(schemas.items())})
    bodies = parts.get("requestBodies", {})
    bodies.update({name: as_sent(b) for name, b in bodies.items()})
    for item in raw_schema["paths"].values():
        for owner in [item, *(o for o in item.values() if isinstance(o, dict))]:
            if "requestBody" in owner:
                owner["requestBody"] = as_sent(owner["requestBody"])
            if "parameters" in owner:
                owner["parameters"] = [p for p in owner["parameters"] if p != {"$ref": "#/components/parameters/Caller"}]


def ids_in(node):
    if isinstance(node, list):
        for x in node:
            yield from ids_in(x)
    elif isinstance(node, dict):
        for k, v in node.items():
            if isinstance(v, str) and 0 < len(v) < 200 and NAMES_ONE.search(k):
                yield v
            else:
                yield from ids_in(v)


def learn_ids(case, response):
    if response.status_code >= 300 or "json" not in response.headers.get("content-type", [""])[0]:
        return
    ids = known_ids.setdefault(case.path.split("/")[2], [])
    for found in ids_in(response.json()):
        if found not in ids and len(ids) < IDS_KEPT:
            ids.append(found)


def real_value(name, value):
    draw = draw_of(name, value)
    if draw % 10 >= 7:
        return value
    if TAKES_PLACE.search(name):
        return PLAN["places"][draw // 10 % len(PLAN["places"])]
    ids = [x for part in known_ids.values() for x in part]
    return ids[draw // 10 % len(ids)] if ids and TAKES_ONE.search(name) else value


def with_real_values(node, name=""):
    if isinstance(node, dict):
        return {k: with_real_values(v, k) if isinstance(k, str) else v for k, v in node.items()}
    if isinstance(node, list):
        return [with_real_values(x, name) for x in node]
    return real_value(name, node) if type(node) is str else node


@schemathesis.hook
def before_call(context, case, kwargs):
    ids = known_ids.get(case.path.split("/")[2])
    for name, value in case.path_parameters.items():
        draw = draw_of(case.operation.label, name, value)
        if ids and isinstance(value, str) and draw % 10 < 7:
            case.path_parameters[name] = quote(ids[draw // 10 % len(ids)], safe="")
    if isinstance(case.body, dict):
        case.body = with_real_values(case.body)
    for name, value in list((case.query or {}).items()):
        if type(value) is str:
            case.query[name] = real_value(name, value)


@schemathesis.hook
def after_call(context, case, response):
    learn_ids(case, response)
    request = response.request
    with open(PLAN["sent"], "a", encoding="utf-8") as f:
        f.write(json.dumps([case.operation.label, response.status_code, draw_of(request.method, request.url, request.body)]) + "\n")


def scope_of(case):
    return case.operation.definition.raw.get("x-scope")


def may_call(case):
    if scope_of(case) == "public" or PLAN["token"] == "user":
        return True
    return PLAN["bearer"] and scope_of(case) in PLAN["boundScopes"] and case.operation.label in PLAN["boundRoutes"]


@schemathesis.check
def no_token_in_answer(ctx, response, case):
    heads = "\n".join(f"{k}: {v}" for k, values in response.headers.items() for v in values)
    assert not any(s.encode() in response.content or s in heads for s in PLAN["secrets"]), "The answer holds a token"


@schemathesis.check
def scope_is_kept(ctx, response, case):
    assert may_call(case) or response.status_code in REFUSED, f"Answered {response.status_code} to a token without the {scope_of(case)} scope or the route"


@schemathesis.check
def stranger_is_refused(ctx, response, case):
    if PLAN["token"] == "stranger" and scope_of(case) != "public" and case.operation.label != PLAN["unwatchedRoute"]:
        assert response.status_code in REFUSED, f"Answered {response.status_code} to a caller that is no agent"


@schemathesis.check
def good_token_is_known(ctx, response, case):
    assert not PLAN["bearer"] or response.status_code != 401, "Did not know a good token"


@schemathesis.check
def good_caller_is_known(ctx, response, case):
    if PLAN["token"] == "mcp":
        assert b'"unknown-caller"' not in response.content or response.status_code != 403, "Did not know a good caller"
