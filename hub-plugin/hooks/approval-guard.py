#!/usr/bin/env python3
"""PreToolUse hook (Bash and the file tools): denies a command that runs any skill's
`approval.py approve`, or that names dominusd's API socket or token. A proposal goes out under the user's name only once
the user approves it in the Agents tray, the Alt+A popup or the desktop
app, and dominusd runs approve, outside Claude. An agent approving its own proposal
would skip the user, so the agent may propose, list, reject or dismiss,
never approve.

Only what the shell would run counts. The command is lexed the way bash
reads it into simple commands (split at ; & && || | and newlines), and each
one is judged by its command word after env assignments and wrappers such as
env, sudo, timeout or xargs. It's denied when that word is approval.py, or a
Python interpreter whose script is approval.py, and the subcommand is
approve. The text of bash -c and sh -c, eval, $(...), backticks, process
substitutions and the here-documents a shell or Python reads are commands
too and are judged the same way. Python code given to -c or on stdin is
denied when it imports the approvals store and calls approve. Quoted text
that only mentions approval.py approve (a grep pattern, a commit message, a
PR body, a quoted here-document) passes.

This is defence in depth, not a sandbox. It can't see commands built at run
time (`$cmd approve`, `$(echo approval.py) approve`), aliases or functions
defined earlier, a script written to a file and then run, or programs that
run other programs in ways it doesn't know (ssh, tmux send-keys, make,
python -m runpy). A shell or Python reading its program from a pipe is
denied when the whole command mentions approval.py approve at all.

The API socket ($XDG_RUNTIME_DIR/agent-hub/api.sock) and the token beside it
(api.token) answer approve as well, so a command any of whose words names
either, or the variables that override them, is denied too, unless the
command is a text search (grep, rg, ag, git grep), which only reads code.
So is the store of tokens minted for other clients (api-tokens.json in the
state folder): one written into it would let an agent call the API.
The sandbox closes the socket and hides the token besides; this is for an
agent that runs outside it, as every monitor does.

Settings (agent-hub/settings.json) say which proposals approve themselves
(approvals.<kind> = auto), so an agent that rewrote them would approve its
own next proposal: a command that could write the file is denied (a
redirection to it, a program that writes what it's given naming it, sed -i,
an assignment that moves it), as is an approval.py run with the folders it
reads moved for it. Reading settings, or naming them in a message, is fine.

The file tools are judged too (PreToolUse on Read, Grep, Write, Edit,
MultiEdit and NotebookEdit): none may read or write the token or the
socket, and none may write the settings file. Reading settings is fine."""

import fnmatch
import json
import os
import re
import shlex
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib" / "py"))
from agent_hub.log import logger

LOG = logger("approval_guard")

REASON = ("Only the user approves a proposal, in the Agents tray or the Alt+A popup. Leave it pending and "
          "wait for its [approval] event; you may propose, list, reject or dismiss, never approve.")
API_REASON = ("dominusd's API socket and token are the user's: an agent doesn't call the API. Use the skill's own "
              "scripts, and leave approvals to the user in the Agents tray or the Alt+A popup.")
SETTINGS_REASON = ("Settings are the user's, and say which proposals approve themselves: an agent doesn't change "
                   "them. Ask the user to change it in Settings or the desktop app.")
# A word that names the socket or the token: as a file, inside a script
# given to a shell, or by the variables that point elsewhere.
API_WORD = re.compile(r"(?:^|[/\s'\"=:])api\.(?:sock|token)\b|\bapi-tokens\.json\b|\bDOMINUS_API_(?:SOCKET|TOKEN_FILE)\b")
# The settings file, by its place under the state folder or the variable
# that moves it.
SETTINGS_WORD = re.compile(r"agent-hub/settings\.json\b|\bAGENT_HUB_SETTINGS\b")
# An assignment that moves the files approval.py reads (the settings that say
# what approves itself, the approvals folder and its log) for the command it
# runs: one pointing them at a copy the agent wrote would approve unasked.
MOVES_STATE = re.compile(r"^(?:XDG_STATE_HOME|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|HOME|AGENT_HUB_\w+)=")
# Programs that write the files they're named: what can't name settings.
FILE_WRITERS = {"tee", "mv", "cp", "dd", "truncate", "install", "rm", "ln", "touch", "rsync",
                "python", "python3", "node", "perl", "ruby", "bash", "sh", "zsh", "dash"}
