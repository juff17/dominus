// The approval guard's rules (hooks/approval-guard.ts runs them on each
// PreToolUse of Bash and the file tools). A proposal goes out under the
// user's name only once the user approves it in the Agents tray, the Alt+A
// popup or the desktop app, and dominusd runs it, outside Claude. An agent
// that could reach dominusd's API with the user's token, or rewrite the
// settings that say which proposals approve themselves, would skip the user.
//
// Only what the shell would run counts. The command is lexed the way bash
// reads it into simple commands (split at ; & && || | and newlines), and
// each one is judged by its command word after env assignments and wrappers
// such as env, sudo, timeout or xargs. The text of bash -c and sh -c, eval,
// $(...), backticks, process substitutions and the here-documents a shell or
// Python reads are commands too, judged the same way.
//
// This is defence in depth, not a sandbox. It can't see commands built at
// run time, aliases or functions defined earlier, a script written to a file
// and then run, or programs that run others in ways it doesn't know (ssh,
// tmux send-keys, make). Any error of its own denies: a hook that fails lets
// the command run.
//
// The API socket ($XDG_RUNTIME_DIR/agent-hub/api.sock) and the token beside
// it answer approve, and the MCP server's token speaks for any agent, so a
// command any of whose words names any of them, or the variables that
// override them, is denied, however the path is spelled (relative after a
// cd, a glob, braces, a variable, inside bash -c), unless it's a text search
// (grep, rg, ag, git grep) that doesn't read them. So is a command that could
// write the store of tokens minted for other clients (api-tokens.json in the
// state folder): one written into it would let an agent call the API. That
// store holds only hashes, so reading it or naming it in text is fine. The
// sandbox closes the socket and hides the tokens besides; this is for an
// agent that runs outside it, as every monitor does.
//
// Settings (agent-hub/settings.json) say which proposals approve themselves
// or may be approved by their own agent, so an agent that rewrote them would
// approve its own next proposal: a command that could write the file is
// denied (a redirection to it, a program that writes what it's given naming
// it, sed -i, any program not known only to read given its path, an
// assignment that moves it). Reading settings, or naming them in a message,
// is fine.
//
// The file tools are judged too: none may read or write the tokens or the
// socket, none may write the settings file or the token store, and none may
// read the .env that holds the hub's Jira token.

import { type Command, LexError, Lexer, ShlexError, shlexSplit } from './bash.ts'
import { type FileName, file as contractFile, fileEntry } from './contract.ts'
import { envFile } from './envfile.ts'
import { fnmatchcase, iglob } from './fnmatch.ts'
import { logger } from './log.ts'
import {
  expanduser,
  hasCode,
  here,
  isOsError,
  joinPath,
  lexists,
  normpath,
  parentName,
  parentOf,
  pathExpanduser,
  pyName,
  realpath,
  resolve,
} from './pypath.ts'

export const LOG = logger('approval_guard')

export const API_REASON =
  "dominusd's API socket and tokens are the user's: an agent doesn't call the API. Use the dominus MCP " +
  'tools (propose_reply, propose_jira and the rest), and leave approvals to the user in the Agents tray or ' +
  'the Alt+A popup.'
export const JIRA_REASON =
  "The Jira token in .env is the hub's, for posting what the user approves: an agent never reads it or " +
  'posts to Jira itself. Propose the comment with the dominus MCP tool propose_jira, and the hub posts ' +
  'it once the user approves.'
export const SETTINGS_REASON =
  "Settings are the user's, and say which proposals approve themselves: an agent doesn't change " +
  'them. Ask the user to change it in Settings or the desktop app.'
export const CANT_READ_REASON = "The approval guard couldn't read this command; write it more simply."

