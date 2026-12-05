"""Posting an approved comment to a Jira ticket: the one write the hub makes
to Jira itself, so the words posted are exactly the words approved. Agents
only propose; dominusd runs this once the user approves in Alt+A, the tray
or the desktop app.

The credentials are the ones Tickets reads (ghostty/settings/env.ts): the
.env at the install root, or $DOMINUS_ENV_FILE. The token goes in a header
and nowhere else: it is never logged, raised or returned. A scoped token
works only through the api.atlassian.com gateway, found from the site's
tenant_info each time; a classic one (JIRA_TOKEN_KIND=classic) works on the
site itself.

The comment is written in Markdown; Jira's REST v2 takes wiki markup, so
the common Markdown forms are turned into it here. Screenshots are uploaded
as attachments first, then shown where the comment names them."""

import base64
import json
import mimetypes
import os
import re
import secrets
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from agent_hub import contract
from agent_hub.envfile import env_file, parse_env
from agent_hub.log import logger

LOG = logger("jira")

TIMEOUT_S = 30
# A Jira ticket's key: ENG-412.
KEY = re.compile(r"^[A-Z][A-Z0-9_]*-\d+$")
# Only real pictures go up: a proposal's file is the agent's to write, so a
# path in it could name any file of yours.
PICTURES = (b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"GIF87a", b"GIF89a")
MAX_PICTURE = 20 * 1024 * 1024
SCOPES = "write:comment:jira and write:attachment:jira"


class JiraError(RuntimeError):
    """A call that failed: the message is safe to show and log."""


class JiraAuthError(JiraError):
    """Jira refused the token, or there is none."""


# ------------------------------------------------------------ credentials

JIRA_KEYS = ("JIRA_SITE", "JIRA_EMAIL", "JIRA_API_TOKEN", "JIRA_TOKEN_KIND")


def config(env=None):
    """The login, as Tickets reads it (env.ts readEnv): .env, with any JIRA_*
    set in the environment over it."""
    env = os.environ if env is None else env
    path = env_file(env)
    try:
        values = parse_env(path.read_text(encoding="utf-8"))
    except OSError as e:
        values, unread = {}, e.strerror
    else:
        unread = ""
    values.update({k: env[k] for k in JIRA_KEYS if env.get(k)})
    if unread and not values.get("JIRA_API_TOKEN"):
        raise JiraAuthError(f"No Jira login: {path} can't be read ({unread})")
    site = values.get("JIRA_SITE", "").strip().rstrip("/")
    if site and not site.startswith("https://"):
        site = f"https://{site.removeprefix('http://')}"
    gone = [k for k, v in (("JIRA_SITE", site), ("JIRA_EMAIL", values.get("JIRA_EMAIL")),
                           ("JIRA_API_TOKEN", values.get("JIRA_API_TOKEN"))) if not v]
    if gone:
        raise JiraAuthError(f"No Jira login: {', '.join(gone)} not set in {path}")
    return {"site": site, "email": values["JIRA_EMAIL"], "token": values["JIRA_API_TOKEN"],
            "classic": values.get("JIRA_TOKEN_KIND") == "classic"}


# ------------------------------------------------------------ calls

