import json
import os
import re
import socket
import sys
from urllib.parse import quote, unquote
from zlib import crc32

import requests
import requests.adapters
import schemathesis
import urllib3.connection

with open(os.environ["FUZZ_PLAN"], encoding="utf-8") as f:
    PLAN = json.load(f)

STREAM_SECONDS = 0.2
STRANGERS = ["0", "-1", "1", "x", "1e3", "4194303", "99999999999"]
REFUSED = (401, 403)
TAKES_ONE = re.compile(r"id|key|refs?|name|url|target|place|answering|selection", re.IGNORECASE)
TAKES_PLACE = re.compile(r"folder|path|worktree|repo|root", re.IGNORECASE)
WORDS = re.compile(r"[A-Z]?[a-z]+|[A-Z]+")
OWN_NAMES = ("id", "key")
OTHER_NAMES = ("name", "ref", "file")
CHANGES_SETTINGS = re.compile(r"(?!GET )\w+ /v1/(settings|tickets/board)\b")
VALUES_KEPT = 60
PARENTS_TRIED = 40
PLACEHOLDERS = ("0", "", 0)
READ_SECONDS = 20
readable = set()
known_lists = {}
known_values = {}
answers = {}
worked = {}
reading_for = None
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
    note_readable(raw_schema)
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


def resolved(schema, node):
    ref = node.get("$ref")
    if not ref:
        return node
    for part in ref.removeprefix("#/").split("/"):
        schema = schema[part]
    return schema


def note_readable(schema):
    for path, item in schema["paths"].items():
        get = item.get("get")
        if not get or path.startswith("/v1/snapshot"):
            continue
        parameters = [resolved(schema, p) for p in [*item.get("parameters", []), *get.get("parameters", [])]]
        answer = resolved(schema, get["responses"].get("200") or get["responses"].get(200) or {})
        if "application/json" in answer.get("content", {}) and not any(p.get("required") and p["in"] != "path" for p in parameters):
            readable.add(parts_of(path))


def parts_of(path):
    return tuple("{}" if p.startswith("{") else p for p in path.split("/")[2:])


def learn_values(node, into=known_values):
    if isinstance(node, list):
        for x in node:
            learn_values(x, into)
    elif isinstance(node, dict):
        for name, value in node.items():
            if isinstance(value, str) and 0 < len(value) < 200:
                found = into.setdefault(name.lower(), [])
                if value not in found and len(found) < VALUES_KEPT:
                    found.append(value)
            else:
                learn_values(value, into)


def learn_list(at, items):
    known_lists[at] = items
    for item in items:
        if isinstance(item, dict):
            for own in {str(item[name]) for name in OWN_NAMES if item.get(name) is not None}:
                for name, value in item.items():
                    if isinstance(value, list):
                        learn_list((*at, own, name), value)


def learn(at, body):
    learn_values(body)
    if not isinstance(body, dict):
        return
    lists = {name: value for name, value in body.items() if isinstance(value, list)}
    own = at[-1] if at[-1] in lists else next((name for name, value in lists.items() if value and isinstance(value[0], dict)), None)
    for name, value in lists.items():
        learn_list(at if name == own else (*at, name), value)
        if (name,) not in readable:
            learn_list((name,), value)


def read(at):
    if PLAN["token"] not in ("user", "mcp"):
        return None
    if at not in answers:
        response = requests.get("http://dominusd/v1/" + "/".join(quote(p, safe="") for p in at), timeout=READ_SECONDS)
        answers[at] = response.json() if response.status_code == 200 else None
        if answers[at] is not None:
            learn(at, answers[at])
    return answers[at]


def field_of(item, *names):
    return next((str(item[x]) for x in names if item.get(x) not in (None, "")), None) if isinstance(item, dict) else str(item)


def one_of(items, name, draw):
    if name == "n":
        at = draw % len(items)
        return str(items[at].get("n", at) if isinstance(items[at], dict) else at)
    wanted = (name, WORDS.findall(name)[-1].lower())
    inside = [x for item in items if isinstance(item, dict) for v in item.values() if isinstance(v, list) for x in v if isinstance(x, dict)]
    for some in (items, inside):
        found = [x for x in (field_of(item, *wanted) for item in some) if x]
        if found:
            return found[draw % len(found)]
    return field_of(items[draw % len(items)], *OWN_NAMES, *OTHER_NAMES)


def items_at(at, shape):
    if shape in readable:
        read(at)
    elif shape[:-1] in readable:
        read(at[:-1])
    return known_lists.get(at)


def leads_on(at, template, shape, i):
    after = next((j for j in range(i + 1, len(template)) if template[j].startswith("{")), None)
    return after is None or bool(items_at((*at, *template[i + 1 : after]), shape[:after]))