// A word that names the socket or the tokens by their folder, or reads the
// variables that point at them. Matched on words with no space in them, so
// a commit message or a PR body that mentions one goes through; a real path
// to them, however spelled, is namesFile()'s.
const API_WORD = /(?:^|[/=:{,])agent-hub\/(?:api\.(?:sock|token)|mcp\.token)\b|\$\{?DOMINUS_(?:API_SOCKET|API_TOKEN_FILE|MCP_TOKEN_FILE)\b/
// The settings file, by its place under the state folder or the variable
// that moves it; as a whole path, for a program that might write it.
// (?=\n?$) is Python's $, which also matches before a final newline.
const SETTINGS_WORD = /agent-hub\/settings\.json\b|\bAGENT_HUB_SETTINGS\b/
const SETTINGS_PATH = /(?:^|[/=])agent-hub\/settings\.json(?=\n?$)/
// The store of tokens minted for other clients, the same two ways.
const STORE_WORD = /agent-hub\/api-tokens\.json\b/
const STORE_PATH = /(?:^|[/=])agent-hub\/api-tokens\.json(?=\n?$)/
// The file tools and the field each names its file in; the ones that write.
const FILE_TOOLS = new Map([
  ['Read', 'file_path'],
  ['Grep', 'path'],
  ['Write', 'file_path'],
  ['Edit', 'file_path'],
  ['MultiEdit', 'file_path'],
  ['NotebookEdit', 'notebook_path'],
])
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack'])
// Programs that only read the files they're named: any other given a
// protected file's path, or its folder, might write it. (sed, awk and xxd
// can write through their own scripts, so they aren't here.)
const READERS = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'jq', 'wc', 'stat', 'ls', 'file', 'diff', 'cmp', 'bat', 'batcat',
  'md5sum', 'sha1sum', 'sha256sum', 'sha512sum', 'b2sum', 'git', 'gh', 'glab', 'echo', 'printf', 'realpath',
  'readlink', 'dirname', 'basename', 'test', '[', 'du', 'od', 'hexdump', 'strings', 'nl', 'cut', 'tr',
  'column', 'cd', 'pushd', 'mkdir',
])
// Programs that don't read what's in the files they're named: naming the
// token's folder is nothing to them.
const LISTERS = new Set([
  'ls', 'stat', 'du', 'cd', 'pushd', 'test', '[', 'realpath', 'readlink', 'dirname', 'basename', 'echo', 'printf', 'mkdir',
])
// What find may hand what it finds to without reading it: no option of
// theirs reads a file's contents.
const FIND_LISTERS = new Set(['ls', 'stat', 'test', '['])
// find's actions: one before its first name test runs on all it walks.
const FIND_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-okdir', '-print', '-print0', '-printf', '-ls', '-delete'])
// What a shell or Python reads its program from when named as the script.
const STDIN_NAMES = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])
// Programs that only show or search text: a path in their words is text,
// not a read.
const TEXT_PROGRAMS = new Set([
  'echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'git', 'gh', 'glab', 'cat', 'less', 'more', 'head',
  'tail', 'jq', 'man', 'which', 'type', 'wc', 'tee',
])
// A text search's options that take a value, which isn't its pattern or a
// file; rg's own -g, -t, -T, -j, -M and -r take one there too, not in grep.
const SEARCH_VALUE = new Set([
  '-e', '-f', '-A', '-B', '-C', '-m', '-d', '-D', '--regexp', '--file', '--glob', '--type', '--type-not', '--include',
  '--exclude', '--exclude-dir', '--max-count', '--context', '--after-context', '--before-context', '--max-depth',
])
const RG_VALUE = new Set([...SEARCH_VALUE, '-g', '-t', '-T', '-j', '-M', '-r', '--replace'])
// find's tests that run a command on each file found.
const FIND_RUNS = new Set(['-exec', '-execdir', '-ok', '-okdir'])

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'busybox'])
const PYTHON = /^(?:python(?:\d+(?:\.\d+)?)?|pypy3?)(?=\n?$)/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/
const RESERVED = new Set(['!', '{', '}', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'coproc'])
const DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
// Programs that run the rest of their arguments as a command, with the
// options of each that take a value (so the value isn't taken for the
// command).
const WRAPPERS = new Map<string, Set<string>>([
  ['env', new Set(['-u', '--unset', '-C', '--chdir'])],
  ['command', new Set()],
  ['builtin', new Set()],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
  ['setsid', new Set()],
  ['noglob', new Set()],
  ['time', new Set(['-f', '--format', '-o', '--output'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['timeout', new Set(['-s', '--signal', '-k', '--kill-after'])],
  ['stdbuf', new Set(['-i', '-o', '-e'])],
  ['sudo', new Set(['-u', '--user', '-g', '--group', '-C', '-D', '-h', '-p', '-U', '-r', '-t', '-T'])],
  ['doas', new Set(['-u', '-C'])],
  [
    'xargs',
    new Set([
      '-I', '-i', '-n', '-L', '-l', '-P', '-d', '-E', '-e', '-s', '-a', '--max-args', '--max-procs', '--delimiter',
      '--arg-file', '--replace', '--max-lines', '--max-chars', '--eof',
    ]),
  ],
])
// Deeper than this is no command a skill writes, so it's denied rather than
// followed.
const MAX_DEPTH = 8
// A word longer than this, or with a space in it, isn't a path to expand.
const MAX_PATH = 4096
// A word the shell would expand to the names of files that match it.
const GLOB = /[*?[]/
// Braces bash expands, innermost first: a{b,c}d, and sequences a{1..3}.
const BRACE = /\{([^{}]*,[^{}]*)\}/
const BRACE_ALL = /\{([^{}]*,[^{}]*)\}/g
const SEQUENCE = /\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])\}/
const SEQUENCE_ALL = /\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])\}/g
// Bracket classes fnmatch doesn't know, as ranges it does; one it doesn't
// know at all as any printable character. [=c=] and [.c.] are c.
const POSIX_CLASS = /\[:(\w+):\]|\[[=.](.)[=.]\]/g
const CLASS_SET = new Map([
  ['alpha', 'a-zA-Z'],
  ['digit', '0-9'],
  ['alnum', 'a-zA-Z0-9'],
  ['lower', 'a-z'],
  ['upper', 'A-Z'],
  ['xdigit', '0-9a-fA-F'],
  ['space', ' \t\n'],
  ['blank', ' \t'],
  ['punct', '"-.:-@{-~!'],
  ['word', 'a-zA-Z0-9_'],
])
const PRINTABLE = ' -~'
// $NAME, ${NAME}, ${NAME:-x}, ${NAME-x}, ${NAME:=x}: what expandVars() reads.
const VARIABLE = /\$\{([A-Za-z_]\w*)(?:(:?)[-=]([^}]*))?\}|\$([A-Za-z_]\w*)/g
// The protected files whose name alone says what they are: matched by the
// end of a path whose start couldn't be expanded ($SOMETHING/api.token).
const DISTINCT = new Set(['api.token', 'mcp.token', 'api.sock', 'api-tokens.json'])
const SHARED = new Set(['/', '/tmp', '/var/tmp', '/private/tmp', '/run', '/run/user'])
// find's tests and options that take a value, and how many: a word after
// one is its value (-name ")"), never part of the expression.
const FIND_VALUED = new Map<string, number>([
  ...[
    '-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename', '-regex', '-iregex', '-lname', '-ilname',
    '-printf', '-fprint', '-fprint0', '-fls', '-anewer', '-cnewer', '-newer', '-user', '-group', '-uid', '-gid',
    '-perm', '-size', '-type', '-xtype', '-links', '-inum', '-samefile', '-maxdepth', '-mindepth', '-mtime',
    '-mmin', '-atime', '-amin', '-ctime', '-cmin', '-used', '-context', '-fstype', '-regextype', '-files0-from',
  ].map(k => [k, 1] as [string, number]),
  ['-fprintf', 2],
])
const ENV_WORD = /(?<![\w.-])\.env(?![\w.-])/
// git subcommands that look at a file's name or state, never print it.
const GIT_LOOKS = new Set(['status', 'check-ignore', 'ls-files', 'log', 'add', 'rm', 'mv', 'restore', 'diff-files', 'clean', 'update-index'])

// The folder a command runs in, with the variables assigned before it on
// the same line (d=...; cat $d/x), which expandVars() reads.
type At = { path: string; env: Map<string, string> }
const at = (path: string, like?: At): At => ({ path, env: like ? like.env : new Map() })

// str.isspace() for any character, Python's set of them.
const SPACE = /[\t\n\v\f\r \x1c-\x1f\x85\xa0  - \u2028\u2029  　]/
const hasSpace = (w: string): boolean => SPACE.test(w)

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

// Python's truthiness, for values out of JSON.
function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return true
}

const isDict = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// `(value or {})`, then .get() on it: a value that's set but isn't an object
// fails, and the guard denies.
function dictOr(v: unknown): Record<string, unknown> {
  if (!truthy(v)) return {}
  if (isDict(v)) return v
  throw new TypeError('tool_input is not an object')
}

const get = (d: Record<string, unknown>, key: string): unknown => (Object.hasOwn(d, key) ? d[key] : undefined)