def _auth(c):
    raw = f"{c['email']}:{c['token']}".encode()
    return "Basic " + base64.b64encode(raw).decode()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is a failure: urllib would send the token on to wherever it
    points (an SSO host, plain http), and turn a POST into a GET that posts
    nothing yet reads as done."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _call(c, url, method="GET", data=None, headers=None, auth=True):
    path = urllib.parse.urlsplit(url).path
    req = urllib.request.Request(url, data=data, method=method, headers={"Accept": "application/json", **(headers or {})})
    if auth:
        req.add_unredirected_header("Authorization", _auth(c))
    try:
        with _OPENER.open(req, timeout=TIMEOUT_S) as r:
            body = r.read()
    except urllib.error.HTTPError as e:
        e.close()
        if e.code in (401, 403):
            raise JiraAuthError(f"Jira refused the hub's token (HTTP {e.code} on {path}): it needs {SCOPES}, "
                                "as README.md's Jira part says") from None
        raise JiraError(f"HTTP {e.code} on {path}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise JiraError(f"Jira didn't answer on {path}: {getattr(e, 'reason', e)}") from None
    try:
        return json.loads(body) if body else None
    except ValueError:
        raise JiraError(f"Not JSON from {path}") from None


def base(c):
    if c["classic"]:
        return c["site"]
    info = _call(c, f"{c['site']}/_edge/tenant_info", auth=False)
    cloud = info.get("cloudId") if isinstance(info, dict) else None
    if not cloud or not re.fullmatch(r"[A-Za-z0-9-]+", str(cloud)):
        raise JiraError(f"No cloud id from {c['site']}/_edge/tenant_info")
    return f"https://api.atlassian.com/ex/jira/{cloud}"


# ------------------------------------------------------------ pictures

def picture_dirs(env=None):
    """Where a screenshot may come from: the test runs' folders, and the
    images pasted into the hub. A proposal's file is the agent's to write, so
    a path elsewhere (your documents) isn't uploaded, whatever it holds."""
    state = contract.directory("state", env)
    return [Path(os.path.realpath(state / "runs")), Path(os.path.realpath(contract.file("images", env)))]


def picture(path, env=None):
    """The file's bytes, when it's a picture of a size Jira takes, in one of
    picture_dirs."""
    p = Path(path)
    real = Path(os.path.realpath(p))
    if not any(real.is_relative_to(d) for d in picture_dirs(env)):
        raise JiraError(f"Not in a test run's folder, so not uploaded: {path}")
    try:
        if not p.is_file():
            raise JiraError(f"No such screenshot: {path}")
        if p.stat().st_size > MAX_PICTURE:
            raise JiraError(f"Screenshot over 20 MB: {path}")
        data = p.read_bytes()
    except OSError as e:
        raise JiraError(f"Screenshot not read: {path} ({e.strerror})") from None
    if not (data.startswith(PICTURES) or (data[:4] == b"RIFF" and data[8:12] == b"WEBP")):
        raise JiraError(f"Not a picture, so not uploaded: {path}")
    return data


def names(paths):
    """The name each screenshot is attached under: its own, made unique
    within the comment (screens/01.png and terminal/01.png both go)."""
    out, seen = {}, set()
    for path in paths:
        stem, suffix = os.path.splitext(os.path.basename(path))
        name, n = f"{stem}{suffix}", 2
        while name in seen:
            name, n = f"{stem}-{n}{suffix}", n + 1
        seen.add(name)
        out[path] = name
    return out


def _upload(c, root, key, name, data):
    boundary = secrets.token_hex(16)
    kind = mimetypes.guess_type(name)[0] or "application/octet-stream"
    head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
            f"Content-Type: {kind}\r\n\r\n").encode()
    body = head + data + f"\r\n--{boundary}--\r\n".encode()
    _call(c, f"{root}/rest/api/2/issue/{key}/attachments", "POST", body,
          {"Content-Type": f"multipart/form-data; boundary={boundary}", "X-Atlassian-Token": "no-check"})


# ------------------------------------------------------------ Markdown to wiki markup

FENCE = re.compile(r"^\s*(```|~~~)\s*([\w+-]*)\s*$")
HEADING = re.compile(r"^(#{1,6})\s+(.*)$")
BULLET = re.compile(r"^(\s*)[-*+]\s+(.*)$")
NUMBERED = re.compile(r"^(\s*)\d+[.)]\s+(.*)$")
IMAGE = re.compile(r"!\[([^\]]*)\]\(([^)\s]+)\)")
LINK = re.compile(r"(?<!!)\[([^\]]+)\]\((https?://[^)\s]+)\)")


# Wiki markup reads these as a macro, a link, a table cell or emphasis: in
# plain text they're escaped.
WIKI_SPECIAL = re.compile(r"([{}\[\]|])")
# What a Markdown backslash keeps literal; wiki markup's own backslash keeps
# the same ones literal there.
MD_ESCAPE = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|>~^])")
# # - + start a list at a line's start in wiki markup: escaped, they stay text.
WIKI_ESCAPED = set("{}[]|*_!#-+")
TABLE_ROW = re.compile(r"^\s*\|(.*)\|\s*$")
TABLE_RULE = re.compile(r"^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?\|?\s*$")
KEPT = re.compile(r"\x01(\d+)\x01")


def _escape(text):
    return WIKI_SPECIAL.sub(r"\\\1", text)


