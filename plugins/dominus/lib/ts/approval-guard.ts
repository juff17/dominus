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
  "the desktop app's Approvals."
export const JIRA_REASON =
  "The Jira token in .env is the hub's, for posting what the user approves: an agent never reads it or " +
  'posts to Jira itself. Propose the comment with the dominus MCP tool propose_jira, and the hub posts ' +
  'it once the user approves.'
export const SETTINGS_REASON =
  "Settings are the user's, and say which proposals approve themselves: an agent doesn't change " +
  'them. Ask the user to change it in Settings or the desktop app.'
export const CANT_READ_REASON = "The approval guard couldn't read this command; write it more simply."

const API_WORD = /(?:^|[/=:{,])agent-hub\/(?:api\.(?:sock|token)|mcp\.token)\b|\$\{?DOMINUS_(?:API_SOCKET|API_TOKEN_FILE|MCP_TOKEN_FILE)\b/
const SETTINGS_WORD = /agent-hub\/settings\.json\b|\bAGENT_HUB_SETTINGS\b/
const SETTINGS_PATH = /(?:^|[/=])agent-hub\/settings\.json(?=\n?$)/
const STORE_WORD = /agent-hub\/api-tokens\.json\b/
const STORE_PATH = /(?:^|[/=])agent-hub\/api-tokens\.json(?=\n?$)/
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
const READERS = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'jq', 'wc', 'stat', 'ls', 'file', 'diff', 'cmp', 'bat', 'batcat',
  'md5sum', 'sha1sum', 'sha256sum', 'sha512sum', 'b2sum', 'git', 'gh', 'glab', 'echo', 'printf', 'realpath',
  'readlink', 'dirname', 'basename', 'test', '[', 'du', 'od', 'hexdump', 'strings', 'nl', 'cut', 'tr',
  'column', 'cd', 'pushd', 'mkdir',
])
const LISTERS = new Set([
  'ls', 'stat', 'du', 'cd', 'pushd', 'test', '[', 'realpath', 'readlink', 'dirname', 'basename', 'echo', 'printf', 'mkdir',
])
const FIND_LISTERS = new Set(['ls', 'stat', 'test', '['])
const FIND_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-okdir', '-print', '-print0', '-printf', '-ls', '-delete'])
const STDIN_NAMES = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])
const TEXT_PROGRAMS = new Set([
  'echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'git', 'gh', 'glab', 'cat', 'less', 'more', 'head',
  'tail', 'jq', 'man', 'which', 'type', 'wc', 'tee',
])
const SEARCH_VALUE = new Set([
  '-e', '-f', '-A', '-B', '-C', '-m', '-d', '-D', '--regexp', '--file', '--glob', '--type', '--type-not', '--include',
  '--exclude', '--exclude-dir', '--max-count', '--context', '--after-context', '--before-context', '--max-depth',
])
const RG_VALUE = new Set([...SEARCH_VALUE, '-g', '-t', '-T', '-j', '-M', '-r', '--replace'])
const FIND_RUNS = new Set(['-exec', '-execdir', '-ok', '-okdir'])

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'busybox'])
const PYTHON = /^(?:python(?:\d+(?:\.\d+)?)?|pypy3?)(?=\n?$)/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/
const RESERVED = new Set(['!', '{', '}', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'coproc'])
const DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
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
const MAX_DEPTH = 8
const MAX_PATH = 4096
const GLOB = /[*?[]/
const BRACE = /\{([^{}]*,[^{}]*)\}/
const BRACE_ALL = /\{([^{}]*,[^{}]*)\}/g
const SEQUENCE = /\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])\}/
const SEQUENCE_ALL = /\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])\}/g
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
const VARIABLE = /\$\{([A-Za-z_]\w*)(?:(:?)[-=]([^}]*))?\}|\$([A-Za-z_]\w*)/g
const DISTINCT = new Set(['api.token', 'mcp.token', 'api.sock', 'api-tokens.json'])
const SHARED = new Set(['/', '/tmp', '/var/tmp', '/private/tmp', '/run', '/run/user'])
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
const GIT_LOOKS = new Set(['status', 'check-ignore', 'ls-files', 'log', 'add', 'rm', 'mv', 'restore', 'diff-files', 'clean', 'update-index'])

type At = { path: string; env: Map<string, string> }
const at = (path: string, like?: At): At => ({ path, env: like ? like.env : new Map() })

const SPACE = /[\t\n\v\f\r \x1c-\x1f\x85\xa0  - \u2028\u2029  　]/
const hasSpace = (w: string): boolean => SPACE.test(w)

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return true
}

const isDict = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function dictOr(v: unknown): Record<string, unknown> {
  if (!truthy(v)) return {}
  if (isDict(v)) return v
  throw new TypeError('tool_input is not an object')
}