// The command a simple command runs, past env assignments, reserved words
// and wrappers such as env, sudo, timeout and xargs.
export function unwrap(words: string[]): string[] {
  let i = 0
  while (i < words.length) {
    const word = words[i]
    if (RESERVED.has(word) || ASSIGNMENT.test(word)) {
      i += 1
      continue
    }
    const name = pyName(word)
    const options = WRAPPERS.get(name)
    if (!options) break
    i += 1
    while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
      const option = words[i]
      i += 1
      if (option === '--') break
      if (name === 'env' && (option === '-S' || option === '--split-string' || option.startsWith('--split-string='))) {
        // env -S splits one argument into the command's words.
        const eq = option.includes('=')
        const text = eq ? option.slice(option.indexOf('=') + 1) : i < words.length ? words[i] : ''
        const rest = words.slice(i + (eq ? 0 : 1))
        try {
          return unwrap([...shlexSplit(text), ...rest])
        } catch (e) {
          if (!(e instanceof ShlexError)) throw e
          return []
        }
      }
      if (options.has(option)) i += 1
    }
    if (name === 'timeout') i += 1 // the duration
  }
  return words.slice(i)
}

const isOption = (arg: string): boolean => arg.length > 1 && (arg[0] === '-' || arg[0] === '+')

// Where a program it doesn't know runs another it does: the first Python,
// shell or eval after its own name.
function runsFrom(words: string[]): number | null {
  for (let k = 1; k < words.length; k++) {
    const n = pyName(words[k])
    if (PYTHON.test(n) || SHELLS.has(n) || n === 'eval') return k
  }
  return null
}

// $NAME, ${NAME}, ${NAME:-x} and the like, as the shell would, from the
// hook's environment (the session's), UID and EUID, and `env` (assignments
// earlier on the line); ~ too. One it can't tell stays as written.
function expandVars(word: string, env?: Map<string, string>): string {
  const look = (name: string): string | undefined => {
    if (env?.has(name)) return env.get(name)
    if (name === 'UID') return String(process.getuid?.() ?? '')
    if (name === 'EUID') return String(process.geteuid?.() ?? '')
    return Object.hasOwn(process.env, name) ? process.env[name] : undefined
  }
  const out = word.replace(VARIABLE, (whole: string, braced?: string, colon?: string, fallback?: string, bare?: string) => {
    const value = look(braced ?? bare ?? '')
    if (braced !== undefined && fallback !== undefined) {
      const unset = value === undefined || (colon === ':' && value === '')
      return unset ? fallback : value
    }
    return value === undefined ? whole : value
  })
  return expanduser(out)
}

// The file a word names, as the shell finds it: variables expanded, joined
// to the folder the command runs in. A --flag=value or key=value (dd's of=)
// names its value. One holding glob characters stays a pattern.
function pathOf(word0: string, cwd: At): string | null {
  let word = word0
  if (word.includes('=') && (word.startsWith('-') || ASSIGNMENT.test(word) || /^\w+=/.test(word))) word = word.slice(word.indexOf('=') + 1)
  const w = expandVars(word, cwd.env)
  if (!w || w.includes('\n') || w.includes('\0')) return null
  return normpath(joinPath(cwd.path, w))
}

// The words bash's brace expansion makes of one: a{b,c}d is abd and acd,
// a{1..3} is a1 a2 a3. Quoted braces, which bash leaves, are expanded too:
// it only finds more. Past `most`, what's left has each brace group as *,
// which matches more, not less.
function braces(word: string, most = 64): string[] {
  const done: string[] = []
  const todo = [word]
  while (todo.length) {
    const w = todo.pop() as string
    const seq = SEQUENCE.exec(w)
    const m = seq ?? BRACE.exec(w)
    if (!m) {
      done.push(w)
      continue
    }
    let parts: string[]
    if (seq) {
      const a = seq[1]
      const b = seq[2]
      if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) {
        let lo = BigInt(a)
        let hi = BigInt(b)
        if (lo > hi) [lo, hi] = [hi, lo]
        const cap = lo + BigInt(most)
        // biome-ignore lint/complexity/useMathMinMax: bigints, which Math.min refuses
        const top = hi < cap ? hi : cap
        parts = []
        for (let k = lo; k <= top; k++) parts.push(String(k))
      } else if (/^[A-Za-z]$/.test(a) && /^[A-Za-z]$/.test(b)) {
        const x = a.charCodeAt(0)
        const y = b.charCodeAt(0)
        parts = []
        for (let k = Math.min(x, y); k <= Math.max(x, y); k++) parts.push(String.fromCharCode(k))
      } else parts = ['*']
    } else parts = m[1].split(',')
    if (done.length + todo.length + parts.length > most) {
      done.push(w.replace(SEQUENCE_ALL, '*').replace(BRACE_ALL, '*'))
      continue
    }
    for (const part of parts) todo.push(w.slice(0, m.index) + part + w.slice(m.index + m[0].length))
  }
  return done
}

// Whether path components match glob components as bash's globstar would:
// * and ? within one, ** across any number, a leading dot only by a dot.
// Runs of ** are one; what's been tried is remembered.
function componentMatch(pats0: string[], parts: string[]): boolean {
  const pats: string[] = []
  for (const p of pats0) if (!(p === '**' && pats.at(-1) === '**')) pats.push(p)
  const memo = new Map<number, boolean>()
  const match = (a: number, b: number): boolean => {
    if (a === pats.length) return b === parts.length
    const key = a * (parts.length + 1) + b
    const known = memo.get(key)
    if (known !== undefined) return known
    const pat = pats[a]
    let found = false
    if (pat === '**') {
      for (let k = b; k <= parts.length && !found; k++) found = match(a + 1, k)
    } else if (b < parts.length) {
      const part = parts[b]
      found = !(part.startsWith('.') && pat !== '' && '*?['.includes(pat[0])) && fnmatchcase(part, pat) && match(a + 1, b + 1)
    }
    memo.set(key, found)
    return found
  }
  return match(0, 0)
}

// A glob as fnmatch reads it: [^x] as [!x], POSIX classes as ranges.
function pattern(p: string): string {
  return p
    .replace(POSIX_CLASS, (_m: string, name?: string, ch?: string) => (ch !== undefined ? ch : (CLASS_SET.get(name ?? '') ?? PRINTABLE)))
    .replaceAll('[^', '[!')
}

// Whether bash's glob `raw`, a whole path, matches one of `files`, or
// matches on disk something that resolves to one, for a folder reached
// through a link.
function globHits(raw: string, files: string[]): boolean {
  const pat = pattern(raw)
  const pats = pat.split('/')
  if (files.some(f => componentMatch(pats, f.split('/')))) return true
  // On disk only for a pattern with few wild folders: /*/*/*/x would walk
  // the whole filesystem.
  if (pats.slice(0, -1).filter(p => GLOB.test(p)).length > 1) return false
  try {
    const names = new Set(files)
    let seen = 0
    for (const m of iglob(pat)) {
      if (names.has(realpath(m))) return true
      if (++seen >= 2000) break
    }
    return false
  } catch (e) {
    if (!hasCode(e)) throw e
    LOG.debug('glob unreadable', { err: e })
    return false
  }
}

