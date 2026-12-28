import { type Command, LexError, Lexer } from './bash.ts'
import { expandVars, pathOf } from './guard-paths.ts'
import { type At, ASSIGNMENT, LOG, RESERVED, SHELLS, at, isOption, runsFrom, unwrap } from './guard-words.ts'
import { expanduser, pyName } from './pypath.ts'

const STDIN_NAMES = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])
export const TEXT_PROGRAMS = new Set([
  'echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'git', 'gh', 'glab', 'cat', 'less', 'more', 'head',
  'tail', 'jq', 'man', 'which', 'type', 'wc', 'tee',
])
const DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
const MAX_DEPTH = 8
let deep = false
export function wentTooDeep(): boolean {
  const was = deep
  deep = false
  return was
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
        if (e.message === 'nested too deep') deep = true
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

const programOf = (word: string): string => (word === '.' ? word : pyName(word))

function inner(c: Command): string[] {
  let words = unwrap(c.words)
  if (!words.length) return []
  let name = programOf(words[0])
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
  if (name === 'source' || name === '.') {
    const script = args[0] === '--' ? args[1] : args[0]
    return script !== undefined && STDIN_NAMES.has(script) ? [...c.stdin] : []
  }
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

export function shellScript(args: string[]): number {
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

const folderAt = (word: string, cwd: At): At => at(pathOf(/^\w/.test(word) ? `./${word}` : word, cwd) || cwd.path, cwd)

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
      if ((o === '-C' || o === '--chdir') && j + 1 < words.length) return folderAt(words[j + 1], cwd)
      if (o.startsWith('--chdir=')) return folderAt(o.slice(o.indexOf('=') + 1), cwd)
      if (o.startsWith('-C') && o.length > 2) return folderAt(o.slice(2), cwd)
      if (!o.startsWith('-') && !ASSIGNMENT.test(o)) break
    }
    break
  }
  return cwd
}

export function assignments(words: string[]): string[] {
  const out: string[] = []
  let k = 0
  while (k < words.length && RESERVED.has(words[k])) k += 1
  while (k < words.length && ASSIGNMENT.test(words[k])) {
    out.push(words[k])
    k += 1
  }
  if (k < words.length && (DECLARES.has(pyName(words[k])) || pyName(words[k]) === 'env')) {
    for (const w of words.slice(k + 1)) if (ASSIGNMENT.test(w)) out.push(w)
  }
  return out
}

export function walk(command: string, start: At, unread: string[] | null, depth = 0): [Command, At][] {
  const [cmds, rest] = commands(command)
  if (rest && unread !== null) unread.push(rest)
  let cwd = start
  const out: [Command, At][] = []
  for (const c of cmds) {
    const there = chdirOf(c.words, cwd)
    out.push([c, there])
    if (depth < MAX_DEPTH) {
      for (const text of inner(c)) for (const x of walk(text, there, unread, depth + 1)) out.push(x)
    } else {
      const texts = inner(c)
      if (texts.length) deep = true
      if (unread !== null) for (const text of texts) unread.push(text)
    }
    const words = unwrap(c.words)
    if (!words.length || DECLARES.has(pyName(words[0]))) {
      const env = new Map(cwd.env)
      const known = words.length ? cwd.env : env
      for (const a of assignments(c.words)) {
        const eq = a.indexOf('=')
        const added = a[eq - 1] === '+'
        const name = a.slice(0, added ? eq - 1 : eq).split('[')[0]
        const before = added ? (env.get(name) ?? process.env[name] ?? '') : ''
        env.set(name, before + expandVars(a.slice(eq + 1), known))
      }
      cwd = { path: cwd.path, env }
    } else if (words[0] === 'cd' || words[0] === 'pushd') {
      const arg = words.slice(1).find(a => !a.startsWith('-'))
      cwd = folderAt(arg || expanduser('~'), cwd)
    }
  }
  return out
}