# The file tools and the field each names its file in; the ones that write.
FILE_TOOLS = {"Read": "file_path", "Grep": "path", "Write": "file_path", "Edit": "file_path",
              "MultiEdit": "file_path", "NotebookEdit": "notebook_path"}
WRITERS = {"Write", "Edit", "MultiEdit", "NotebookEdit"}
SEARCHERS = {"grep", "egrep", "fgrep", "rg", "ag", "ack"}
# Used when the command can't be lexed (an unclosed quote) and for text a
# shell or Python reads from a pipe: any approval.py followed by approve, so
# what the guard can't follow never lets one through.
LOOSE = re.compile(r"approval\.py\b['\"]?\s+['\"]?approve\b")
# approval.py and approve as items of an argv list in Python code.
LISTED = re.compile(r"approval\.py['\"]\s*,\s*['\"]approve['\"]")
APPROVE_CALL = re.compile(r"\bapprove\w*\s*\(")
STORE_IMPORT = re.compile(r"\bagent_hub\b[\s\S]*\bapprovals\b|\bimport\s+approval\b|\bfrom\s+approval\s+import\b")

SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "busybox"}
PYTHON = re.compile(r"^(python(\d+(\.\d+)?)?|pypy3?)$")
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\[[^]]*\])?\+?=")
RESERVED = {"!", "{", "}", "if", "then", "else", "elif", "fi", "do", "done", "while", "until", "coproc"}
# Programs that run the rest of their arguments as a command, with the
# options of each that take a value (so the value isn't taken for the command).
WRAPPERS = {
    "env": {"-u", "--unset", "-C", "--chdir"},
    "command": set(), "builtin": set(), "exec": {"-a"}, "nohup": set(), "setsid": set(),
    "time": {"-f", "--format", "-o", "--output"},
    "nice": {"-n", "--adjustment"},
    "timeout": {"-s", "--signal", "-k", "--kill-after"},
    "stdbuf": {"-i", "-o", "-e"},
    "sudo": {"-u", "--user", "-g", "--group", "-C", "-D", "-h", "-p", "-U", "-r", "-t", "-T"},
    "doas": {"-u", "-C"},
    "xargs": {"-I", "-i", "-n", "-L", "-l", "-P", "-d", "-E", "-e", "-s", "-a", "--max-args", "--max-procs",
              "--delimiter", "--arg-file", "--replace", "--max-lines", "--max-chars", "--eof"},
}
# Deeper than this is no command a skill writes, so it's denied rather than followed.
MAX_DEPTH = 8
# A word the shell would expand to the names of files that match it.
GLOB = re.compile(r"[*?\[]")


class Command:
    """One simple command: its words with quotes removed, the text its
    here-documents and here-strings feed it on stdin, and the files its
    redirections read or write."""

    def __init__(self):
        self.words, self.stdin, self.targets = [], [], []