// For a path still holding a variable the hook couldn't expand: whether
// what follows it matches the end of one of `files`, at least the file and,
// for a name as plain as settings.json, its folder.
function tailHits(p: string, files: string[]): boolean {
  const parts = p.split('/')
  let last = -1
  parts.forEach((x, k) => {
    if (x.includes('$')) last = k
  })
  const tail = parts.slice(last + 1).map(pattern)
  const literal = tail.some(x => !GLOB.test(x))
  for (const f of files) {
    const need = DISTINCT.has(pyName(f)) ? 1 : 2
    const fparts = f.split('/')
    if (literal && need <= tail.length && tail.length <= fparts.length && componentMatch(tail, fparts.slice(-tail.length))) return true
  }
  return false
}

// Whether a word names one of `files`: by a path, a glob or a brace
// expansion that reaches one, or a link to one, however it spells the path
// (relative, //, ./, a variable, ${V:-x}); by its end, when a variable in it
// can't be expanded. A word too long or with a space in it is compared as
// it is.
function hits(word: string, cwd: At, files: string[]): boolean {
  if (!files.length) return false
  const names = new Set(files)
  const plain = word.length > MAX_PATH || hasSpace(word)
  for (const w of plain ? [word] : braces(word)) {
    const p = pathOf(w, cwd)
    if (!p) continue
    if (p.includes('$') && !plain) {
      if (tailHits(p, files)) return true
      continue
    }
    if (GLOB.test(p) && !plain) {
      if (globHits(p, files)) return true
      continue
    }
    if (names.has(p)) return true
    try {
      if (names.has(realpath(p))) return true
    } catch (e) {
      if (!hasCode(e)) throw e
      LOG.debug('path unresolvable', { err: e })
    }
  }
  return false
}

// The folders `files` are in, and with `above` the ones over those (a copy
// of a whole agent-hub folder lands there), never a shared one.
function folders(files: string[], above: boolean): Set<string> {
  const out = new Set(files.map(parentOf))
  if (above) for (const f of files) out.add(parentOf(parentOf(f)))
  return new Set([...out].filter(d => !SHARED.has(d) && !SHARED.has(realpath(d))))
}

// Whether a word names the folder one of `files` is in, or (`above`) the
// folder over it: a copy or a link into either reaches the file.
function near(word: string, cwd: At, files: string[], above = true): boolean {
  if (word.length > MAX_PATH || hasSpace(word)) return false
  const dirs = folders(files, above)
  const p = pathOf(word, cwd)
  if (!p || p.includes('$') || GLOB.test(p)) return false
  try {
    return dirs.has(p.replace(/\/+$/, '')) || dirs.has(realpath(p))
  } catch (e) {
    if (!hasCode(e)) throw e
    LOG.debug('path unresolvable', { err: e })
    return false
  }
}

// The simple commands bash would run of `text`, and the text it couldn't
// read. On an unclosed quote bash still runs the lines before the one it
// opened on, so those are read on their own and only the rest is left. A
// command nested past what the lexer follows is left whole.
function commands(whole: string): [Command[], string] {
  let text = whole
  let rest = ''
  for (let round = 0; round < 8; round++) {
    try {
      return [new Lexer(text).run(), rest]
    } catch (e) {
      if (e instanceof LexError) {
        LOG.debug('command unparsable', { err: e })
        const end = Math.max(0, e.at)
        const cut = (end > 0 ? text.lastIndexOf('\n', end - 1) : -1) + 1
        if (cut <= 0) return [[], text + rest]
        rest = text.slice(cut) + rest
        text = text.slice(0, cut)
      } else if (e instanceof RangeError) {
        LOG.debug('command unparsable', { err: e })
        return [[], text + rest]
      } else throw e
    }
  }
  return [[], text + rest]
}

// What a simple command runs as commands of its own: a shell's -c script,
// or what a shell reads on stdin (a here-document, a here-string; as -,
// /dev/stdin and the like too); eval's text; source of stdin.
function inner(c: Command): string[] {
  let words = unwrap(c.words)
  if (!words.length) return []
  let name = pyName(words[0])
  if (!SHELLS.has(name) && name !== 'eval' && name !== 'source' && name !== '.' && !TEXT_PROGRAMS.has(name)) {
    // flock, uv run and the like: the shell they run.
    const k = runsFrom(words)
    if (k !== null) {
      words = words.slice(k)
      name = pyName(words[0])
    }
  }
  let args = words.slice(1)
  if (name === 'busybox' && args.length && SHELLS.has(args[0])) {
    name = args[0]
    args = args.slice(1)
  }
  if (name === 'eval') return [args.join(' ')]
  if (name === 'source' || name === '.') return args.length && STDIN_NAMES.has(args[0]) ? [...c.stdin] : []
  if (!SHELLS.has(name)) return []
  let commandMode = false
  let i = 0
  while (i < args.length && isOption(args[i])) {
    if (args[i] === '--') {
      i += 1
      break
    }
    if (!args[i].startsWith('--')) {
      commandMode = commandMode || args[i].slice(1).includes('c')
      if (/[oO]/.test(args[i].slice(1))) i += 1
    }
    i += 1
  }
  if (i < args.length && (commandMode || !STDIN_NAMES.has(args[i]))) return commandMode ? [args[i]] : []
  return [...c.stdin]
}

// The index of the script word among a shell's arguments: the first after
// its options, -o and -O taking a value (bash -o pipefail -c '…'); -1 for
// none.
function shellScript(args: string[]): number {
  let i = 0
  while (i < args.length && isOption(args[i])) {
    if (args[i] === '--') {
      i += 1
      break
    }
    if (!args[i].startsWith('--') && /[oO]/.test(args[i].slice(1))) i += 1
    i += 1
  }
  return i < args.length && !STDIN_NAMES.has(args[i]) ? i : -1
}

// The folder a command runs in when env -C or git -C moves it, else `cwd`.
function chdirOf(words: string[], cwd: At): At {
  for (let k = 0; k < words.length; k++) {
    const name = pyName(words[k])
    if (name !== 'env' && name !== 'git') continue
    let skip = false
    for (let j = k + 1; j < words.length; j++) {
      const o = words[j]
      if (skip) {
        skip = false
        continue
      }
      if (name === 'git' && o === '-c') {
        skip = true
        continue
      }
      if ((o === '-C' || o === '--chdir') && j + 1 < words.length) return at(pathOf(words[j + 1], cwd) || cwd.path, cwd)
      if (o.startsWith('--chdir=')) return at(pathOf(o.slice(o.indexOf('=') + 1), cwd) || cwd.path, cwd)
      if (o.startsWith('-C') && o.length > 2) return at(pathOf(o.slice(2), cwd) || cwd.path, cwd)
      if (!o.startsWith('-') && !ASSIGNMENT.test(o)) break
    }
    break
  }
  return cwd
}

