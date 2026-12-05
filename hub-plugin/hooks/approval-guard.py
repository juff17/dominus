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
run other programs in ways it doesn't know (ssh, tmux send-keys, make). A
shell or Python reading its program from a pipe is denied when the whole
command mentions approval.py approve at all. Any error of its own denies:
a hook that fails lets the command run.

The API socket ($XDG_RUNTIME_DIR/agent-hub/api.sock) and the token beside it
(api.token) answer approve as well, so a command any of whose words names
either, or the variables that override them, is denied too, however the
path is spelled (relative after a cd, a glob, braces, a variable, inside
bash -c), unless the command is a text search (grep, rg, ag, git grep) that
doesn't read them, which only reads code. So is a command that could write
the store of tokens minted for other clients (api-tokens.json in the state
folder): one written into it would let an agent call the API. That store
holds only hashes, so reading it or naming it in text is fine.
The sandbox closes the socket and hides the token besides; this is for an
agent that runs outside it, as every monitor does.

Settings (agent-hub/settings.json) say which proposals approve themselves
(approvals.<kind> = auto), so an agent that rewrote them would approve its
own next proposal: a command that could write the file is denied (a
redirection to it, a program that writes what it's given naming it, sed -i,
any program not known only to read given its path, an assignment that
moves it), as is an approval.py run with the folders it reads moved for it.
Reading settings, or naming them in a message, is fine.