class Lexer:
    """Reads a bash command into the simple commands it runs. Commands inside
    $(...), backticks, process substitutions and unquoted here-documents land
    in the same flat list, since they run as well. Raises ValueError on an
    unclosed quote or substitution."""

    def __init__(self, text):
        self.s = text
        self.commands = []

    def run(self):
        self.script(0, stop=False)
        return self.commands

    def script(self, i, stop):
        """Lexes from i to the end, or with stop up to the `)` that closes a
        $( or <(, and returns the index after it."""
        s, n = self.s, len(self.s)
        state = {"cmd": Command(), "word": None, "quoted": False, "redirect": None}
        pending = []  # here-documents whose bodies start after this line
        depth = 0

        def add(text, quoted=False):
            if state["word"] is None:
                state["word"] = []
            state["word"].append(text)
            state["quoted"] |= quoted

        def end_word():
            word = state["word"]
            if word is None:
                return
            text, redirect, cmd = "".join(word), state["redirect"], state["cmd"]
            if redirect in ("<<", "<<-"):
                pending.append((text, redirect == "<<-", state["quoted"], cmd.stdin))
            elif redirect == "<<<":
                cmd.stdin.append(text)
            elif redirect is None:
                cmd.words.append(text)
            else:
                cmd.targets.append(text)
            state.update(word=None, quoted=False, redirect=None)

        def end_command():
            end_word()
            cmd = state["cmd"]
            if cmd.words or cmd.stdin or cmd.targets:
                self.commands.append(cmd)
            state["cmd"] = Command()

        while i < n:
            c = s[i]
            if c == "\\":
                if s.startswith("\n", i + 1):
                    i += 2
                    continue
                add(s[i + 1:i + 2], quoted=True)
                i += 2
            elif c == "'":
                j = s.find("'", i + 1)
                if j < 0:
                    raise ValueError("unclosed '")
                add(s[i + 1:j], quoted=True)
                i = j + 1
            elif c == '"':
                text, i = self.quoted(i + 1, '"')
                add(text, quoted=True)
            elif s.startswith("$((", i):
                j = self.arithmetic(i + 3)
                add(s[i:j])
                i = j
            elif s.startswith("$(", i) or (c in "<>" and s.startswith("(", i + 1)):
                j = self.script(i + 2, stop=True)
                add(s[i:j])
                i = j
            elif s.startswith("${", i):
                text, i = self.quoted(i + 2, "}")
                add("${" + text + "}")
            elif c == "`":
                j = self.backtick(i + 1)
                add(s[i:j])
                i = j
            elif c in " \t":
                end_word()
                i += 1
            elif c == "#" and state["word"] is None:
                j = s.find("\n", i)
                i = n if j < 0 else j
            elif c == "\n":
                end_command()
                i = self.heredocs(i + 1, pending)
                pending.clear()
            elif s.startswith("((", i) and state["word"] is None and not state["cmd"].words:
                # An arithmetic command: its << is a shift, not a here-document.
                i = self.arithmetic(i + 2)
            elif c == "&" and s.startswith(">", i + 1):
                end_word()
                state["redirect"] = "target"
                i += 3 if s.startswith(">>", i + 1) else 2
            elif c in "<>":
                word = state["word"]
                if word is not None and "".join(word).isdigit() and not state["quoted"]:
                    state.update(word=None, quoted=False)  # the file descriptor of 2>
                else:
                    end_word()
                op = next(o for o in ("<<<", "<<-", "<<", "<>", ">>", ">|", ">&", "<&", "<", ">") if s.startswith(o, i))
                state["redirect"] = op if op in ("<<<", "<<-", "<<") else "target"
                i += len(op)
            elif c in ";&|()":
                end_command()
                if c == "(":
                    depth += 1
                elif c == ")":
                    if depth == 0 and stop:
                        return i + 1
                    depth -= 1
                i += 2 if s[i:i + 2] in (";;", ";&", "&&", "||", "|&") else 1
            else:
                add(c)
                i += 1
        if stop:
            raise ValueError("unclosed $(")
        end_command()
        return n

    def quoted(self, i, end):
        """Reads double-quoted text from i up to `end` (None for the end of the
        text), lexing the $(...) and backticks in it, and returns the text and
        the index after `end`."""
        s, n, out = self.s, len(self.s), []
        while i < n:
            c = s[i]
            if c == end:
                return "".join(out), i + 1
            if c == "\\" and i + 1 < n:
                out.append(s[i + 1] if s[i + 1] in '$`"\\\n' else s[i:i + 2])
                i += 2
                continue
            if s.startswith("$((", i):
                j = self.arithmetic(i + 3)
            elif s.startswith("$(", i):
                j = self.script(i + 2, stop=True)
            elif c == "`":
                j = self.backtick(i + 1)
            else:
                out.append(c)
                i += 1
                continue
            out.append(s[i:j])
            i = j
        if end is None:
            return "".join(out), n
        raise ValueError(f"unclosed {end}")

    def arithmetic(self, i):
        """Skips $(( ... )) or (( ... )) from just inside it, lexing any $(...)
        in it, and returns the index after the closing parentheses."""
        s, n, depth = self.s, len(self.s), 2
        while i < n:
            if s.startswith("$((", i):
                i = self.arithmetic(i + 3)
            elif s.startswith("$(", i):
                i = self.script(i + 2, stop=True)
            elif s[i] == "`":
                i = self.backtick(i + 1)
            else:
                depth += {"(": 1, ")": -1}.get(s[i], 0)
                i += 1
                if depth == 0:
                    return i
        raise ValueError("unclosed $((")

    def backtick(self, i):
        """Lexes the command in `...` from just inside it and returns the index
        after the closing backtick."""
        s, n, j = self.s, len(self.s), i
        while j < n and s[j] != "`":
            j += 2 if s[j] == "\\" else 1
        if j >= n:
            raise ValueError("unclosed `")
        inner = re.sub(r"\\([`$\\])", r"\1", s[i:j])
        self.commands.extend(Lexer(inner).run())
        return j + 1

    def heredocs(self, i, pending):
        """Reads the bodies of the here-documents opened on the line that just
        ended, from i, and returns the index after the last one. An unquoted
        delimiter means the shell expands the body, so its $(...) and
        backticks run."""
        s, n = self.s, len(self.s)
        for delimiter, strip_tabs, quoted, stdin in pending:
            lines = []
            while i < n:
                j = s.find("\n", i)
                j = n if j < 0 else j
                line, i = s[i:j], min(j + 1, n)
                if (line.lstrip("\t") if strip_tabs else line) == delimiter:
                    break
                lines.append(line)
            body = "\n".join(lines)
            if not quoted:
                inner = Lexer(body)
                body = inner.quoted(0, None)[0]
                self.commands.extend(inner.commands)
            stdin.append(body)
        return i