const get = (d: Record<string, unknown>, key: string): unknown => (Object.hasOwn(d, key) ? d[key] : undefined)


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
    if (name === 'timeout') i += 1
  }
  return words.slice(i)
}

const isOption = (arg: string): boolean => arg.length > 1 && (arg[0] === '-' || arg[0] === '+')

function runsFrom(words: string[]): number | null {
  for (let k = 1; k < words.length; k++) {
    const n = pyName(words[k])
    if (PYTHON.test(n) || SHELLS.has(n) || n === 'eval') return k
  }
  return null
}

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

function pathOf(word0: string, cwd: At): string | null {
  let word = word0
  if (word.includes('=') && (word.startsWith('-') || ASSIGNMENT.test(word) || /^\w+=/.test(word))) word = word.slice(word.indexOf('=') + 1)
  const w = expandVars(word, cwd.env)
  if (!w || w.includes('\n') || w.includes('\0')) return null
  return normpath(joinPath(cwd.path, w))
}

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

function pattern(p: string): string {
  return p
    .replace(POSIX_CLASS, (_m: string, name?: string, ch?: string) => (ch !== undefined ? ch : (CLASS_SET.get(name ?? '') ?? PRINTABLE)))
    .replaceAll('[^', '[!')
}

function globHits(raw: string, files: string[]): boolean {
  const pat = pattern(raw)
  const pats = pat.split('/')
  if (files.some(f => componentMatch(pats, f.split('/')))) return true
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

function folders(files: string[], above: boolean): Set<string> {
  const out = new Set(files.map(parentOf))
  if (above) for (const f of files) out.add(parentOf(parentOf(f)))
  return new Set([...out].filter(d => !SHARED.has(d) && !SHARED.has(realpath(d))))
}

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

function inner(c: Command): string[] {
  let words = unwrap(c.words)
  if (!words.length) return []
  let name = pyName(words[0])
  if (!SHELLS.has(name) && name !== 'eval' && name !== 'source' && name !== '.' && !TEXT_PROGRAMS.has(name)) {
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

function under(root: string | null | undefined, files: string[]): boolean {
  if (!root) return false
  const base = `${root.replace(/\/+$/, '')}/`
  return files.some(f => f === root || f.startsWith(base))
}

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

function relParts(f: string, root: string): string[] {
  const depth = root.split('/').filter(x => x !== '' && x !== '.').length
  return f.split('/').filter(x => x !== '').slice(depth)
}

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
  const first = named.length ? Math.min(...named) : args.length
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
  const below = args.slice(k).some(a => a.includes('{}/'))
  let acts = args.length
  for (let j = k; j < args.length; j++) {
    if (FIND_ACTIONS.has(args[j])) {
      acts = j
      break
    }
  }
  const [top, balanced] = findTop(args, k)
  const filesOnly =
    balanced &&
    top.some(j => j < acts && args[j] === '-type' && j + 1 < args.length && args[j + 1] === 'f' && args.at(j - 1) !== '!' && args.at(j - 1) !== '-not')
  const ored = !balanced || top.some(j => args[j] === '-o' || args[j] === '-or' || args[j] === ',')
  for (const f of files) {
    const root = roots.find(r => under(r, [f]))
    if (!root) continue
    const rel = relParts(f, root)
    const chain = rel.length ? [pyName(root), ...rel] : [pyName(root) || pyName(f)]
    const reach = rel.length ? chain.length - 1 : 0
    if (loose || !tests.length) {
      if (ored || depth === null || reach <= depth || below || !filesOnly) return true
      continue
    }
    for (let n = 0; n < chain.length; n++) {
      if (depth !== null && n > depth) break
      const part = chain[n]
      if (tests.some(([kind, t]) => (kind === '-name' ? fnmatchcase(part, t) : fnmatchcase(part.toLowerCase(), t.toLowerCase())))) return true
    }
  }
  return false
}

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

function findLists(words: string[]): string[] {
  const out: string[] = []
  for (let j = 1; j < words.length - 1; j++) if (words[j] === '-files0-from') out.push(words[j + 1])
  return out
}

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

function program(words: string[]): string {
  const w = words.find(x => !ASSIGNMENT.test(x) && !RESERVED.has(x))
  return w === undefined ? '' : pyName(w)
}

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

const onlyThese = (by: Set<string> | null, allowed: Set<string>): boolean => by !== null && by.size > 0 && [...by].every(x => allowed.has(x))

function actsOnFound(words: string[], flat: Command[]): boolean {
  const args = words.slice(1)
  return (
    args.some(a => FIND_RUNS.has(a) || a === '-delete' || a.startsWith('-fprint') || a.startsWith('-fls')) ||
    flat.some(c => program(c.words) === 'xargs')
  )
}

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
      if (actsOnFound(words, flat) && !onlyThese(foundBy(words, flat), FIND_LISTERS) && findReads(words, there, files)) return true
      continue
    }
    if (c.words.some(w => hits(w, there, files))) return true
    if (!LISTERS.has(name) && words.slice(1).some(w => near(w, there, files, false))) return true
  }
  return files.some(f => unread.some(text => text.includes(pyName(f))))
}