def real_id(at, template, shape, i, value):
    name = template[i][1:-1]
    draw = draw_of(PLAN["seed"], reading_for, at, name, value)
    items = items_at(at, shape[:i])
    if not items or type(value) not in (str, int) or (draw % 10 >= 8 and value not in PLACEHOLDERS):
        return None
    if (at, name) in worked:
        return worked[(at, name)]
    first = None
    for k in range(min(len(items), PARENTS_TRIED)):
        found = one_of(items, name, draw // 10 + k)
        if found is not None and leads_on((*at, found), template, shape, i):
            return found
        first = first or found
    return first


def bind_path(case, broken):
    template = case.operation.path.split("/")[2:]
    shape = parts_of(case.operation.path)
    at = ()
    for i, part in enumerate(template):
        if part.startswith("{"):
            name = part[1:-1]
            value = case.path_parameters.get(name)
            part = None if name in broken else real_id(at, template, shape, i, value)
            if part is None:
                part = unquote(str(value))
            else:
                case.path_parameters[name] = quote(part, safe="")
        at = (*at, part)
    return at


def remember_path(case):
    at = ()
    for part in case.operation.path.split("/")[2:]:
        if part.startswith("{"):
            name = part[1:-1]
            value = unquote(str(case.path_parameters[name]))
            worked[(at, name)] = value
            part = value
        at = (*at, part)


def values_near(case, at):
    shape = parts_of(case.operation.path)
    near = {}
    for other in sorted(readable):
        if "{}" in shape and other[:-1] in (shape[:-1], shape[:-2]) and (other[-1] != "{}" or other == shape[:-1]):
            learn_values(read((*at[: len(other) - 1], at[len(other) - 1] if other[-1] == "{}" else other[-1])), near)
    return near


def names_for(name):
    words = [w.lower() for w in WORDS.findall(name)] or [name.lower()]
    return list(dict.fromkeys([name.lower(), name.lower().removesuffix("s"), words[-1], words[-1].removesuffix("s")]))


def owned_value(name, draw):
    words = [w.lower() for w in WORDS.findall(name)]
    if len(words) < 2:
        return None
    field = words[-1].removesuffix("s")
    for at in sorted(readable):
        if at[-1] == f"{''.join(words[:-1])}s" and "{}" not in at:
            read(at)
            found = [x for x in (field_of(item, field) for item in known_lists.get(at, [])) if x]
            return found[draw % len(found)] if found else None
    return None


def real_value(name, value, near):
    draw = draw_of(name, value)
    if draw % 10 >= 7:
        return value
    draw //= 10
    if TAKES_PLACE.search(name) and draw % 4 == 0:
        return PLAN["places"][draw // 4 % len(PLAN["places"])]
    if TAKES_ONE.search(name) or TAKES_PLACE.search(name):
        found = owned_value(name, draw)
        if found is not None:
            return found
        for known in (near, PLAN["values"], {} if TAKES_PLACE.search(name) else known_values):
            for wanted in names_for(name):
                if known.get(wanted):
                    return known[wanted][draw % len(known[wanted])]
    return PLAN["places"][draw % len(PLAN["places"])] if TAKES_PLACE.search(name) else value


def broken_names(case):
    if not case.meta or not case.meta.generation.mode.is_negative:
        return set()
    data = case.meta.phase.data
    mutated = {str(part) for m in data.mutations for part in (*m.path, *m.schema_pointer.split("/"), m.parameter)}
    return {*mutated, *(data.location or "").split("/"), data.parameter}


def with_real_values(node, near, broken, name=""):
    if isinstance(node, dict):
        return {k: with_real_values(v, near, broken, k) if isinstance(k, str) and k not in broken else v for k, v in node.items()}
    if isinstance(node, list):
        return [with_real_values(x, near, broken, name) for x in node]
    return real_value(name, node, near) if type(node) is str else node


def repair_settings():
    requests.delete("http://dominusd/v1/settings", timeout=READ_SECONDS).raise_for_status()
    answer = requests.patch("http://dominusd/v1/settings", json=PLAN["settings"], timeout=READ_SECONDS)
    assert answer.status_code == 200, f"The fake world's settings were not put back: {answer.status_code} {answer.text}"
    for path in ("prs", "pipelines"):
        requests.get(f"http://dominusd/v1/{path}?refresh=true", timeout=READ_SECONDS)
    requests.post("http://dominusd/v1/tickets/refresh?wait=true", timeout=READ_SECONDS)


@schemathesis.hook
def before_call(context, case, kwargs):
    global reading_for
    if reading_for != case.operation.label:
        if PLAN["settings"] and CHANGES_SETTINGS.match(reading_for or ""):
            repair_settings()
        reading_for = case.operation.label
        answers.clear()
        worked.clear()
    broken = broken_names(case)
    at = bind_path(case, broken)
    query = [name for name, value in (case.query or {}).items() if type(value) is str and name not in broken]
    near = values_near(case, at) if isinstance(case.body, dict) or query else {}
    if isinstance(case.body, dict):
        case.body = with_real_values(case.body, near, broken)
    for name in query:
        case.query[name] = real_value(name, case.query[name], near)


@schemathesis.hook
def after_call(context, case, response):
    if response.status_code < 300:
        if "json" in response.headers.get("content-type", [""])[0]:
            learn_values(response.json())
        if case.operation.method.upper() != "GET":
            remember_path(case)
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