def subcommand(args):
    """approval.py's subcommand: the first argument that isn't an option."""
    return next((a for a in args if not a.startswith("-")), None)


def unwrap(words):
    """The command a simple command runs, past env assignments, reserved
    words and wrappers such as env, sudo, timeout and xargs."""
    i = 0
    while i < len(words):
        word = words[i]
        if word in RESERVED or ASSIGNMENT.match(word):
            i += 1
            continue
        name = Path(word).name
        if name not in WRAPPERS:
            break
        i += 1
        while i < len(words) and words[i].startswith("-") and words[i] != "-":
            option = words[i]
            i += 1
            if option == "--":
                break
            if name == "env" and (option in ("-S", "--split-string") or option.startswith("--split-string=")):
                # env -S splits one argument into the command's words.
                text = option.partition("=")[2] if "=" in option else (words[i] if i < len(words) else "")
                rest = words[i + (0 if "=" in option else 1):]
                try:
                    return unwrap(shlex.split(text) + rest)
                except ValueError:
                    return ["approval.py", "approve"] if LOOSE.search(text) else []
            if option in WRAPPERS[name]:
                i += 1
        if name == "timeout":
            i += 1  # the duration
    return words[i:]


def code_approves(code):
    """Python source that imports the approvals store and calls approve, or
    runs approval.py approve as a subprocess."""
    if LOOSE.search(code) or LISTED.search(code):
        return True
    return bool(STORE_IMPORT.search(code) and APPROVE_CALL.search(code))