// The NAME=value words a command sets for itself or the shell: those before
// its command word, and those export, declare and env are given.
function assignments(words: string[]): string[] {
  const out: string[] = []
  let k = 0
  while (k < words.length && ASSIGNMENT.test(words[k])) {
    out.push(words[k])
    k += 1
  }
  if (k < words.length && (DECLARES.has(pyName(words[k])) || pyName(words[k]) === 'env')) {
    for (const w of words.slice(k + 1)) if (ASSIGNMENT.test(w)) out.push(w)
  }
  return out
}

// Each simple command bash would run, with the folder it runs in: a cd or
// pushd moves it for the commands after, env -C and git -C for its own; and
// the variables assigned so far on the line, which the folder carries. A
// shell's -c script, the text it reads on stdin and eval's text are walked
// as well, from the folder they start in, without moving the commands after
// them. What couldn't be read goes into `unread`.
function walk(command: string, start: At, unread: string[] | null, depth = 0): [Command, At][] {
  const [cmds, rest] = commands(command)
  if (rest && unread !== null) unread.push(rest)
  let cwd = start
  const out: [Command, At][] = []
  for (const c of cmds) {
    const there = chdirOf(c.words, cwd)
    out.push([c, there])
    if (depth < MAX_DEPTH) {
      for (const text of inner(c)) for (const x of walk(text, there, unread, depth + 1)) out.push(x)
    } else if (unread !== null) for (const text of inner(c)) unread.push(text)
    const words = unwrap(c.words)
    if (!words.length || DECLARES.has(pyName(words[0]))) {
      // Assignments alone (d=...; cat $d) carry on to the commands after.
      const env = new Map(cwd.env)
      for (const a of assignments(c.words)) {
        const eq = a.indexOf('=')
        const name = a.slice(0, eq).replace(/\++$/, '').split('[')[0]
        env.set(name, expandVars(a.slice(eq + 1), cwd.env))
      }
      cwd = { path: cwd.path, env }
    } else if (words[0] === 'cd' || words[0] === 'pushd') {
      const arg = words.slice(1).find(a => !a.startsWith('-'))
      cwd = at((arg ? pathOf(arg, cwd) : expanduser('~')) || cwd.path, cwd)
    }
  }
  return out
}

// Whether any of `files` is at or below the folder `root`.
function under(root: string | null | undefined, files: string[]): boolean {
  if (!root) return false
  const base = `${root.replace(/\/+$/, '')}/`
  return files.some(f => f === root || f.startsWith(base))
}

// The paths a text search reads, past its pattern, and whether it goes down
// into folders (rg and ag always do; grep with -r, -R, -d recurse).
function searched(words: string[]): [string[], boolean] {
  const name = pyName(words[0])
  const args = words.slice(1)
  const takesValue = name === 'rg' ? RG_VALUE : SEARCH_VALUE
  let recursive = name === 'rg' || name === 'ag' || name === 'ack'
  let patternsGiven = false
  const paths: string[] = []
  let i = 0
  while (i < args.length) {
    const a = args[i]
    if (a === '--') {
      for (const x of args.slice(i + 1)) paths.push(x)
      break
    }
    if (a.startsWith('-') && a !== '-') {
      const flag = a.split('=')[0]
      patternsGiven = patternsGiven || ['-e', '--regexp', '-f', '--file'].includes(flag)
      recursive =
        recursive ||
        ['--recursive', '--dereference-recursive', '--directories=recurse'].includes(a) ||
        (!a.startsWith('--') && name !== 'rg' && /[rR]/.test(a.slice(1)))
      if ((flag === '-d' || flag === '--directories') && !a.includes('=') && i + 1 < args.length) recursive = recursive || args[i + 1] === 'recurse'
      i += takesValue.has(flag) && !a.includes('=') ? 2 : 1
      continue
    }
    paths.push(a)
    i += 1
  }
  return [patternsGiven ? paths : paths.slice(1), recursive]
}

// Whether a text search reads one of `files`: one it's given, or one in a
// folder it searches down through (the working folder when given none), or
// through a link to the folder.
function searchReads(words: string[], cwd: At, files: string[]): boolean {
  const [paths, recursive] = searched(words)
  if (paths.some(p => hits(p, cwd, files))) return true
  if (!recursive) return false
  for (const p of paths.length ? paths : ['.']) {
    const root = pathOf(p, cwd)
    if (!root) continue
    let real = root
    try {
      real = realpath(root)
    } catch (e) {
      if (!hasCode(e)) throw e
      LOG.debug('path unresolvable', { err: e })
    }
    if (under(root, files) || under(real, files)) return true
  }
  return false
}

// The parts of `f` below `root`, as pathlib's relative_to gives them.
function relParts(f: string, root: string): string[] {
  const depth = root.split('/').filter(x => x !== '' && x !== '.').length
  return f.split('/').filter(x => x !== '').slice(depth)
}