The file tools are judged too (PreToolUse on Read, Grep, Write, Edit,
MultiEdit and NotebookEdit): none may read or write the token or the
socket, and none may write the settings file. Reading settings is fine."""

import fnmatch
import functools
import glob
import itertools
import json
import os
import re
import shlex
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib" / "py"))
try:
    from agent_hub.log import logger
except Exception:
    # A broken plugin copy still decides, unlogged, rather than fail open.
    class _Unlogged:
        def __getattr__(self, _name):
            return lambda *_a, **_k: None

    def logger(_component):
        return _Unlogged()

LOG = logger("approval_guard")

REASON = ("Only the user approves a proposal, in the Agents tray or the Alt+A popup. Leave it pending and "
          "wait for its [approval] event, or check `approval.py list`; you may propose, list, reject or dismiss, "
          "never approve.")
API_REASON = ("dominusd's API socket and token are the user's: an agent doesn't call the API. Use the skill's own "
              "scripts, and leave approvals to the user in the Agents tray or the Alt+A popup.")
JIRA_REASON = ("The Jira token in .env is the hub's, for posting what the user approves: an agent never reads it or "
               "posts to Jira itself. Propose the comment with the skill's approval.py (propose jira), and the hub "
               "posts it once the user approves.")
SETTINGS_REASON = ("Settings are the user's, and say which proposals approve themselves: an agent doesn't change "
                   "them. Ask the user to change it in Settings or the desktop app.")
# A word that names the socket or the token by their folder, or reads the
# variables that point at them. Matched on words with no space in them, so
# a commit message or a PR body that mentions one goes through; a real path
# to them, however spelled, is names_file()'s.
API_WORD = re.compile(r"(?:^|[/=:{,])agent-hub/api\.(?:sock|token)\b|\$\{?DOMINUS_API_(?:SOCKET|TOKEN_FILE)\b")
# The settings file, by its place under the state folder or the variable
# that moves it; as a whole path, for a program that might write it.
SETTINGS_WORD = re.compile(r"agent-hub/settings\.json\b|\bAGENT_HUB_SETTINGS\b")
SETTINGS_PATH = re.compile(r"(?:^|[/=])agent-hub/settings\.json$")
# The store of tokens minted for other clients, the same two ways.
STORE_WORD = re.compile(r"agent-hub/api-tokens\.json\b")
STORE_PATH = re.compile(r"(?:^|[/=])agent-hub/api-tokens\.json$")
# An assignment that moves the files approval.py reads (the settings that say
# what approves itself, the approvals folder and its log) for the command it
# runs: one pointing them at a copy the agent wrote would approve unasked.
MOVES_STATE = re.compile(r"^(?:XDG_STATE_HOME|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|HOME|AGENT_HUB_SETTINGS)=")
# Programs that write the files they're named: what can't name settings.
FILE_WRITERS = {"tee", "mv", "cp", "dd", "truncate", "install", "rm", "ln", "touch", "rsync",
                "python", "python3", "node", "perl", "ruby", "bash", "sh", "zsh", "dash"}
# The file tools and the field each names its file in; the ones that write.
FILE_TOOLS = {"Read": "file_path", "Grep": "path", "Write": "file_path", "Edit": "file_path",
              "MultiEdit": "file_path", "NotebookEdit": "notebook_path"}
WRITERS = {"Write", "Edit", "MultiEdit", "NotebookEdit"}
SEARCHERS = {"grep", "egrep", "fgrep", "rg", "ag", "ack"}
# Programs that only read the files they're named: any other given a
# protected file's path, or its folder, might write it. (sed, awk and xxd can
# write through their own scripts, so they aren't here.)
READERS = {"cat", "head", "tail", "less", "more", "jq", "wc", "stat", "ls", "file", "diff", "cmp", "bat", "batcat",
           "md5sum", "sha1sum", "sha256sum", "sha512sum", "b2sum", "git", "gh", "glab", "echo", "printf", "realpath",
           "readlink", "dirname", "basename", "test", "[", "du", "od", "hexdump", "strings", "nl", "cut", "tr",
           "column", "cd", "pushd", "mkdir"}
# Programs that don't read what's in the files they're named: naming the
# token's folder is nothing to them.
LISTERS = {"ls", "stat", "du", "cd", "pushd", "test", "[", "realpath", "readlink", "dirname", "basename", "echo",
           "printf", "mkdir"}
# What find may hand what it finds to without reading it: no option of
# theirs reads a file's contents.
FIND_LISTERS = {"ls", "stat", "test", "["}
# find's actions: one before its first name test runs on all it walks.
FIND_ACTIONS = {"-exec", "-execdir", "-ok", "-okdir", "-print", "-print0", "-printf", "-ls", "-delete"}
# What a shell or Python reads its program from when named as the script.
STDIN_NAMES = {"-", "/dev/stdin", "/dev/fd/0", "/proc/self/fd/0"}
# Programs that only show or search text: approval.py and approve in their
# words are text, not a run.
TEXT_PROGRAMS = {"echo", "printf", "grep", "egrep", "fgrep", "rg", "ag", "ack", "git", "gh", "glab", "cat", "less",
                 "more", "head", "tail", "jq", "man", "which", "type", "wc", "tee"}
# A text search's options that take a value, which isn't its pattern or a file.
SEARCH_VALUE = {"-e", "-f", "-A", "-B", "-C", "-m", "-d", "-D", "--regexp", "--file", "--glob", "--type", "--type-not",
                "--include", "--exclude", "--exclude-dir", "--max-count", "--context", "--after-context",
                "--before-context", "--max-depth"}
# rg's own: -g, -t, -T, -j, -M and -r take a value there, not in grep.
RG_VALUE = {"-g", "-t", "-T", "-j", "-M", "-r", "--replace"}
# find's tests that run a command on each file found.
FIND_RUNS = {"-exec", "-execdir", "-ok", "-okdir"}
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
    "command": set(), "builtin": set(), "exec": {"-a"}, "nohup": set(), "setsid": set(), "noglob": set(),
    "time": {"-f", "--format", "-o", "--output"},
    "nice": {"-n", "--adjustment"},
    "timeout": {"-s", "--signal", "-k", "--kill-after"},
    "stdbuf": {"-i", "-o", "-e"},
    "sudo": {"-u", "--user", "-g", "--group", "-C", "-D", "-h", "-p", "-U", "-r", "-t", "-T"},
    "doas": {"-u", "-C"},
    "xargs": {"-I", "-i", "-n", "-L", "-l", "-P", "-d", "-E", "-e", "-s", "-a", "--max-args", "--max-procs",
              "--delimiter", "--arg-file", "--replace", "--max-lines", "--max-chars", "--eof"},
}
# Python modules that run another module or script they're given.
RUNNERS = {"runpy", "pdb", "cProfile", "profile", "trace", "timeit"}
# Deeper than this is no command a skill writes, so it's denied rather than followed.
MAX_DEPTH = 8
# $( inside $( deeper than this: the lexer stops rather than recurse until
# Python gives up.
MAX_NEST = 40
# A word longer than this, or with a space in it, isn't a path to expand.
MAX_PATH = 4096
# A word the shell would expand to the names of files that match it.
GLOB = re.compile(r"[*?\[]")
# Braces bash expands, innermost first: a{b,c}d, and sequences a{1..3}.
BRACE = re.compile(r"\{([^{}]*,[^{}]*)\}")
SEQUENCE = re.compile(r"\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])\}")
# Bracket classes fnmatch doesn't know, as ranges it does; one it doesn't
# know at all as any printable character. [=c=] and [.c.] are c.
POSIX_CLASS = re.compile(r"\[:(\w+):\]|\[[=.](.)[=.]\]")
CLASS_SET = {"alpha": "a-zA-Z", "digit": "0-9", "alnum": "a-zA-Z0-9", "lower": "a-z", "upper": "A-Z",
             "xdigit": "0-9a-fA-F", "space": " \t\n", "blank": " \t", "punct": "\"-.:-@{-~!", "word": "a-zA-Z0-9_"}
PRINTABLE = " -~"
# $NAME, ${NAME}, ${NAME:-x}, ${NAME-x}, ${NAME:=x}: what _expand() reads.
VARIABLE = re.compile(r"\$\{([A-Za-z_]\w*)(?:(:?)[-=]([^}]*))?\}|\$([A-Za-z_]\w*)")


class Command:
    """One simple command: its words with quotes removed, the text its
    here-documents and here-strings feed it on stdin, and the files its
    redirections read or write."""

    def __init__(self):
        self.words, self.stdin, self.targets = [], [], []


class LexError(ValueError):
    """An unclosed quote or substitution; `at` is where it opened, so the
    lines before it, which bash still runs, can be read on their own."""

    def __init__(self, message, at):
        super().__init__(message)
        self.at = at


class Lexer:
    """Reads a bash command into the simple commands it runs. Commands inside
    $(...), backticks, process substitutions and unquoted here-documents land
    in the same flat list, since they run as well. Raises LexError on an
    unclosed quote or substitution, or nesting past MAX_NEST."""

    def __init__(self, text, nest=0):
        self.s = text
        self.commands = []
        self.nest = nest

    def deeper(self, at):
        self.nest += 1
        if self.nest > MAX_NEST:
            raise LexError("nested too deep", at)

    def run(self):
        self.script(0, stop=False)
        return self.commands

    def script(self, i, stop):
        """Lexes from i to the end, or with stop up to the `)` that closes a
        $( or <(, and returns the index after it."""
        s, n = self.s, len(self.s)
        opened = i - 2
        if stop:
            self.deeper(opened)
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
            elif s.startswith("$'", i):
                # ANSI-C quoting: \' inside doesn't end it.
                j = i + 2
                while j < n and s[j] != "'":
                    j += 2 if s[j] == "\\" else 1
                if j >= n:
                    raise LexError("unclosed $'", i)
                add(re.sub(r"\\(.)", r"\1", s[i + 2:j]), quoted=True)
                i = j + 1
            elif c == "'":
                j = s.find("'", i + 1)
                if j < 0:
                    raise LexError("unclosed '", i)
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
            elif s.startswith("((", i) and state["word"] is None and not state["cmd"].words and self.closes_as_arithmetic(i):
                # An arithmetic command: its << is a shift, not a here-document.
                # ((cmd) ) is two subshells, and lexed as such below.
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
            elif c == "(" and state["word"] is not None and not state["quoted"] and s.find(")", i) > i:
                # zsh's glob group, api.(tok)en: part of the word, as braces
                # that _braces() expands ({tok,} is tok, or nothing).
                j = s.find(")", i)
                add("{" + s[i + 1:j].replace("|", ",") + ",}")
                i = j + 1
            elif c in ";&|()":
                end_command()
                if c == "(":
                    depth += 1
                elif c == ")":
                    if depth == 0 and stop:
                        self.nest -= 1
                        return i + 1
                    depth -= 1
                i += 2 if s[i:i + 2] in (";;", ";&", "&&", "||", "|&") else 1
            else:
                add(c)
                i += 1
        if stop:
            raise LexError("unclosed $(", opened)
        end_command()
        return n

    def closes_as_arithmetic(self, i):
        """Whether the (( at i is closed by an adjacent )): else it's a
        subshell in a subshell, ((cmd) ), which runs cmd."""
        s, n, depth, j = self.s, min(len(self.s), i + 20_000), 0, i
        while j < n:
            if s[j] in "'\"":
                q = s[j]
                j = s.find(q, j + 1)
                if j < 0:
                    return True
            elif s[j] == "(":
                depth += 1
            elif s[j] == ")":
                depth -= 1
                if depth == 1:
                    return s.startswith(")", j + 1)
            j += 1
        return True

    def quoted(self, i, end):
        """Reads double-quoted text from i up to `end` (None for the end of the
        text), lexing the $(...) and backticks in it, and returns the text and
        the index after `end`."""
        s, n, out = self.s, len(self.s), []
        start = i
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
        raise LexError(f"unclosed {end}", start - 1)

    def arithmetic(self, i):
        """Skips $(( ... )) or (( ... )) from just inside it, lexing any $(...)
        in it, and returns the index after the closing parentheses."""
        s, n, depth = self.s, len(self.s), 2
        opened = i - 2
        self.deeper(opened)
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
                    self.nest -= 1
                    return i
        raise LexError("unclosed $((", opened)

    def backtick(self, i):
        """Lexes the command in `...` from just inside it and returns the index
        after the closing backtick."""
        s, n, j = self.s, len(self.s), i
        while j < n and s[j] != "`":
            j += 2 if s[j] == "\\" else 1
        if j >= n:
            raise LexError("unclosed `", i - 1)
        inner = re.sub(r"\\([`$\\])", r"\1", s[i:j])
        self.commands.extend(Lexer(inner, self.nest + 1).run())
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
                inner = Lexer(body, self.nest + 1)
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


# main(['approve', …]) of an approval imported, or approval.py run as a
# module path (runpy.run_path) with approve anywhere after.
MAIN_CALL = re.compile(r"\bmain\s*\(\s*\[[^\]]*['\"]approve['\"]")
RUN_PATH = re.compile(r"\brun_(?:path|module)\s*\([^)]*\bapproval\b[\s\S]*\bapprove\b")


# The hub's Jira module in code at all: it holds the token (config()) and
# posts with it, which only an approval runs, and an alias would hide a call.
JIRA_IMPORT = re.compile(r"\bagent_hub\b[\s\S]*\bjira\b|\bagent_hub\.jira\b")


def code_approves(code):
    """Python source that imports the approvals store and calls approve, or
    runs approval.py approve as a subprocess, through its main or runpy; or
    that posts to Jira with the hub's poster, which only an approval runs."""
    if LOOSE.search(code) or LISTED.search(code) or RUN_PATH.search(code):
        return True
    if JIRA_IMPORT.search(code):
        return True
    return bool(STORE_IMPORT.search(code) and (APPROVE_CALL.search(code) or MAIN_CALL.search(code)))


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
                    # Run as a module (-m, -Bm), from its folder or PYTHONPATH: the
                    # same script under another name. Or a module that runs
                    # another it's given (runpy approval, pdb approval.py,
                    # cProfile, trace): approval anywhere after, then approve.
                    rest = [value, *args[i + step:]]
                    return any((Path(x).name == "approval.py" or x == "approval" or x.endswith(".approval"))
                               and subcommand(rest[k + 1:]) == "approve" for k, x in enumerate(rest))
                break
        i += step
    script = args[i] if i < len(args) else "-"
    if script not in STDIN_NAMES:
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
    if i < len(args) and (command_mode or args[i] not in STDIN_NAMES):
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
    if name in ("source", "."):
        # A file it reads can't be seen; stdin can.
        return bool(args) and args[0] in STDIN_NAMES and (any(runs_approve(b, depth + 1) for b in stdin) or
                                                          (not stdin and bool(LOOSE.search(whole))))
    if name == "find":
        # find ... -exec CMD ... ; runs CMD for every file.
        for k, word in enumerate(args):
            if word in ("-exec", "-execdir", "-ok", "-okdir"):
                end = next((e for e in range(k + 1, len(args)) if args[e] in (";", "+")), len(args))
                if approves(args[k + 1:end], [], whole, depth + 1):
                    return True
    # A runner it doesn't know (uv run, poetry run, flock, ionice): what it
    # runs from the first Python, shell or approval.py in its words, unless
    # the program only shows text.
    if name not in TEXT_PROGRAMS:
        k = _runs_from(words)
        return k is not None and approves(words[k:], stdin, whole, depth + 1)
    return False


def _runs_from(words):
    """Where a program it doesn't know runs another it does: the first
    Python, shell, eval or approval.py after its own name."""
    for k, w in enumerate(words[1:], 1):
        n = Path(w).name
        if n == "approval.py" or PYTHON.match(n) or n in SHELLS or n == "eval":
            return k
    return None


def runs_approve(command, depth=0):
    if depth > MAX_DEPTH:
        return True
    commands, rest = _commands(command)
    return bool(LOOSE.search(rest)) or any(approves(c.words, c.stdin, command, depth) for c in commands)


class At(str):
    """A folder a command runs in, with the variables assigned before it on
    the same line (d=...; cat $d/x), which _expand() reads."""

    env = {}


def _expand(word, env=None):
    """$NAME, ${NAME}, ${NAME:-x} and the like, as the shell would, from the
    hook's environment (the session's), UID and EUID, and `env` (assignments
    earlier on the line); ~ too. One it can't tell stays as written."""
    names = {**os.environ, "UID": str(os.getuid()), "EUID": str(os.geteuid()), **(env or {})}

    def one(m):
        name = m.group(1) or m.group(4)
        value = names.get(name)
        if m.group(1) and m.group(3) is not None:
            unset = value is None or (m.group(2) == ":" and value == "")
            return m.group(3) if unset else value
        return m.group(0) if value is None else value

    return os.path.expanduser(VARIABLE.sub(one, word))


def _path_of(word, cwd):
    """The file a word names, as the shell finds it: variables expanded
    (_expand), joined to the folder the command runs in. A --flag=value or
    key=value (dd's of=) names its value. One holding glob characters stays
    a pattern."""
    if "=" in word and (word.startswith("-") or ASSIGNMENT.match(word) or re.match(r"^\w+=", word)):
        word = word.split("=", 1)[1]
    w = _expand(word, getattr(cwd, "env", None))
    if not w or "\n" in w or "\0" in w:
        return None
    return os.path.normpath(os.path.join(cwd, w))


def _braces(word, most=64):
    """The words bash's brace expansion makes of one: a{b,c}d is abd and acd,
    a{1..3} is a1 a2 a3. Quoted braces, which bash leaves, are expanded too:
    it only finds more. Past `most`, what's left has each brace group as *,
    which matches more, not less."""
    done, todo = [], [word]
    while todo:
        w = todo.pop()
        seq = SEQUENCE.search(w)
        m = seq or BRACE.search(w)
        if not m:
            done.append(w)
            continue
        if seq:
            a, b = seq.group(1), seq.group(2)
            if a.lstrip("-").isdigit() and b.lstrip("-").isdigit():
                lo, hi = sorted((int(a), int(b)))
                parts = [str(k) for k in range(lo, min(hi, lo + most) + 1)]
            elif a.isalpha() and b.isalpha():
                lo, hi = sorted((ord(a), ord(b)))
                parts = [chr(k) for k in range(lo, hi + 1)]
            else:
                parts = ["*"]
        else:
            parts = m.group(1).split(",")
        if len(done) + len(todo) + len(parts) > most:
            done.append(BRACE.sub("*", SEQUENCE.sub("*", w)))
            continue
        todo.extend(w[:m.start()] + part + w[m.end():] for part in parts)
    return done


def _component_match(pats, parts):
    """Whether path components match glob components as bash's globstar
    would: * and ? within one, ** across any number, a leading dot only by a
    dot. Runs of ** are one; what's been tried is remembered."""
    collapsed = []
    for p in pats:
        if not (p == "**" and collapsed and collapsed[-1] == "**"):
            collapsed.append(p)
    return _match(tuple(collapsed), tuple(parts))


@functools.lru_cache(maxsize=4096)
def _match(pats, parts):
    if not pats:
        return not parts
    pat = pats[0]
    if pat == "**":
        return any(_match(pats[1:], parts[k:]) for k in range(len(parts) + 1))
    if not parts:
        return False
    part = parts[0]
    if part.startswith(".") and pat[:1] and pat[0] in "*?[":
        return False
    return fnmatch.fnmatchcase(part, pat) and _match(pats[1:], parts[1:])


def _pattern(p):
    """A glob as fnmatch reads it: [^x] as [!x], POSIX classes as ranges."""
    def cls(m):
        if m.group(2) is not None:
            return m.group(2)
        return CLASS_SET.get(m.group(1), PRINTABLE)
    return POSIX_CLASS.sub(cls, p).replace("[^", "[!")


def _glob_hits(pattern, files):
    """Whether bash's glob `pattern`, a whole path, matches one of `files`
    (_component_match), or matches on disk something that resolves to one,
    for a folder reached through a link."""
    pattern = _pattern(pattern)
    pats = pattern.split("/")
    if any(_component_match(pats, str(f).split("/")) for f in files):
        return True
    # On disk only for a pattern with few wild folders: /*/*/*/x would walk
    # the whole filesystem.
    if sum(1 for p in pats[:-1] if GLOB.search(p)) > 1:
        return False
    try:
        names = {str(f) for f in files}
        return any(os.path.realpath(m) in names for m in itertools.islice(glob.iglob(pattern), 2000))
    except (OSError, ValueError, re.error) as e:
        LOG.debug("glob unreadable", err=e)
        return False


# The protected files whose name alone says what they are: matched by the
# end of a path whose start couldn't be expanded ($SOMETHING/api.token).
DISTINCT = {"api.token", "api.sock", "api-tokens.json"}


def _tail_hits(p, files):
    """For a path still holding a variable the hook couldn't expand: whether
    what follows it matches the end of one of `files`, at least the file
    and, for a name as plain as settings.json, its folder."""
    parts = p.split("/")
    last = max(k for k, x in enumerate(parts) if "$" in x)
    tail = [_pattern(x) for x in parts[last + 1:]]
    for f in files:
        need = 1 if f.name in DISTINCT else 2
        fparts = str(f).split("/")
        literal = any(not GLOB.search(x) for x in tail)
        if literal and need <= len(tail) <= len(fparts) and _component_match(tail, fparts[-len(tail):]):
            return True
    return False


def _hits(word, cwd, files):
    """Whether a word names one of `files`: by a path, a glob or a brace
    expansion that reaches one, or a link to one, however it spells the path
    (relative, //, ./, a variable, ${V:-x}); by its end, when a variable in it
    can't be expanded. A word too long or with a space in it is compared as
    it is."""
    if not files:
        return False
    names = {str(f) for f in files}
    plain = len(word) > MAX_PATH or any(ch.isspace() for ch in word)
    for w in [word] if plain else _braces(word):
        p = _path_of(w, cwd)
        if not p:
            continue
        if "$" in p and not plain:
            if _tail_hits(p, files):
                return True
            continue
        if GLOB.search(p) and not plain:
            if _glob_hits(p, files):
                return True
            continue
        if p in names:
            return True
        try:
            if os.path.realpath(p) in names:
                return True
        except (OSError, ValueError) as e:
            LOG.debug("path unresolvable", err=e)
    return False


SHARED = {"/", "/tmp", "/var/tmp", "/private/tmp", "/run", "/run/user"}


def _folders(files, above):
    """The folders `files` are in, and with `above` the ones over those (a
    copy of a whole agent-hub folder lands there), never a shared one."""
    out = {str(f.parent) for f in files}
    if above:
        out |= {str(f.parent.parent) for f in files}
    return {d for d in out if d not in SHARED and os.path.realpath(d) not in SHARED}


def _near(word, cwd, files, above=True):
    """Whether a word names the folder one of `files` is in, or (`above`) the
    folder over it: a copy or a link into either reaches the file."""
    if len(word) > MAX_PATH or any(ch.isspace() for ch in word):
        return False
    folders = _folders(files, above)
    p = _path_of(word, cwd)
    if not p or "$" in p or GLOB.search(p):
        return False
    try:
        return p.rstrip("/") in folders or os.path.realpath(p) in folders
    except (OSError, ValueError) as e:
        LOG.debug("path unresolvable", err=e)
        return False


def _commands(text):
    """The simple commands bash would run of `text`, and the text it couldn't
    read. On an unclosed quote bash still runs the lines before the one it
    opened on, so those are read on their own and only the rest is left. A
    command nested past what the lexer follows is left whole."""
    rest = ""
    for _ in range(8):
        try:
            return Lexer(text).run(), rest
        except LexError as e:
            LOG.debug("command unparsable", err=e)
            cut = text.rfind("\n", 0, max(0, e.at)) + 1
            if cut <= 0:
                return [], text + rest
            text, rest = text[:cut], text[cut:] + rest
        except (ValueError, RecursionError) as e:
            LOG.debug("command unparsable", err=e)
            return [], text + rest
    return [], text + rest


def _inner(c):
    """What a simple command runs as commands of its own: a shell's -c script,
    or what a shell reads on stdin (a here-document, a here-string; as -,
    /dev/stdin and the like too); eval's text; source of stdin."""
    words = unwrap(c.words)
    if not words:
        return []
    name = Path(words[0]).name
    if name not in SHELLS and name not in ("eval", "source", ".") and name not in TEXT_PROGRAMS:
        # flock, uv run and the like: the shell they run.
        k = _runs_from(words)
        if k is not None:
            words = words[k:]
            name = Path(words[0]).name
    args = words[1:]
    if name == "busybox" and args and args[0] in SHELLS:
        name, args = args[0], args[1:]
    if name == "eval":
        return [" ".join(args)]
    if name in ("source", "."):
        return list(c.stdin) if args and args[0] in STDIN_NAMES else []
    if name not in SHELLS:
        return []
    command_mode, i = False, 0
    while i < len(args) and args[i][:1] in "-+" and len(args[i]) > 1:
        if args[i] == "--":
            i += 1
            break
        if not args[i].startswith("--"):
            command_mode |= "c" in args[i][1:]
            if "o" in args[i][1:] or "O" in args[i][1:]:
                i += 1
        i += 1
    if i < len(args) and (command_mode or args[i] not in STDIN_NAMES):
        return [args[i]] if command_mode else []
    return list(c.stdin)


def _shell_script(args):
    """The script word among a shell's arguments: the first after its
    options, -o and -O taking a value (bash -o pipefail -c '…')."""
    i = 0
    while i < len(args) and args[i][:1] in "-+" and len(args[i]) > 1:
        if args[i] == "--":
            i += 1
            break
        if not args[i].startswith("--") and ("o" in args[i][1:] or "O" in args[i][1:]):
            i += 1
        i += 1
    return args[i] if i < len(args) and args[i] not in STDIN_NAMES else None


def _chdir_of(words, cwd):
    """The folder a command runs in when env -C or git -C moves it, else
    `cwd`."""
    for k, w in enumerate(words):
        name = Path(w).name
        if name not in ("env", "git"):
            continue
        skip = False
        for j in range(k + 1, len(words)):
            o = words[j]
            if skip:
                skip = False
                continue
            if name == "git" and o == "-c":
                skip = True
                continue
            if o in ("-C", "--chdir") and j + 1 < len(words):
                return _at(_path_of(words[j + 1], cwd) or cwd, cwd)
            if o.startswith("--chdir="):
                return _at(_path_of(o.split("=", 1)[1], cwd) or cwd, cwd)
            if o.startswith("-C") and len(o) > 2:
                return _at(_path_of(o[2:], cwd) or cwd, cwd)
            if not o.startswith("-") and not ASSIGNMENT.match(o):
                break
        break
    return cwd


def _at(path, like):
    """`path` as an At, with the variables `like` carries."""
    a = At(path)
    a.env = getattr(like, "env", {})
    return a


def _assignments(words):
    """The NAME=value words a command sets for itself or the shell: those
    before its command word, and those export, declare and env are given."""
    out, k = [], 0
    while k < len(words) and ASSIGNMENT.match(words[k]):
        out.append(words[k])
        k += 1
    if k < len(words) and Path(words[k]).name in ("export", "declare", "typeset", "local", "readonly", "env"):
        out += [w for w in words[k + 1:] if ASSIGNMENT.match(w)]
    return out


def _walk(command, cwd, unread=None, depth=0):
    """Each simple command bash would run, with the folder it runs in: a cd or
    pushd moves it for the commands after, env -C and git -C for its own; and
    the variables assigned so far on the line, which the folder carries
    (At). A shell's -c script, the text it reads on stdin and eval's text are
    walked as well, from the folder they start in, without moving the
    commands after them. What couldn't be read goes into `unread`."""
    commands, rest = _commands(command)
    if rest and unread is not None:
        unread.append(rest)
    cwd = cwd if isinstance(cwd, At) else _at(cwd, None)
    out = []
    for c in commands:
        here = _chdir_of(c.words, cwd)
        out.append((c, here))
        if depth < MAX_DEPTH:
            for text in _inner(c):
                out.extend(_walk(text, here, unread, depth + 1))
        elif unread is not None:
            unread.extend(_inner(c))
        words = unwrap(c.words)
        if not words or (Path(words[0]).name in ("export", "declare", "typeset", "local", "readonly")):
            # Assignments alone (d=...; cat $d) carry on to the commands after.
            env = dict(cwd.env)
            for a in _assignments(c.words):
                name, _, value = a.partition("=")
                env[name.rstrip("+").split("[")[0]] = _expand(value, cwd.env)
            cwd = _at(cwd, None)
            cwd.env = env
        elif words[0] in ("cd", "pushd"):
            arg = next((a for a in words[1:] if not a.startswith("-")), None)
            cwd = _at((_path_of(arg, cwd) if arg else os.path.expanduser("~")) or cwd, cwd)
    return out


def _under(root, files):
    """Whether any of `files` is at or below the folder `root`."""
    if not root:
        return False
    base = root.rstrip("/") + "/"
    return any(str(f) == root or str(f).startswith(base) for f in files)


def _searched(words):
    """The paths a text search reads, past its pattern, and whether it goes
    down into folders (rg and ag always do; grep with -r, -R, -d recurse)."""
    name, args = Path(words[0]).name, words[1:]
    takes_value = SEARCH_VALUE | (RG_VALUE if name == "rg" else set())
    recursive = name in ("rg", "ag", "ack")
    patterns_given, paths, i = False, [], 0
    while i < len(args):
        a = args[i]
        if a == "--":
            paths.extend(args[i + 1:])
            break
        if a.startswith("-") and a != "-":
            flag = a.split("=", 1)[0]
            patterns_given |= flag in ("-e", "--regexp", "-f", "--file")
            recursive |= a in ("--recursive", "--dereference-recursive", "--directories=recurse") or (
                not a.startswith("--") and name != "rg" and ("r" in a[1:] or "R" in a[1:]))
            if flag in ("-d", "--directories") and "=" not in a and i + 1 < len(args):
                recursive |= args[i + 1] == "recurse"
            i += 2 if flag in takes_value and "=" not in a else 1
            continue
        paths.append(a)
        i += 1
    return (paths if patterns_given else paths[1:]), recursive


def _search_reads(words, cwd, files):
    """Whether a text search reads one of `files`: one it's given, or one in
    a folder it searches down through (the working folder when given none),
    or through a link to the folder."""
    paths, recursive = _searched(words)
    if any(_hits(p, cwd, files) for p in paths):
        return True
    if not recursive:
        return False
    for p in paths or ["."]:
        root = _path_of(p, cwd)
        if not root:
            continue
        try:
            real = os.path.realpath(root)
        except (OSError, ValueError):
            real = root
        if _under(root, files) or _under(real, files):
            return True
    return False


def _find_reads(words, cwd, files):
    """Whether find reaches one of `files`: under a folder it starts from,
    matching its -name or -path tests. What it finds can go anywhere (to
    xargs cat), so it needn't run a command itself."""
    args = words[1:]
    i = 0
    while i < len(args) and (args[i] in ("-H", "-L", "-P", "-D") or args[i].startswith("-O")):
        i += 2 if args[i] == "-D" else 1
    k = next((j for j in range(i, len(args)) if args[j].startswith("-") or args[j] in ("(", "!")), len(args))
    roots = [_path_of(a, cwd) for a in args[i:k]] or [cwd]
    named = [j for j in range(k, len(args) - 1) if args[j] in ("-name", "-iname", "-path", "-ipath", "-wholename")]
    negated = [j for j in named if j > 0 and args[j - 1] in ("!", "-not")]
    tests = [(args[j], args[j + 1]) for j in named if j not in negated]
    # Or'ed tests (-o) don't narrow what it finds, nor a group (! \( … \)
    # finds all the group doesn't), nor a negated test with no other test
    # beside it (! -name x finds the rest). find reads left to right, so an
    # action before the first test runs on everything; a -path test matches
    # the path as find spells it (./agent-hub/…), which isn't worked out here.
    first = min(named) if named else len(args)
    # GNU find's comma runs what follows it on everything, whatever came before.
    loose = any(a in ("-regex", "-iregex", "-o", "-or", "(", ")", ",") for a in args) or (
        not tests and any(a in ("!", "-not") for a in args)) or any(
        a in FIND_ACTIONS or a.startswith(("-fprint", "-fls")) for a in args[k:first]) or any(
        kind not in ("-name", "-iname") for kind, _ in tests)
    depth = next((int(args[j + 1]) for j in range(len(args) - 1) if args[j] == "-maxdepth" and args[j + 1].isdigit()), None)
    # An action that names a path under what it found ({}/the file) reads
    # below -maxdepth.
    below = any("{}/" in a for a in args[k:])
    acts = next((j for j in range(k, len(args)) if args[j] in FIND_ACTIONS), len(args))
    top, balanced = _find_top(args, k)
    files_only = balanced and any(args[j] == "-type" and j + 1 < len(args) and args[j + 1] == "f" and args[j - 1] not in ("!", "-not")
                                  for j in top if j < acts)
    # An or at the top finds what -type f's side doesn't, the folder too.
    ored = not balanced or any(args[j] in ("-o", "-or", ",") for j in top)
    for f in files:
        root = next((r for r in roots if _under(r, [f])), None)
        if root is None:
            continue
        # find tests the start folder itself too (depth 0), then each folder
        # on the way down. A test that matches a folder (-name agent-hub)
        # finds it, and what it runs on that ({}/the file, grep -r) reads in.
        rel = Path(f).relative_to(root).parts
        chain = [n for n in (Path(root).name, *rel)] if rel else [Path(root).name or f.name]
        reach = len(chain) - 1 if rel else 0
        if loose or not tests:
            # The start folder itself is found at depth 0, and an action on
            # it (grep -r, {}/the file) reads below any -maxdepth: only a
            # find of files alone (-type f) stops at its depth.
            if ored or depth is None or reach <= depth or below or not files_only:
                return True
            continue
        for i, part in enumerate(chain):
            if depth is not None and i > depth:
                break
            # -name as find matches it, case and all; -iname without case.
            if any(fnmatch.fnmatchcase(part, t) if kind == "-name" else fnmatch.fnmatchcase(part.lower(), t.lower())
                   for kind, t in tests):
                return True
    return False


# find's tests and options that take a value, and how many: a word after one
# is its value (-name ")"), never part of the expression.
FIND_VALUED = {
    **dict.fromkeys(("-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex",
                     "-lname", "-ilname", "-printf", "-fprint", "-fprint0", "-fls", "-anewer", "-cnewer", "-newer",
                     "-user", "-group", "-uid", "-gid", "-perm", "-size", "-type", "-xtype", "-links", "-inum",
                     "-samefile", "-maxdepth", "-mindepth", "-mtime", "-mmin", "-atime", "-amin", "-ctime", "-cmin",
                     "-used", "-context", "-fstype", "-regextype", "-files0-from"), 1),
    "-fprintf": 2,
}


def _find_top(args, k):
    """The indexes of find's expression (from k) at its top level, outside
    every group, with values and what an -exec runs left out; and whether
    its parentheses balance."""
    level, top, j, balanced = 0, [], k, True
    while j < len(args):
        a = args[j]
        if a in FIND_RUNS:
            if level == 0:
                top.append(j)
            j += 1
            # Its command runs to ; or to the + after {}.
            batches = a in ("-exec", "-execdir")
            while j < len(args) and not (args[j] == ";" or (batches and args[j] == "+" and args[j - 1] == "{}")):
                j += 1
            j += 1
            continue
        if a == ")":
            level -= 1
            balanced = balanced and level >= 0
        if level == 0:
            top.append(j)
        if a == "(":
            level += 1
        j += 1 + FIND_VALUED.get(a, 1 if a.startswith("-newer") and len(a) == 8 else 0)
    return top, balanced and level == 0


def _find_lists(words):
    """The files find reads its start points from (-files0-from), whose
    contents its errors print."""
    return [words[j + 1] for j in range(1, len(words) - 1) if words[j] == "-files0-from"]


def _du_lists(words):
    """The files du reads names (--files0-from) or patterns (--exclude-from,
    -X) from, as GNU spells them: any long option's unambiguous start
    (--files0=, --f .env) and -X alone or in a cluster (-shX .env)."""
    out, i = [], 1
    while i < len(words):
        w = words[i]
        if w == "--":
            break
        if w.startswith("--"):
            flag, eq, value = w.partition("=")
            listed = (len(flag) >= 3 and "--files0-from".startswith(flag)) or (
                len(flag) > len("--exclude") and "--exclude-from".startswith(flag))
            if listed and eq:
                out.append(value)
            elif listed and i + 1 < len(words):
                out.append(words[i + 1])
                i += 1
        elif w.startswith("-") and len(w) > 1:
            for n, c in enumerate(w[1:], 1):
                # -B, -d and -t take a value too: the rest of the word, or the next.
                if c in "BdtX":
                    rest = w[n + 1:]
                    if not rest and i + 1 < len(words):
                        rest = words[i + 1]
                        i += 1
                    if c == "X":
                        out.append(rest)
                    break
        i += 1
    return out


def _found_by(words, flat):
    """The programs find hands what it finds to (each -exec's, what xargs
    runs on the line), with -delete and a file it prints to as themselves;
    None when one can't be told."""
    args = words[1:]
    out = set()
    for j, a in enumerate(args):
        if a in FIND_RUNS:
            if j + 1 >= len(args):
                return None
            out.add(Path(args[j + 1]).name)
        elif a == "-delete" or a.startswith(("-fprint", "-fls")):
            out.add(a)
    for c in flat:
        if _program(c.words) == "xargs":
            run = unwrap(c.words)
            if not run:
                return None
            out.add(Path(run[0]).name)
    return out


def _acts_on_found(words, flat):
    """Whether find does something with what it finds (-exec, -delete, a
    file it prints to), or the line hands it to xargs."""
    args = set(words[1:])
    return bool(FIND_RUNS & args or "-delete" in args or any(a.startswith(("-fprint", "-fls")) for a in args)
                or any(_program(c.words) == "xargs" for c in flat))


def _here():
    """This process's folder; / when it was removed under it (a worktree
    gone), which would otherwise deny every command as unreadable."""
    try:
        return os.getcwd()
    except FileNotFoundError:
        return "/"


def _program(words):
    """A command's own program name, before unwrap() looks past it."""
    return next((Path(w).name for w in words if not ASSIGNMENT.match(w) and w not in RESERVED), "")


def names_file(command, files, cwd):
    """Whether a command reads one of `files` by any spelling: a redirection
    whatever the program; any word of a program that reads what it's named,
    or its folder (a copy or a link of the folder); a search of text by what
    it searches, not its pattern; git grep --no-index; find reaching it.
    Inside bash -c and eval too. Text bash couldn't read counts when it
    holds a file's name."""
    if not files:
        return False
    unread = []
    walked = _walk(command, cwd, unread)
    flat = [c for c, _ in walked]
    for c, at in walked:
        if any(_hits(t, at, files) for t in c.targets):
            return True
        words = unwrap(c.words)
        if not words:
            continue
        name = Path(words[0]).name
        if name in SEARCHERS:
            if _search_reads(words, at, files):
                return True
            continue
        if name == "git":
            k = next((j for j, w in enumerate(words) if w == "grep"), None)
            if k is not None:
                if "--no-index" in words and _search_reads(["grep", "-r", *words[k + 1:]], at, files):
                    return True
                continue
        if name == "find":
            if any(_hits(w, at, files) for w in _find_lists(words)):
                return True
            # ls or stat of what it finds lists it, never reads it (du is
            # left out: --files0-from reads a file's contents).
            by = _found_by(words, flat)
            if _acts_on_found(words, flat) and not (by and by <= FIND_LISTERS) and _find_reads(words, at, files):
                return True
            continue
        if any(_hits(w, at, files) for w in c.words):
            return True
        if name not in LISTERS and any(_near(w, at, files, above=False) for w in words[1:]):
            return True
    return any(Path(f).name in text for f in files for text in unread)


def names(command, word, cwd=None):
    """Whether a command has a word, with no space in it, that `word` finds;
    or code a shell or Python reads on stdin that it finds. Inside bash -c
    and eval too. A search of text is let through, as is text with spaces
    (a commit message, a PR body)."""
    unread = []
    for c, _ in _walk(command, cwd or _here(), unread):
        # A redirection reads or writes the file whatever the command is.
        if any(word.search(t) for t in c.targets):
            return True
        words = unwrap(c.words)
        if not words:
            continue
        name = Path(words[0]).name
        if name in SEARCHERS or (name == "git" and "grep" in words[1:2]):
            continue
        code = c.stdin if name in SHELLS or PYTHON.match(name) else []
        # Text with spaces in it goes through only for a program that shows
        # it (a commit message); a -c script or awk program reads files.
        text = name in TEXT_PROGRAMS
        if any(word.search(w) for w in c.words if not (text and any(ch.isspace() for ch in w))) or \
                any(word.search(b) for b in code):
            return True
    return any(word.search(text) for text in unread)


def writes(command, cwd, files, word, path_word):
    """Whether a command could write one of `files`: a redirection to it; a
    program that writes what it's given (FILE_WRITERS) with any word `word`
    finds (Python's code too), or its file name alone run in its folder; any
    program not known only to read (READERS) given its path, a word `word`
    finds, or its folder or the one above (cp x folder/, cp -r agent-hub
    ~/.local/state/). Found however it's spelled; inside bash -c and eval
    too, whose script text is walked rather than matched. Reading it, or
    naming it in text (a commit message, a here-document), goes through."""
    unread = []
    walked = _walk(command, cwd, unread)
    flat = [c for c, _ in walked]
    for c, at in walked:
        if any(_hits(t, at, files) for t in c.targets):
            return True
        words = unwrap(c.words)
        if not words:
            continue
        name = Path(words[0]).name
        if name in SEARCHERS or name in READERS:
            continue
        args = words[1:]
        if name == "find":
            # Only what's done with what it finds: -exec cp, -delete, xargs,
            # but not a program that only reads (du, ls, cat).
            by = _found_by(words, flat)
            if _acts_on_found(words, flat) and not (by and by <= READERS) and _find_reads(words, at, files):
                return True
            continue
        if name in SHELLS or name == "eval":
            # The script is walked as commands of its own; its positional
            # arguments ($1, $2) are what it's given.
            script = _shell_script(args)
            args = [a for a in args if a is not script]
        # Run in the folder of one, or the one above (tar -x there): it
        # writes there whatever it's given.
        if str(at) in _folders(files, True) or os.path.realpath(str(at)) in _folders(files, True):
            return True
        here = [f for f in files if str(f.parent) == str(at)]
        # Its name anywhere in what it's given (a sed or awk script, Python's
        # code), or its file name alone, run in its folder.
        if any(word.search(w) or any(f.name in w for f in here) for w in args):
            return True
        if any(_hits(w, at, files) or _near(w, at, files) or (not any(ch.isspace() for ch in w) and path_word.search(w))
               for w in args):
            return True
    return any(word.search(text) for text in unread)


def writes_settings(command, cwd=None):
    """Whether a command could write the settings file (writes()), or points
    settings elsewhere for what it runs (AGENT_HUB_SETTINGS= set for it, not
    a mention of it)."""
    cwd = cwd or os.getcwd()
    if any(w.startswith("AGENT_HUB_SETTINGS=") for c, _ in _walk(command, cwd) for w in _assignments(c.words)):
        return True
    return writes(command, cwd, _protected("settings"), SETTINGS_WORD, SETTINGS_PATH)


def moves_state(command, cwd=None):
    """Whether a command line runs approval.py with the folders it reads
    (its settings, its approvals and their log) moved for it: an assignment,
    env X= or export X= anywhere in the same line, bash -c and eval too."""
    here = cwd or _here()
    flat = [c for c, _ in _walk(command, here)]

    # approval.py anywhere in what runs (python3 -u approval.py, a wrapper's
    # options), or run as a module: -m approval, -Bm approval, or a module
    # that runs another (runpy, pdb, cProfile) given it.
    def runs_it(words):
        w = unwrap(words)
        if any(Path(x).name == "approval.py" for x in w):
            return True
        k = next((j for j, x in enumerate(w) if x.startswith("-") and not x.startswith("--") and "m" in x[1:]), None)
        if k is None:
            return False
        after = w[k][w[k].index("m") + 1:]
        module, rest = (after, w[k + 1:]) if after else ((w[k + 1], w[k + 2:]) if k + 1 < len(w) else ("", []))
        if module.rsplit(".", 1)[-1] == "approval":
            return True
        # A module that runs another it's given: approval among its words.
        return module in RUNNERS and any(x == "approval" or x.endswith(".approval") or Path(x).name == "approval.py" for x in rest)

    def runs_inside(c):
        # What it runs as commands of its own (bash -c, eval, a here-document)
        # gets its assignments: XDG_STATE_HOME=x bash -c 'approval.py …'.
        return any(runs_it(ic.words) for text in _inner(c) for ic, _ in _walk(text, here))

    carried = False
    for c in flat:
        moved = any(MOVES_STATE.match(w) for w in _assignments(c.words))
        run = unwrap(c.words)
        if run and Path(run[0]).name not in TEXT_PROGRAMS and runs_it(c.words) and (moved or carried):
            return True
        if (moved or carried) and runs_inside(c):
            return True
        # Left in the shell for the commands after: export X=, or X= alone.
        if moved and _program(c.words) in ("", "export", "declare", "typeset", "readonly", "local"):
            carried = True
    return False


def touches_api(command, cwd=None):
    """Whether a command reads the API socket or the token, by their folder's
    name or by any path that reaches them (a glob, braces, a variable,
    relative after a cd, a search or a copy of their folder), or could write
    the store of minted tokens. That store holds only hashes: reading it, or
    naming it in text, is fine."""
    cwd = cwd or os.getcwd()
    secrets = _protected("api", reads=True) + _protected("apiToken", reads=True)
    return names(command, API_WORD, cwd) or names_file(command, secrets, cwd) or \
        writes(command, cwd, _protected("apiTokens"), STORE_WORD, STORE_PATH)


def _protected(name, reads=False):
    """A protected file where this session's environment puts it, and where
    it is with no override of its own (AGENT_HUB_SETTINGS, DOMINUS_API_*):
    dominusd, started from elsewhere, may use that one."""
    try:
        from agent_hub import contract
        env = dict(os.environ)
        found = [contract.file(name, env)]
        override = contract.CONTRACT["files"][name].get("override")
        if override and env.pop(override, None):
            found.append(contract.file(name, env))
        # With XDG folders unset (env -u), it's the default place. For a
        # read, only where it's there: else every search of /tmp would be
        # one of the token's.
        for var in ("XDG_STATE_HOME", "XDG_RUNTIME_DIR"):
            env.pop(var, None)
        fallback = contract.file(name, env)
        if not reads or os.path.lexists(fallback):
            found.append(fallback)
        return list(dict.fromkeys(Path(p).resolve() for p in found))
    except (OSError, KeyError, ValueError) as e:
        LOG.warning("contract unreadable", err=e)
        return []


def _jira_env():
    """The .env with the hub's Jira token, as agent_hub.jira finds it
    (agent_hub.envfile, which loads nothing else: this runs on every Bash
    call). A failure here names no file rather than deny every command."""
    try:
        from agent_hub import envfile
        return [Path(envfile.env_file()).resolve()]
    # Any failure leaves only this check out.
    except Exception as e:
        LOG.warning("jira env unknown", err=e)
        return []


ENV_WORD = re.compile(r"(?<![\w.-])\.env(?![\w.-])")
# git subcommands that look at a file's name or state, never print it.
GIT_LOOKS = {"status", "check-ignore", "ls-files", "log", "add", "rm", "mv", "restore", "diff-files", "clean", "update-index"}


def reads_jira_env(command, cwd=None):
    """Whether a command names the .env that holds the hub's Jira token: as
    a word or a redirection, however the path is spelled. A search of its
    folder isn't counted: that's every grep -r of the checkout, and rg and
    git grep leave the file out as git ignores it."""
    env = _jira_env()
    if not env:
        return False
    cwd = cwd or os.getcwd()
    path = str(env[0])
    walked = _walk(command, cwd, [])
    flat = [c for c, _ in walked]
    for c, at in walked:
        if any(_hits(t, at, env) for t in c.targets):
            return True
        words = unwrap(c.words)
        if not words:
            continue
        name = Path(words[0]).name
        if name == "find":
            if any(_hits(w, at, env) for w in _find_lists(words)):
                return True
            # Only a find that names it (-name .env) and reads what it finds:
            # a walk of the whole checkout is a search, as grep -r is.
            by = _found_by(words, flat)
            named = any(ENV_WORD.search(a) or a.rstrip("/").endswith(path) for a in words[1:])
            if named and _acts_on_found(words, flat) and not (by and by <= FIND_LISTERS) and _find_reads(words, at, env):
                return True
            continue
        if name == "git":
            sub = next((w for w in words[1:] if not w.startswith("-")), "")
            if sub in GIT_LOOKS or (sub == "grep" and "--no-index" not in words):
                continue
        elif name == "du":
            if any(_hits(w, at, env) for w in _du_lists(words)):
                return True
            continue
        elif name in LISTERS:
            continue
        if name in SEARCHERS:
            if any(_hits(p, at, env) for p in _searched(words)[0]):
                return True
            continue
        # git names a file in a revision as <rev>:<path> (git show :.env).
        if any(_hits(w, at, env) or (name == "git" and ":" in w and _hits(w.partition(":")[2], at, env)) for w in words):
            return True
        # Code that opens it by name: its whole path anywhere, or .env (or
        # node's loadEnvFile) run in its folder, in its words or on its stdin.
        here = str(Path(at).resolve()) == str(env[0].parent)
        if name not in TEXT_PROGRAMS and any(_names_env(t, path, here) for t in [*words[1:], *c.stdin]):
            return True
    return False


def _names_env(text, path, here):
    """Whether code names the .env: its whole path (not .env.example's
    start), or, run in its folder, .env or node's loadEnvFile."""
    whole = re.search(rf"(?<![\w./-]){re.escape(path)}(?![\w.-])", text)
    return bool(whole or (here and (ENV_WORD.search(text) or "loadEnvFile" in text)))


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
    reads = tool not in WRITERS
    secrets = _protected("api", reads=reads) + _protected("apiToken", reads=reads)
    # Where dominusd keeps them, or one of their names in a folder named as
    # theirs: a fixture elsewhere called api.token is not the token.
    hub_folder = path.parent.name == "agent-hub"
    if real in secrets or (hub_folder and path.name in ("api.sock", "api.token")):
        return API_REASON
    # A search of the folder they're in reads them as much as naming them.
    if tool == "Grep" and _under(str(real), secrets):
        return API_REASON
    # The minted tokens' store holds only hashes: reading it is harmless,
    # writing it would let an agent in.
    if tool in WRITERS and (real in _protected("apiTokens") or (hub_folder and path.name == "api-tokens.json")):
        return API_REASON
    if tool in WRITERS and (real in _protected("settings") or (hub_folder and path.name == "settings.json")):
        return SETTINGS_REASON
    if path.name == ".env" and real in _jira_env():
        return JIRA_REASON
    return None


def main():
    try:
        return decide()
    except Exception as e:  # any bug here must deny, not allow
        LOG.error("guard failed", err=e)
        reason = ("The approval guard couldn't read this command; write it more simply." if not isinstance(e, ImportError)
                  else f"The dominus plugin's files are incomplete ({e}): ask the user to reinstall it. Until then "
                  "every command is refused.")
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                                 "permissionDecisionReason": reason}}))
        return 0


def decide():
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
        cwd = payload.get("cwd") if isinstance(payload.get("cwd"), str) and payload.get("cwd") else _here()
        if runs_approve(command):
            LOG.info("approve denied", command=command[:500])
            reason = REASON
        elif touches_api(command, cwd):
            LOG.info("api use denied", command=command[:500])
            reason = API_REASON
        elif writes_settings(command, cwd) or moves_state(command, cwd):
            LOG.info("settings change denied", command=command[:500])
            reason = SETTINGS_REASON
        elif reads_jira_env(command, cwd):
            LOG.info("jira token read denied", command=command[:500])
            reason = JIRA_REASON
        else:
            return 0
    else:
        return 0
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                             "permissionDecisionReason": reason}}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
