import type { Command } from './bash.ts'
import { fnmatchcase, iglob } from './fnmatch.ts'
import { hits, pathOf } from './guard-paths.ts'
import { type At, ASSIGNMENT, LOG, RESERVED, unwrap } from './guard-words.ts'
import { hasCode, pyName, realpath } from './pypath.ts'

const FIND_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-okdir', '-print', '-print0', '-printf', '-ls', '-delete'])
const SEARCH_VALUE = new Set([
  '-e', '-f', '-A', '-B', '-C', '-m', '-d', '-D', '--regexp', '--file', '--glob', '--type', '--type-not', '--include',
  '--exclude', '--exclude-dir', '--max-count', '--context', '--after-context', '--before-context', '--max-depth',
])
const RG_VALUE = new Set([...SEARCH_VALUE, '-g', '-t', '-T', '-j', '-M', '-r', '--replace'])
const FIND_RUNS = new Set(['-exec', '-execdir', '-ok', '-okdir'])

const FIND_VALUED = new Map<string, number>([
  ...[
    '-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename', '-regex', '-iregex', '-lname', '-ilname',
    '-printf', '-fprint', '-fprint0', '-fls', '-anewer', '-cnewer', '-newer', '-user', '-group', '-uid', '-gid',
    '-perm', '-size', '-type', '-xtype', '-links', '-inum', '-samefile', '-maxdepth', '-mindepth', '-mtime',
    '-mmin', '-atime', '-amin', '-ctime', '-cmin', '-used', '-context', '-fstype', '-regextype', '-files0-from',
  ].map(k => [k, 1] as [string, number]),
  ['-fprintf', 2],
])
export function under(root: string | null | undefined, files: string[]): boolean {
  if (!root) return false
  const base = `${root.replace(/\/+$/, '')}/`
  return files.some(f => f === root || f.startsWith(base))
}

export function searched(words: string[]): [string[], boolean] {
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

export function searchReads(words: string[], cwd: At, files: string[]): boolean {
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

const MOST_ROOTS = 200

function namedLike(path: string, files: string[]): string[] {
  const parts = path.split('/')
  const folders = new Set(files.flatMap(f => f.split('/').map((_, i, all) => all.slice(0, i + 1).join('/'))))
  return [...folders].filter(d => {
    const seg = d.split('/')
    return seg.length === parts.length && seg.every((x, i) => fnmatchcase(x, parts[i] ?? ''))
  })
}

function rootsOf(start: string, cwd: At, files: string[]): (string | null)[] {
  const path = pathOf(start, cwd)
  if (!path || !/[*?[]/.test(path)) return [path]
  const found: string[] = namedLike(path, files)
  try {
    for (const m of iglob(path, true)) if (found.push(m) >= MOST_ROOTS) break
  } catch (e) {
    if (!hasCode(e)) throw e
    LOG.debug('glob unreadable', { err: e })
  }
  return found.length ? found : [path]
}

export function findReads(words: string[], cwd: At, files: string[]): boolean {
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
  const roots: (string | null)[] = starts.length ? starts.flatMap(a => rootsOf(a, cwd, files)) : [cwd.path]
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

export function findLists(words: string[]): string[] {
  const out: string[] = []
  for (let j = 1; j < words.length - 1; j++) if (words[j] === '-files0-from') out.push(words[j + 1])
  return out
}

export function duLists(words: string[]): string[] {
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

export function foundBy(words: string[], flat: Command[]): Set<string> | null {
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

export const onlyThese = (by: Set<string> | null, allowed: Set<string>): boolean => by !== null && by.size > 0 && [...by].every(x => allowed.has(x))

export function actsOnFound(words: string[], flat: Command[]): boolean {
  const args = words.slice(1)
  return (
    args.some(a => FIND_RUNS.has(a) || a === '-delete' || a.startsWith('-fprint') || a.startsWith('-fls')) ||
    flat.some(c => program(c.words) === 'xargs')
  )
}
