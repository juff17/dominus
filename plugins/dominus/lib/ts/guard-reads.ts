import { walk } from './guard-commands.ts'
import { at } from './guard-words.ts'

const READS = new Set([
  'cat', 'head', 'tail', 'nl', 'wc', 'ls', 'cut', 'tr', 'echo', 'true', 'diff', 'cd', 'pwd', 'stat', 'basename', 'dirname',
  'grep', 'egrep', 'fgrep', 'rg', 'sed', 'git',
])
const GIT_READS = new Set(['show', 'log', 'diff', 'grep', 'status', 'blame', 'ls-files', 'ls-tree', 'cat-file', 'rev-parse'])
const GIT_RUNS_OR_WRITES = /^(?:-[A-Za-z0-9]*O|--(?:ou|op|ext|te))/
const RG_RUNS = /^--(?:pre|hostname-bin)(?:=|$)/
const LINE_RANGES = /^\d+(?:,\d+)?p(?:; *\d+(?:,\d+)?p)*$/
const QUIET = /(?<!\S)(?:2>&1|[12&]?>{1,2} ?\/dev\/null)(?=[\s;|&]|$)/g
const LITERAL = /\\.|'[^']*'|"(?:[^"\\$`]|\\.)*"/gs
const SPECIAL = /[`$(){}<>#"']/

function onlyLooks([name, ...args]: string[]): boolean {
  if (!READS.has(name)) return false
  if (name === 'rg') return !args.some(a => RG_RUNS.test(a))
  if (name === 'sed') return args[0] === '-n' && LINE_RANGES.test(args[1] ?? '') && !args.slice(2).some(a => a.startsWith('-'))
  if (name !== 'git') return true
  const rest = args[0] === '-C' ? args.slice(2) : args
  return GIT_READS.has(rest[0] ?? '') && !rest.some(a => GIT_RUNS_OR_WRITES.test(a))
}

export function onlyReads(command: string, cwd: string): boolean {
  const text = command.replace(QUIET, ' ')
  if (SPECIAL.test(text.replace(LITERAL, 'Q'))) return false
  const unread: string[] = []
  return walk(text, at(cwd), unread).every(([c]) => onlyLooks(c.words)) && !unread.length
}