function names(command: string, word: RegExp, cwd: string): boolean {
  const unread: string[] = []
  for (const [c] of walk(command, at(cwd), unread)) {
    if (c.targets.some(t => word.test(t))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (SEARCHERS.has(name) || (name === 'git' && words[1] === 'grep')) continue
    const code = SHELLS.has(name) || PYTHON.test(name) ? c.stdin : []
    const text = TEXT_PROGRAMS.has(name)
    if (c.words.some(w => !(text && hasSpace(w)) && word.test(w)) || code.some(b => word.test(b))) return true
  }
  return unread.some(t => word.test(t))
}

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
      if (actsOnFound(words, flat) && !onlyThese(foundBy(words, flat), READERS) && findReads(words, there, files)) return true
      continue
    }
    if (SHELLS.has(name) || name === 'eval') {
      const k = shellScript(args)
      if (k >= 0) args = args.filter((_, j) => j !== k)
    }
    const dirs = folders(files, true)
    if (dirs.has(there.path) || dirs.has(realpath(there.path))) return true
    const inHere = files.filter(f => parentOf(f) === there.path)
    if (args.some(w => word.test(w) || inHere.some(f => w.includes(pyName(f))))) return true
    if (args.some(w => hits(w, there, files) || near(w, there, files) || (!hasSpace(w) && pathWord.test(w)))) return true
  }
  return unread.some(t => word.test(t))
}

function writesSettings(command: string, cwd: string): boolean {
  for (const [c] of walk(command, at(cwd), null)) if (assignments(c.words).some(w => w.startsWith('AGENT_HUB_SETTINGS='))) return true
  return writes(command, cwd, protectedFiles('settings'), SETTINGS_WORD, SETTINGS_PATH)
}

function touchesApi(command: string, cwd: string): boolean {
  const secrets = [...protectedFiles('api', true), ...protectedFiles('apiToken', true), ...protectedFiles('mcpToken', true)]
  return names(command, API_WORD, cwd) || namesFile(command, secrets, cwd) || writes(command, cwd, protectedFiles('apiTokens'), STORE_WORD, STORE_PATH)
}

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

function jiraEnv(): string[] {
  try {
    return [resolve(envFile())]
  } catch (e) {
    LOG.warn('jira env unknown', { err: e })
    return []
  }
}

function namesEnv(text: string, whole: RegExp, inFolder: boolean): boolean {
  return whole.test(text) || (inFolder && (ENV_WORD.test(text) || text.includes('loadEnvFile')))
}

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
    if (words.some(w => hits(w, there, env) || (name === 'git' && w.includes(':') && hits(w.slice(w.indexOf(':') + 1), there, env)))) return true
    const inFolder = resolve(there.path) === parentOf(path)
    if (!TEXT_PROGRAMS.has(name) && [...words.slice(1), ...c.stdin].some(t => namesEnv(t, whole, inFolder))) return true
  }
  return false
}

function fileRefusal(tool: string, toolInput: unknown, field: string): string | null {
  const value = get(dictOr(toolInput), field)
  const raw = truthy(value) ? value : ''
  if (typeof raw !== 'string' || !raw) return null
  const path = pathExpanduser(raw)
  let real = path
  try {
    real = resolve(path)
  } catch (e) {
    if (!isOsError(e)) throw e
    LOG.debug('path unresolvable', { err: e })
  }
  const reads = !WRITERS.has(tool)
  const secrets = [...protectedFiles('api', reads), ...protectedFiles('apiToken', reads), ...protectedFiles('mcpToken', reads)]
  const hubFolder = parentName(path) === 'agent-hub'
  const name = pyName(path)
  if (secrets.includes(real) || (hubFolder && (name === 'api.sock' || name === 'api.token' || name === 'mcp.token'))) return API_REASON
  if (tool === 'Grep' && under(real, secrets)) return API_REASON
  if (WRITERS.has(tool) && (protectedFiles('apiTokens').includes(real) || (hubFolder && name === 'api-tokens.json'))) return API_REASON
  if (WRITERS.has(tool) && (protectedFiles('settings').includes(real) || (hubFolder && name === 'settings.json'))) return SETTINGS_REASON
  if (name === '.env' && jiraEnv().includes(real)) return JIRA_REASON
  return null
}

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