def python_approves(args, stdin, whole):
    i = 0
    while i < len(args):
        arg = args[i]
        if arg == "-":
            break
        if arg == "--":
            i += 1
            break
        if arg.startswith("--"):
            i += 2 if arg == "--check-hash-based-pycs" else 1
            continue
        if not arg.startswith("-"):
            break
        # A cluster of flags such as -IBc: c, m, W and X take the rest of the
        # word or the next word as their value.
        flags, step = arg[1:], 1
        for k, flag in enumerate(flags):
            if flag in "cmWX":
                value, step = (flags[k + 1:], 1) if flags[k + 1:] else (args[i + 1] if i + 1 < len(args) else "", 2)
                if flag == "c":
                    return code_approves(value)
                if flag == "m":
                    # Run as a module, from its folder or PYTHONPATH: the
                    # same script under another name.
                    rest = args[i + step:]
                    last = value.rsplit(".", 1)[-1]
                    if last == "approval":
                        return subcommand(rest) == "approve"
                    if last == "runpy":
                        return bool(rest) and Path(rest[0]).name == "approval.py" and subcommand(rest[1:]) == "approve"
                    return False
                break
        i += step
    script = args[i] if i < len(args) else "-"
    if script != "-":
        return Path(script).name == "approval.py" and subcommand(args[i + 1:]) == "approve"
    if stdin:
        return any(code_approves(body) for body in stdin)
    return bool(LOOSE.search(whole))


def shell_approves(args, stdin, whole, depth):
    command_mode, i = False, 0
    while i < len(args):
        arg = args[i]
        if arg == "--":
            i += 1
            break
        if arg[:1] in "-+" and len(arg) > 1:
            if not arg.startswith("--"):
                command_mode |= "c" in arg[1:]
                # -o and -O take an option name: bash -euo pipefail -c '...'
                if "o" in arg[1:] or "O" in arg[1:]:
                    i += 1
            i += 1
            continue
        break
    if i < len(args):
        return command_mode and runs_approve(args[i], depth + 1)
    if stdin:
        return any(runs_approve(body, depth + 1) for body in stdin)
    return bool(LOOSE.search(whole))


def approves(words, stdin, whole, depth):
    words = unwrap(words)
    if not words:
        return False
    name, args = Path(words[0]).name, words[1:]
    if name == "approval.py":
        return subcommand(args) == "approve"
    if PYTHON.match(name):
        return python_approves(args, stdin, whole)
    if name in SHELLS:
        if name == "busybox" and args and args[0] in SHELLS:
            args = args[1:]
        return shell_approves(args, stdin, whole, depth)
    if name == "eval":
        return runs_approve(" ".join(args), depth + 1)
    if name == "find":
        # find ... -exec CMD ... ; runs CMD for every file.
        for k, word in enumerate(args):
            if word in ("-exec", "-execdir", "-ok", "-okdir"):
                end = next((e for e in range(k + 1, len(args)) if args[e] in (";", "+")), len(args))
                if approves(args[k + 1:end], [], whole, depth + 1):
                    return True
    return False


def runs_approve(command, depth=0):
    if depth > MAX_DEPTH:
        return True
    try:
        commands = Lexer(command).run()
    except ValueError as e:
        LOG.debug("command unparsable", err=e)
        return bool(LOOSE.search(command))
    return any(approves(c.words, c.stdin, command, depth) for c in commands)


def _path_of(word, cwd):
    """The file a word names, as the shell finds it: ~ and $VARS expanded from
    the environment the hook runs in (the session's), joined to the folder the
    command runs in. A --flag=value names its value. One holding glob
    characters stays a pattern."""
    if word.startswith("-") and "=" in word:
        word = word.split("=", 1)[1]
    w = os.path.expanduser(os.path.expandvars(word))
    if not w or "\n" in w or "\0" in w:
        return None
    return os.path.normpath(os.path.join(cwd, w))


