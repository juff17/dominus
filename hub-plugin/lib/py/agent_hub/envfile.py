"""Where the install's .env is, and reading it as Tickets does
(ghostty/settings/env.ts). Kept apart from agent_hub.jira so the approval
guard, which runs on every Bash call, finds the file without loading an
HTTP client. Nothing here reads a value out loud: callers get a dict."""

import os
import re
from pathlib import Path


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
            value = re.sub(r"(^|\s+)#.*$", "", value).strip()
        out[key] = value
    return out
