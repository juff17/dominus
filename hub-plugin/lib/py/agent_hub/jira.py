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

def env_file(env=None):
    """The .env Tickets reads: the install root is the folder above the real
    ghostty folder, which ~/.config/ghostty's links lead to."""
    env = os.environ if env is None else env
    if env.get("DOMINUS_ENV_FILE"):
        return Path(env["DOMINUS_ENV_FILE"])
    config = Path(env.get("XDG_CONFIG_HOME") or Path(env.get("HOME") or Path.home()) / ".config")
    return Path(os.path.realpath(config / "ghostty" / "config.ghostty")).parent.parent / ".env"


def parse_env(text):
    """KEY=value lines, as env.ts reads them: a value may be quoted, and an
    unquoted one ends at " #"."""
    out = {}
    for raw in text.splitlines():
        line = re.sub(r"^\s*export\s+", "", raw).strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if not key or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
            continue
        if value[:1] in ("'", '"') and value.find(value[0], 1) > 0:
            value = value[1:value.find(value[0], 1)]
        else:
            value = re.sub(r"\s+#.*$", "", value).strip()
        out[key] = value
    return out


def config(env=None):
    path = env_file(env)
    try:
        values = parse_env(path.read_text(encoding="utf-8"))
    except OSError as e:
        raise JiraAuthError(f"No Jira login: {path} can't be read ({e.strerror})") from None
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


def _call(c, url, method="GET", data=None, headers=None, auth=True):
    path = urllib.parse.urlsplit(url).path
    h = {"Accept": "application/json", **(headers or {})}
    if auth:
        h["Authorization"] = _auth(c)
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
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

def picture(path):
    """The file's bytes, when it's a picture of a size Jira takes."""
    p = Path(path)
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


def _inline(text, shown):
    """One line's Markdown inline forms, with `code` kept as it is."""
    parts = re.split(r"(`[^`]+`)", text)
    out = []
    for part in parts:
        if part.startswith("`") and part.endswith("`") and len(part) > 1:
            out.append("{{" + part[1:-1] + "}}")
            continue
        part = IMAGE.sub(lambda m: shown(m.group(2), m.group(1)), part)
        part = LINK.sub(lambda m: f"[{m.group(1)}|{m.group(2)}]", part)
        part = re.sub(r"\*\*(.+?)\*\*|__(.+?)__", lambda m: "\x00" + (m.group(1) or m.group(2)) + "\x00", part)
        part = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"_\1_", part)
        out.append(part.replace("\x00", "*"))
    return "".join(out)


def wiki(markdown, attached):
    """The comment as Jira's wiki markup. `attached` maps a screenshot's path
    and its file name to the name it was attached under; one the text names
    as ![caption](file) shows there, and the rest follow at the end."""
    used = []

    def shown(ref, caption):
        name = attached.get(ref) or attached.get(os.path.basename(ref))
        if not name:
            return f"![{caption}]({ref})"
        used.append(name)
        return f"!{name}|thumbnail!" + (f" _{caption}_" if caption else "")

    out, fence = [], None
    for line in markdown.splitlines():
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
    pictures = [(path, picture(path)) for path in images]
    attached = names([path for path, _ in pictures])
    if pictures:
        issue = _call(c, f"{root}/rest/api/2/issue/{key}?fields=attachment")
        have = {(a.get("filename"), a.get("size")) for a in ((issue or {}).get("fields") or {}).get("attachment") or []
                if isinstance(a, dict)}
        for path, data in pictures:
            name = attached[path]
            if (name, len(data)) not in have:
                _upload(c, root, key, name, data)
                LOG.info("screenshot attached", id=key, path=str(path), bytes=len(data))
    lookup = {**attached, **{os.path.basename(p): n for p, n in attached.items()}}
    text = wiki(body, lookup)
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
    p["key"] = "jira"
    p["where"] = pr["repo"]
    return p


def posted(p):
    """Runs an approved `jira` proposal: the comment, as approved, posted."""
    link = comment(p["pr"]["url"], p.get("body") or "", p.get("images") or [])
    return f"Posted to {p['pr']['number']}", {"url": link}