def _hits(word, cwd, files):
    """Whether a word names one of `files`, a glob that matches one, or a
    link to one, however it spells the path (relative, //, ./, a variable)."""
    p = _path_of(word, cwd)
    if not p:
        return False
    if GLOB.search(p):
        return any(fnmatch.fnmatchcase(str(f), p) for f in files)
    if any(p == str(f) for f in files):
        return True
    try:
        return any(os.path.realpath(p) == str(f) for f in files)
    except (OSError, ValueError):
        return False


def _walk(commands, cwd):
    """Each simple command with the folder it runs in: a cd moves it for the
    commands after it, as near as a flat list can say."""
    for c in commands:
        yield c, cwd
        words = unwrap(c.words)
        if words and words[0] == "cd":
            arg = next((a for a in words[1:] if not a.startswith("-")), None)
            cwd = (_path_of(arg, cwd) if arg else os.path.expanduser("~")) or cwd


def names_file(command, files, cwd):
    """Whether a simple command, past its wrappers, names one of `files` by
    any spelling: a redirection whatever the command, else any word unless
    it's a search of text."""
    if not files:
        return False
    try:
        commands = Lexer(command).run()
    except ValueError as e:
        LOG.debug("command unparsable", err=e)
        return False
    for c, at in _walk(commands, cwd):
        if any(_hits(t, at, files) for t in c.targets):
            return True
        words = unwrap(c.words)
        if not words:
            continue
        name = Path(words[0]).name
        if name in SEARCHERS or (name == "git" and "grep" in words[1:2]):
            continue
        if any(_hits(w, at, files) for w in c.words):
            return True
    return False


def names(command, word):
    """Whether a simple command, past its wrappers, has a word `word` finds.
    A search of text is let through."""
    try:
        commands = Lexer(command).run()
    except ValueError as e:
        LOG.debug("command unparsable", err=e)
        return bool(word.search(command))
    for c in commands:
        # A redirection reads or writes the file whatever the command is.
        if any(word.search(t) for t in c.targets):
            return True
        words = unwrap(c.words)
        if not words:
            continue
        name = Path(words[0]).name
        if name in SEARCHERS or (name == "git" and "grep" in words[1:2]):
            continue
        # The whole command: an assignment before it names a socket too.
        if any(word.search(w) for w in c.words + c.stdin):
            return True
    return False


def writes_settings(command, cwd=None):
    """Whether a command could write the settings file: a redirection to it,
    a program that writes the files it's given (sed -i too) naming it, or an
    assignment that points settings elsewhere for what it runs. Reading them
    (cat, jq, grep) and naming them in text (a commit message) go through.
    The file is found however it's spelled: relative after a cd, through a
    variable, //, ./ or a glob."""
    try:
        commands = Lexer(command).run()
    except ValueError as e:
        LOG.debug("command unparsable", err=e)
        return bool(SETTINGS_WORD.search(command))
    settings = [f for f in (_contract_file("settings"),) if f]
    for c, at in _walk(commands, cwd or os.getcwd()):
        if any(SETTINGS_WORD.search(t) or _hits(t, at, settings) for t in c.targets):
            return True
        if any(w.startswith("AGENT_HUB_SETTINGS=") for w in c.words):
            return True
        words = unwrap(c.words)
        if not words or not any(SETTINGS_WORD.search(w) or _hits(w, at, settings) for w in words[1:] + c.stdin):
            continue
        name = Path(words[0]).name
        if name in FILE_WRITERS:
            return True
        if name == "sed" and any(w.startswith(("-i", "--in-place")) for w in words[1:]):
            return True
    return False