// Whether find reaches one of `files`: under a folder it starts from,
// matching its -name or -path tests. What it finds can go anywhere (to
// xargs cat), so it needn't run a command itself.
function findReads(words: string[], cwd: At, files: string[]): boolean {
  const args = words.slice(1)
  let i = 0
  while (i < args.length && (['-H', '-L', '-P', '-D'].includes(args[i]) || args[i].startsWith('-O'))) i += args[i] === '-D' ? 2 : 1
  let k = args.length
  for (let j = i; j < args.length; j++) {
    if (args[j].startsWith('-') || args[j] === '(' || args[j] === '!') {
      k = j
      break
    }
  }
  const starts = args.slice(i, k)
  const roots: (string | null)[] = starts.length ? starts.map(a => pathOf(a, cwd)) : [cwd.path]
  const named: number[] = []
  for (let j = k; j < args.length - 1; j++) if (['-name', '-iname', '-path', '-ipath', '-wholename'].includes(args[j])) named.push(j)
  const negated = new Set(named.filter(j => j > 0 && (args[j - 1] === '!' || args[j - 1] === '-not')))
  const tests = named.filter(j => !negated.has(j)).map(j => [args[j], args[j + 1]] as const)
  // Or'ed tests (-o) don't narrow what it finds, nor a group (! \( … \)
  // finds all the group doesn't), nor a negated test with no other test
  // beside it (! -name x finds the rest). find reads left to right, so an
  // action before the first test runs on everything; a -path test matches
  // the path as find spells it (./agent-hub/…), which isn't worked out here.
  const first = named.length ? Math.min(...named) : args.length
  // GNU find's comma runs what follows it on everything, whatever came before.
  const loose =
    args.some(a => ['-regex', '-iregex', '-o', '-or', '(', ')', ','].includes(a)) ||
    (!tests.length && args.some(a => a === '!' || a === '-not')) ||
    args.slice(k, first).some(a => FIND_ACTIONS.has(a) || a.startsWith('-fprint') || a.startsWith('-fls')) ||
    tests.some(([kind]) => kind !== '-name' && kind !== '-iname')
  let depth: number | null = null
  for (let j = 0; j < args.length - 1; j++) {
    if (args[j] === '-maxdepth' && /^\d+$/.test(args[j + 1])) {
      depth = Number(args[j + 1])
      break
    }
  }
  // An action that names a path under what it found ({}/the file) reads
  // below -maxdepth.
  const below = args.slice(k).some(a => a.includes('{}/'))
  let acts = args.length
  for (let j = k; j < args.length; j++) {
    if (FIND_ACTIONS.has(args[j])) {
      acts = j
      break
    }
  }
  const [top, balanced] = findTop(args, k)
  // args.at(j - 1) wraps to the last word when j is 0.
  const filesOnly =
    balanced &&
    top.some(j => j < acts && args[j] === '-type' && j + 1 < args.length && args[j + 1] === 'f' && args.at(j - 1) !== '!' && args.at(j - 1) !== '-not')
  // An or at the top finds what -type f's side doesn't, the folder too.
  const ored = !balanced || top.some(j => args[j] === '-o' || args[j] === '-or' || args[j] === ',')
  for (const f of files) {
    const root = roots.find(r => under(r, [f]))
    if (!root) continue
    // find tests the start folder itself too (depth 0), then each folder on
    // the way down. A test that matches a folder (-name agent-hub) finds it,
    // and what it runs on that ({}/the file, grep -r) reads in.
    const rel = relParts(f, root)
    const chain = rel.length ? [pyName(root), ...rel] : [pyName(root) || pyName(f)]
    const reach = rel.length ? chain.length - 1 : 0
    if (loose || !tests.length) {
      // The start folder itself is found at depth 0, and an action on it
      // (grep -r, {}/the file) reads below any -maxdepth: only a find of
      // files alone (-type f) stops at its depth.
      if (ored || depth === null || reach <= depth || below || !filesOnly) return true
      continue
    }
    for (let n = 0; n < chain.length; n++) {
      if (depth !== null && n > depth) break
      const part = chain[n]
      // -name as find matches it, case and all; -iname without case.
      if (tests.some(([kind, t]) => (kind === '-name' ? fnmatchcase(part, t) : fnmatchcase(part.toLowerCase(), t.toLowerCase())))) return true
    }
  }
  return false
}

// The indexes of find's expression (from k) at its top level, outside every
// group, with values and what an -exec runs left out; and whether its
// parentheses balance.
function findTop(args: string[], k: number): [number[], boolean] {
  let level = 0
  let j = k
  let balanced = true
  const top: number[] = []
  while (j < args.length) {
    const a = args[j]
    if (FIND_RUNS.has(a)) {
      if (level === 0) top.push(j)
      j += 1
      // Its command runs to ; or to the + after {}.
      const batches = a === '-exec' || a === '-execdir'
      while (j < args.length && !(args[j] === ';' || (batches && args[j] === '+' && args[j - 1] === '{}'))) j += 1
      j += 1
      continue
    }
    if (a === ')') {
      level -= 1
      balanced = balanced && level >= 0
    }
    if (level === 0) top.push(j)
    if (a === '(') level += 1
    j += 1 + (FIND_VALUED.get(a) ?? (a.startsWith('-newer') && a.length === 8 ? 1 : 0))
  }
  return [top, balanced && level === 0]
}

// The files find reads its start points from (-files0-from), whose contents
// its errors print.
function findLists(words: string[]): string[] {
  const out: string[] = []
  for (let j = 1; j < words.length - 1; j++) if (words[j] === '-files0-from') out.push(words[j + 1])
  return out
}

// The files du reads names (--files0-from) or patterns (--exclude-from, -X)
// from, as GNU spells them: any long option's unambiguous start (--files0=,
// --f .env) and -X alone or in a cluster (-shX .env).
function duLists(words: string[]): string[] {
  const out: string[] = []
  let i = 1
  while (i < words.length) {
    const w = words[i]
    if (w === '--') break
    if (w.startsWith('--')) {
      const eq = w.indexOf('=')
      const flag = eq < 0 ? w : w.slice(0, eq)
      const listed = (flag.length >= 3 && '--files0-from'.startsWith(flag)) || (flag.length > '--exclude'.length && '--exclude-from'.startsWith(flag))
      if (listed && eq >= 0) out.push(w.slice(eq + 1))
      else if (listed && i + 1 < words.length) {
        out.push(words[i + 1])
        i += 1
      }
    } else if (w.startsWith('-') && w.length > 1) {
      for (let n = 1; n < w.length; n++) {
        const c = w[n]
        // -B, -d and -t take a value too: the rest of the word, or the next.
        if (!'BdtX'.includes(c)) continue
        let rest = w.slice(n + 1)
        if (!rest && i + 1 < words.length) {
          rest = words[i + 1]
          i += 1
        }
        if (c === 'X') out.push(rest)
        break
      }
    }
    i += 1
  }
  return out
}

// A command's own program name, before unwrap() looks past it.
function program(words: string[]): string {
  const w = words.find(x => !ASSIGNMENT.test(x) && !RESERVED.has(x))
  return w === undefined ? '' : pyName(w)
}

// The programs find hands what it finds to (each -exec's, what xargs runs on
// the line), with -delete and a file it prints to as themselves; null when
// one can't be told.
function foundBy(words: string[], flat: Command[]): Set<string> | null {
  const args = words.slice(1)
  const out = new Set<string>()
  for (let j = 0; j < args.length; j++) {
    const a = args[j]
    if (FIND_RUNS.has(a)) {
      if (j + 1 >= args.length) return null
      out.add(pyName(args[j + 1]))
    } else if (a === '-delete' || a.startsWith('-fprint') || a.startsWith('-fls')) out.add(a)
  }
  for (const c of flat) {
    if (program(c.words) !== 'xargs') continue
    const run = unwrap(c.words)
    if (!run.length) return null
    out.add(pyName(run[0]))
  }
  return out
}

// Some programs, all of them allowed.
const onlyThese = (by: Set<string> | null, allowed: Set<string>): boolean => by !== null && by.size > 0 && [...by].every(x => allowed.has(x))

// Whether find does something with what it finds (-exec, -delete, a file it
// prints to), or the line hands it to xargs.
function actsOnFound(words: string[], flat: Command[]): boolean {
  const args = words.slice(1)
  return (
    args.some(a => FIND_RUNS.has(a) || a === '-delete' || a.startsWith('-fprint') || a.startsWith('-fls')) ||
    flat.some(c => program(c.words) === 'xargs')
  )
}