def _plain(text):
    """Bold and italic of plain text, which is escaped first. Markup of ours
    already made stands in it as \x01n\x01, which none of this touches."""
    text = _escape(text)
    text = re.sub(r"\*\*\*(?!\s)(.+?)(?<!\s)\*\*\*", "\x00_\\1_\x00", text)
    text = re.sub(r"\*\*(.+?)\*\*|__(.+?)__", lambda m: "\x00" + (m.group(1) or m.group(2)) + "\x00", text)
    text = re.sub(r"(?<![\w*\x00])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"_\1_", text)
    return text.replace("\x00", "*")


def _inline(text, shown):
    """One line's Markdown inline forms. `code`, Markdown's own escapes,
    images and links are made first and kept aside as \x01n\x01, each with
    what it holds already made, so the bold or italic around any of them
    still reads as one, and nothing of theirs is escaped twice."""
    kept = []

    def keep(made):
        kept.append(KEPT.sub(lambda m: kept[int(m.group(1))], made))
        return f"\x01{len(kept) - 1}\x01"

    text = re.sub(r"`([^`]+)`", lambda m: keep("{{" + m.group(1) + "}}"), text)
    text = MD_ESCAPE.sub(lambda m: keep(("\\" + m.group(1)) if m.group(1) in WIKI_ESCAPED else m.group(1)), text)
    text = IMAGE.sub(lambda m: keep(shown(m.group(2), KEPT.sub(lambda k: kept[int(k.group(1))], m.group(1)))), text)
    text = LINK.sub(lambda m: keep("[" + _escape(m.group(1)) + "|" + m.group(2) + "]"), text)
    return KEPT.sub(lambda m: kept[int(m.group(1))], _plain(text))


def _cells(row):
    return [c.strip() for c in re.split(r"(?<!\\)\|", TABLE_ROW.match(row).group(1))]


def _first_row(lines, i):
    """Whether line i starts a table: a row with no row above it."""
    return bool(TABLE_ROW.match(lines[i])) and not (i and TABLE_ROW.match(lines[i - 1]))


def _cell(text):
    # An empty cell would leave || behind, which wiki markup reads as a
    # header cell's edge.
    return text or " "


def wiki(markdown, attached):
    """The comment as Jira's wiki markup. `attached` maps a screenshot's path
    and its file name to the name it was attached under; one the text names
    as ![caption](file) shows there, and the rest follow at the end."""
    used = []

    def shown(ref, caption):
        name = attached.get(ref) or attached.get(os.path.basename(ref))
        if not name:
            # Not one of its screenshots: the text as written, as text.
            return _escape(f"![{caption}]({ref})")
        used.append(name)
        return f"!{name}|thumbnail!" + (f" _{_escape(caption)}_" if caption else "")

    lines = markdown.splitlines()
    out, fence = [], None
    for at, line in enumerate(lines):
        m = FENCE.match(line)
        if fence is not None:
            if m and m.group(1) == fence:
                out.append("{code}")
                fence = None
            else:
                out.append(line)
            continue
        if m:
            fence = m.group(1)
            out.append("{code:" + m.group(2) + "}" if m.group(2) else "{code}")
            continue
        # A table: its header (the row above a |---| rule) as ||h||, its
        # rows as |a|, the rule itself gone.
        if TABLE_RULE.match(line) and at and _first_row(lines, at - 1):
            continue
        if TABLE_ROW.match(line):
            cells = [_cell(_inline(c, shown)) for c in _cells(line)]
            header = _first_row(lines, at) and at + 1 < len(lines) and TABLE_RULE.match(lines[at + 1])
            out.append(("||" + "||".join(cells) + "||") if header else ("|" + "|".join(cells) + "|"))
            continue
        if h := HEADING.match(line):
            out.append(f"h{len(h.group(1))}. {_inline(h.group(2), shown)}")
        elif b := BULLET.match(line):
            out.append("*" * (len(b.group(1).expandtabs(2)) // 2 + 1) + " " + _inline(b.group(2), shown))
        elif n := NUMBERED.match(line):
            out.append("#" * (len(n.group(1).expandtabs(2)) // 2 + 1) + " " + _inline(n.group(2), shown))
        else:
            out.append(_inline(line, shown))
    if fence is not None:
        out.append("{code}")
    rest = [name for name in dict.fromkeys(attached.values()) if name not in used]
    if rest:
        out += ["", *(f"!{name}|thumbnail!" for name in rest)]
    return "\n".join(out).strip("\n")


# ------------------------------------------------------------ the comment

def ticket_key(url, c):
    """The key of a ticket link on the hub's own site: a link elsewhere is
    refused, since the token is only ever sent to that site."""
    u = urllib.parse.urlsplit(url)
    m = re.search(r"/browse/([A-Z][A-Z0-9_]*-\d+)$", u.path.rstrip("/"))
    if not m:
        raise JiraError(f"Not a Jira ticket link: {url}")
    if u.scheme != "https" or u.netloc.lower() != urllib.parse.urlsplit(c["site"]).netloc.lower():
        raise JiraError(f"{url} isn't on the hub's Jira site ({c['site']})")
    return m.group(1)


def comment(url, body, images=(), env=None):
    """Attaches the screenshots, then posts the comment; returns the
    comment's link. A screenshot already on the ticket under its name and
    size (from an attempt that failed after uploading) isn't sent twice."""
    c = config(env)
    key = ticket_key(url, c)
    root = base(c)
    from agent_hub import approvals

    pictures = [(path, picture(path, env)) for path in images]
    attached = names([path for path, _ in pictures])
    if pictures:
        issue = _call(c, f"{root}/rest/api/2/issue/{key}?fields=attachment")
        have = {(a.get("filename"), a.get("size")) for a in ((issue or {}).get("fields") or {}).get("attachment") or []
                if isinstance(a, dict)}
        for path, data in pictures:
            name = attached[path]
            if (name, len(data)) not in have:
                # Past the approval's time limit the next step isn't begun:
                # a POST cut off part way could post twice on a retry.
                approvals.in_time("attaching the screenshots")
                _upload(c, root, key, name, data)
                LOG.info("screenshot attached", id=key, path=str(path), bytes=len(data))
    # By file name only where one screenshot has it: two that share it
    # (screens/01.png, terminal/01.png) are placed by their paths.
    names_of = [os.path.basename(p) for p in attached]
    lookup = {**attached, **{os.path.basename(p): n for p, n in attached.items() if names_of.count(os.path.basename(p)) == 1}}
    text = wiki(body, lookup)
    approvals.in_time("posting the comment")
    made = _call(c, f"{root}/rest/api/2/issue/{key}/comment", "POST", json.dumps({"body": text}).encode(),
                 {"Content-Type": "application/json"})
    cid = str((made or {}).get("id", "")) if isinstance(made, dict) else ""
    link = f"{c['site']}/browse/{key}" + (f"?focusedCommentId={cid}" if cid else "")
    LOG.info("comment posted", id=key, comment=cid, images=len(pictures))
    return link


# ------------------------------------------------------------ the proposal

def ticket_info(url):
    """The ticket where a PR would be, so the tray and the store read it the
    same way."""
    m = re.search(r"/browse/([A-Z][A-Z0-9_]*-\d+)", url)
    if not m:
        raise SystemExit(f"Not a Jira ticket link: {url}")
    return {"key": f"jira:{m.group(1)}", "url": url, "number": m.group(1), "forge": "jira", "repo": m.group(1), "ref": ""}


def proposal_args(pr):
    pr.add_argument("--body", help="the comment in Markdown, exactly as it will be posted")
    pr.add_argument("--image", action="append", help="a screenshot the comment carries, in order")


def proposal(args, script):
    """A `jira` proposal from `propose jira <ticket> --body ... [--image ...]`,
    settled by `script` (the skill's own approval.py)."""
    from agent_hub import approvals

    if args.body is None:
        raise SystemExit("A Jira comment needs --body")
    pr = ticket_info(args.url)
    images = [str(Path(i).expanduser().resolve()) for i in args.image or []]
    for i in images:
        try:
            picture(i)
        except JiraError as e:
            raise SystemExit(str(e)) from None
    p = approvals.new(args.kind, args.session, pr, script)
    p["body"], p["images"] = args.body, images
    n = len(images)
    p["title"] = f"Comment on {pr['number']}" + (f" with {n} screenshot{'s' if n != 1 else ''}" if n else "")
    # One pending comment per session: a tester's evidence proposed again
    # replaces its own, never a worker's comment on the same ticket.
    p["key"] = f"jira:{args.session}"
    p["where"] = pr["repo"]
    return p


def posted(p):
    """Runs an approved `jira` proposal: the comment, as approved, posted."""
    link = comment(p["pr"]["url"], p.get("body") or "", p.get("images") or [])
    return f"Posted to {p['pr']['number']}", {"url": link}