def moves_state(command):
    """Whether a command line runs approval.py with the folders it reads
    (its settings, its approvals and their log) moved for it: an assignment,
    env X= or export X= anywhere in the same line."""
    try:
        commands = Lexer(command).run()
    except ValueError as e:
        LOG.debug("command unparsable", err=e)
        return False
    # approval.py anywhere in what runs (python3 -u approval.py, a wrapper's
    # options), or run as a module.
    def runs_it(words):
        w = unwrap(words)
        return any(Path(x).name == "approval.py" for x in w) or any(
            x.startswith("-m") and (x[2:] or (w[k + 1] if k + 1 < len(w) else "")).rsplit(".", 1)[-1] == "approval"
            for k, x in enumerate(w))
    runs = any(runs_it(c.words) for c in commands)
    return runs and any(MOVES_STATE.match(w) for c in commands for w in c.words)


def touches_api(command, cwd=None):
    """Whether a command names the API socket, the token or the store of
    minted tokens, by name or by any path that reaches them (a glob, a
    variable, relative after a cd)."""
    secrets = [f for f in (_contract_file("api"), _contract_file("apiToken"), _contract_file("apiTokens")) if f]
    return names(command, API_WORD) or names_file(command, secrets, cwd or os.getcwd())


def _contract_file(name):
    try:
        from agent_hub import contract
        return Path(contract.file(name)).resolve()
    except (OSError, KeyError, ValueError) as e:
        LOG.warning("contract unreadable", err=e)
        return None


def file_refusal(tool, tool_input):
    """Why a file tool may not touch the file it names, or None."""
    raw = (tool_input or {}).get(FILE_TOOLS[tool]) or ""
    if not isinstance(raw, str) or not raw:
        return None
    path = Path(raw).expanduser()
    try:
        real = path.resolve()
    except OSError as e:
        # A link loop or an unreadable folder: the path as given is still
        # judged by its name, which is what the denials match first.
        LOG.debug("path unresolvable", err=e)
        real = path
    secrets = [f for f in (_contract_file("api"), _contract_file("apiToken")) if f]
    if path.name in ("api.sock", "api.token") or real in secrets:
        return API_REASON
    # A search of the folder they're in reads them as much as naming them.
    if tool == "Grep" and any(str(f).startswith(f"{real}/") for f in secrets):
        return API_REASON
    # The minted tokens' store holds only hashes: reading it is harmless,
    # writing it would let an agent in.
    store = _contract_file("apiTokens")
    if tool in WRITERS and (path.name == "api-tokens.json" or (store and real == store)):
        return API_REASON
    if tool in WRITERS and (SETTINGS_WORD.search(str(path)) or real == _contract_file("settings")):
        return SETTINGS_REASON
    return None


def main():
    try:
        payload = json.load(sys.stdin)
    except ValueError as e:
        LOG.warning("hook input unreadable", err=e)
        return 0
    if not isinstance(payload, dict):
        return 0
    tool = payload.get("tool_name")
    if tool in FILE_TOOLS:
        reason = file_refusal(tool, payload.get("tool_input"))
        if not reason:
            return 0
        LOG.info("file use denied", tool=tool, path=str((payload.get("tool_input") or {}).get(FILE_TOOLS[tool]))[:500])
    elif tool == "Bash":
        command = (payload.get("tool_input") or {}).get("command") or ""
        if not isinstance(command, str):
            return 0
        # The folder the command starts in, for the paths it spells relative.
        cwd = payload.get("cwd") if isinstance(payload.get("cwd"), str) and payload.get("cwd") else os.getcwd()
        if runs_approve(command):
            LOG.info("approve denied", command=command[:500])
            reason = REASON
        elif touches_api(command, cwd):
            LOG.info("api use denied", command=command[:500])
            reason = API_REASON
        elif writes_settings(command, cwd) or moves_state(command):
            LOG.info("settings change denied", command=command[:500])
            reason = SETTINGS_REASON
        else:
            return 0
    else:
        return 0
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                             "permissionDecisionReason": reason}}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
