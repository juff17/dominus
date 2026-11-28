"""The folders, files and tmux sockets the hub's Python, Node and shell parts
share, from contract.json beside this file: a copy of ghostty/core/contract.json,
since Claude Code runs this plugin from a copy of its own folder.
tests/contract/shared-paths.test.mjs holds the copy and every reader to it.

Each call reads the environment then, so a test can move a folder."""

import json
import os
from pathlib import Path

CONTRACT = json.loads((Path(__file__).with_name("contract.json")).read_text())


def _env(env):
    return os.environ if env is None else env


def _home(env):
    return env.get("HOME") or str(Path.home())


def directory(name, env=None):
    """A folder: the XDG base its env names (else its fallback), then its name."""
    env = _env(env)
    d = CONTRACT["dirs"][name]
    base = env.get(d["env"]) or d["fallback"].replace("~", _home(env), 1)
    return Path(base) / d["name"]


def file(name, env=None):
    """A file or folder in one of those, unless its override env names another."""
    env = _env(env)
    f = CONTRACT["files"][name]
    override = f.get("override")
    if override and env.get(override):
        return Path(env[override])
    return directory(f["dir"], env) / f["path"]


def socket(name, env=None):
    env = _env(env)
    s = CONTRACT["sockets"][name]
    return env.get(s["env"]) or s["default"]