// Whether a command reads one of `files` by any spelling: a redirection
// whatever the program; any word of a program that reads what it's named,
// or its folder (a copy or a link of the folder); a search of text by what
// it searches, not its pattern; git grep --no-index; find reaching it.
// Inside bash -c and eval too. Text bash couldn't read counts when it holds
// a file's name.
function namesFile(command: string, files: string[], cwd: string): boolean {
  if (!files.length) return false
  const unread: string[] = []
  const walked = walk(command, at(cwd), unread)
  const flat = walked.map(([c]) => c)
  for (const [c, there] of walked) {
    if (c.targets.some(t => hits(t, there, files))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (SEARCHERS.has(name)) {
      if (searchReads(words, there, files)) return true
      continue
    }
    if (name === 'git') {
      const k = words.indexOf('grep')
      if (k >= 0) {
        if (words.includes('--no-index') && searchReads(['grep', '-r', ...words.slice(k + 1)], there, files)) return true
        continue
      }
    }
    if (name === 'find') {
      if (findLists(words).some(w => hits(w, there, files))) return true
      // ls or stat of what it finds lists it, never reads it (du is left
      // out: --files0-from reads a file's contents).
      if (actsOnFound(words, flat) && !onlyThese(foundBy(words, flat), FIND_LISTERS) && findReads(words, there, files)) return true
      continue
    }
    if (c.words.some(w => hits(w, there, files))) return true
    if (!LISTERS.has(name) && words.slice(1).some(w => near(w, there, files, false))) return true
  }
  return files.some(f => unread.some(text => text.includes(pyName(f))))
}

// Whether a command has a word, with no space in it, that `word` finds; or
// code a shell or Python reads on stdin that it finds. Inside bash -c and
// eval too. A search of text is let through, as is text with spaces (a
// commit message, a PR body).
function names(command: string, word: RegExp, cwd: string): boolean {
  const unread: string[] = []
  for (const [c] of walk(command, at(cwd), unread)) {
    // A redirection reads or writes the file whatever the command is.
    if (c.targets.some(t => word.test(t))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (SEARCHERS.has(name) || (name === 'git' && words[1] === 'grep')) continue
    const code = SHELLS.has(name) || PYTHON.test(name) ? c.stdin : []
    // Text with spaces in it goes through only for a program that shows it
    // (a commit message); a -c script or awk program reads files.
    const text = TEXT_PROGRAMS.has(name)
    if (c.words.some(w => !(text && hasSpace(w)) && word.test(w)) || code.some(b => word.test(b))) return true
  }
  return unread.some(t => word.test(t))
}

// Whether a command could write one of `files`: a redirection to it; a
// program that writes what it's given with any word `word` finds (Python's
// code too), or its file name alone run in its folder; any program not known
// only to read given its path, a word `word` finds, or its folder or the one
// above (cp x folder/, cp -r agent-hub ~/.local/state/). Found however it's
// spelled; inside bash -c and eval too, whose script text is walked rather
// than matched. Reading it, or naming it in text (a commit message, a
// here-document), goes through.
function writes(command: string, cwd: string, files: string[], word: RegExp, pathWord: RegExp): boolean {
  const unread: string[] = []
  const walked = walk(command, at(cwd), unread)
  const flat = walked.map(([c]) => c)
  for (const [c, there] of walked) {
    if (c.targets.some(t => hits(t, there, files))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (SEARCHERS.has(name) || READERS.has(name)) continue
    let args = words.slice(1)
    if (name === 'find') {
      // Only what's done with what it finds: -exec cp, -delete, xargs, but
      // not a program that only reads (du, ls, cat).
      if (actsOnFound(words, flat) && !onlyThese(foundBy(words, flat), READERS) && findReads(words, there, files)) return true
      continue
    }
    if (SHELLS.has(name) || name === 'eval') {
      // The script is walked as commands of its own; its positional
      // arguments ($1, $2) are what it's given.
      const k = shellScript(args)
      if (k >= 0) args = args.filter((_, j) => j !== k)
    }
    // Run in the folder of one, or the one above (tar -x there): it writes
    // there whatever it's given.
    const dirs = folders(files, true)
    if (dirs.has(there.path) || dirs.has(realpath(there.path))) return true
    const inHere = files.filter(f => parentOf(f) === there.path)
    // Its name anywhere in what it's given (a sed or awk script, Python's
    // code), or its file name alone, run in its folder.
    if (args.some(w => word.test(w) || inHere.some(f => w.includes(pyName(f))))) return true
    if (args.some(w => hits(w, there, files) || near(w, there, files) || (!hasSpace(w) && pathWord.test(w)))) return true
  }
  return unread.some(t => word.test(t))
}

// Whether a command could write the settings file, or points settings
// elsewhere for what it runs (AGENT_HUB_SETTINGS= set for it, not a mention
// of it).
function writesSettings(command: string, cwd: string): boolean {
  for (const [c] of walk(command, at(cwd), null)) if (assignments(c.words).some(w => w.startsWith('AGENT_HUB_SETTINGS='))) return true
  return writes(command, cwd, protectedFiles('settings'), SETTINGS_WORD, SETTINGS_PATH)
}

// Whether a command reads the API socket or the tokens, by their folder's
// name or by any path that reaches them (a glob, braces, a variable,
// relative after a cd, a search or a copy of their folder), or could write
// the store of minted tokens. That store holds only hashes: reading it, or
// naming it in text, is fine.
function touchesApi(command: string, cwd: string): boolean {
  const secrets = [...protectedFiles('api', true), ...protectedFiles('apiToken', true), ...protectedFiles('mcpToken', true)]
  return names(command, API_WORD, cwd) || namesFile(command, secrets, cwd) || writes(command, cwd, protectedFiles('apiTokens'), STORE_WORD, STORE_PATH)
}

// A protected file where this session's environment puts it, and where it
// is with no override of its own (AGENT_HUB_SETTINGS, DOMINUS_API_*):
// dominusd, started from elsewhere, may use that one.
export function protectedFiles(name: FileName, reads = false): string[] {
  try {
    const env: Record<string, string | undefined> = { ...process.env }
    const found = [contractFile(name, env)]
    const override = fileEntry(name).override
    if (override) {
      const moved = env[override]
      delete env[override]
      if (moved) found.push(contractFile(name, env))
    }
    // With XDG folders unset (env -u), it's the default place. For a read,
    // only where it's there: else every search of /tmp would be one of the
    // token's.
    delete env.XDG_STATE_HOME
    delete env.XDG_RUNTIME_DIR
    const fallback = contractFile(name, env)
    if (!reads || lexists(fallback)) found.push(fallback)
    return [...new Set(found.map(resolve))]
  } catch (e) {
    if (!hasCode(e)) throw e
    LOG.warn('contract unreadable', { err: e })
    return []
  }
}

// The .env with the hub's Jira token. A failure here names no file rather
// than deny every command.
function jiraEnv(): string[] {
  try {
    return [resolve(envFile())]
  } catch (e) {
    LOG.warn('jira env unknown', { err: e })
    return []
  }
}

// Whether code names the .env: its whole path (not .env.example's start),
// or, run in its folder, .env or node's loadEnvFile.
function namesEnv(text: string, whole: RegExp, inFolder: boolean): boolean {
  return whole.test(text) || (inFolder && (ENV_WORD.test(text) || text.includes('loadEnvFile')))
}

// Whether a command names the .env that holds the hub's Jira token: as a
// word or a redirection, however the path is spelled. A search of its
// folder isn't counted: that's every grep -r of the checkout, and rg and
// git grep leave the file out as git ignores it.
function readsJiraEnv(command: string, cwd: string): boolean {
  const env = jiraEnv()
  if (!env.length) return false
  const path = env[0]
  const whole = new RegExp(`(?<![\\w./-])${escapeRe(path)}(?![\\w.-])`)
  const walked = walk(command, at(cwd), [])
  const flat = walked.map(([c]) => c)
  for (const [c, there] of walked) {
    if (c.targets.some(t => hits(t, there, env))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (name === 'find') {
      if (findLists(words).some(w => hits(w, there, env))) return true
      // Only a find that names it (-name .env) and reads what it finds: a
      // walk of the whole checkout is a search, as grep -r is.
      const named = words.slice(1).some(a => ENV_WORD.test(a) || a.replace(/\/+$/, '').endsWith(path))
      if (named && actsOnFound(words, flat) && !onlyThese(foundBy(words, flat), FIND_LISTERS) && findReads(words, there, env)) return true
      continue
    }
    if (name === 'git') {
      const sub = words.slice(1).find(w => !w.startsWith('-')) ?? ''
      if (GIT_LOOKS.has(sub) || (sub === 'grep' && !words.includes('--no-index'))) continue
    } else if (name === 'du') {
      if (duLists(words).some(w => hits(w, there, env))) return true
      continue
    } else if (LISTERS.has(name)) continue
    if (SEARCHERS.has(name)) {
      if (searched(words)[0].some(p => hits(p, there, env))) return true
      continue
    }
    // git names a file in a revision as <rev>:<path> (git show :.env).
    if (words.some(w => hits(w, there, env) || (name === 'git' && w.includes(':') && hits(w.slice(w.indexOf(':') + 1), there, env)))) return true
    // Code that opens it by name: its whole path anywhere, or .env (or
    // node's loadEnvFile) run in its folder, in its words or on its stdin.
    const inFolder = resolve(there.path) === parentOf(path)
    if (!TEXT_PROGRAMS.has(name) && [...words.slice(1), ...c.stdin].some(t => namesEnv(t, whole, inFolder))) return true
  }
  return false
}

// Why a file tool may not touch the file it names, or null.
function fileRefusal(tool: string, toolInput: unknown, field: string): string | null {
  const value = get(dictOr(toolInput), field)
  const raw = truthy(value) ? value : ''
  if (typeof raw !== 'string' || !raw) return null
  const path = pathExpanduser(raw)
  let real = path
  try {
    real = resolve(path)
  } catch (e) {
    // A folder it can't read: the path as given is still judged by its
    // name, which is what the denials match first.
    if (!isOsError(e)) throw e
    LOG.debug('path unresolvable', { err: e })
  }
  const reads = !WRITERS.has(tool)
  const secrets = [...protectedFiles('api', reads), ...protectedFiles('apiToken', reads), ...protectedFiles('mcpToken', reads)]
  // Where dominusd keeps them, or one of their names in a folder named as
  // theirs: a fixture elsewhere called api.token is not the token.
  const hubFolder = parentName(path) === 'agent-hub'
  const name = pyName(path)
  if (secrets.includes(real) || (hubFolder && (name === 'api.sock' || name === 'api.token' || name === 'mcp.token'))) return API_REASON
  // A search of the folder they're in reads them as much as naming them.
  if (tool === 'Grep' && under(real, secrets)) return API_REASON
  // The minted tokens' store holds only hashes: reading it is harmless,
  // writing it would let an agent in.
  if (WRITERS.has(tool) && (protectedFiles('apiTokens').includes(real) || (hubFolder && name === 'api-tokens.json'))) return API_REASON
  if (WRITERS.has(tool) && (protectedFiles('settings').includes(real) || (hubFolder && name === 'settings.json'))) return SETTINGS_REASON
  if (name === '.env' && jiraEnv().includes(real)) return JIRA_REASON
  return null
}

// The reason to deny the tool call the hook's JSON input describes, or null
// to let it through. Unreadable input lets it through, as Claude Code never
// sends any; anything else that goes wrong throws, and the hook denies.
export function decide(input: string): string | null {
  let payload: unknown
  try {
    payload = JSON.parse(input)
  } catch (e) {
    LOG.warn('hook input unreadable', { err: e })
    return null
  }
  if (!isDict(payload)) return null
  const tool = get(payload, 'tool_name')
  // A list or an object is no tool's name: it throws, and the hook denies.
  if (typeof tool === 'object' && tool !== null) throw new TypeError('tool_name is not hashable')
  const field = typeof tool === 'string' ? FILE_TOOLS.get(tool) : undefined
  if (typeof tool === 'string' && field !== undefined) {
    const reason = fileRefusal(tool, get(payload, 'tool_input'), field)
    if (!reason) return null
    LOG.info('file use denied', { tool, path: String(get(dictOr(get(payload, 'tool_input')), field)).slice(0, 500) })
    return reason
  }
  if (tool !== 'Bash') return null
  const value = get(dictOr(get(payload, 'tool_input')), 'command')
  const command = truthy(value) ? value : ''
  if (typeof command !== 'string') return null
  // The folder the command starts in, for the paths it spells relative.
  const given = get(payload, 'cwd')
  const cwd = typeof given === 'string' && given ? given : here()
  const started = performance.now()
  const fields = () => ({ command: command.slice(0, 500), ms: Math.round(performance.now() - started) })
  if (touchesApi(command, cwd)) {
    LOG.info('api use denied', fields())
    return API_REASON
  }
  if (writesSettings(command, cwd)) {
    LOG.info('settings change denied', fields())
    return SETTINGS_REASON
  }
  if (readsJiraEnv(command, cwd)) {
    LOG.info('jira token read denied', fields())
    return JIRA_REASON
  }
  if (LOG.enabled('debug')) LOG.debug('command allowed', fields())
  return null
}
