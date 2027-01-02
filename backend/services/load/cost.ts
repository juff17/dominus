import { createHash } from 'node:crypto'
import { rec } from '../../core/json.ts'

export type Cost = { cores: number; memory: number }
type Seen = [heavy: number, runs: number, cores: number, memory: number]
type Guess = { isHeavy: boolean; chance: number; cost: Cost }

const FADE = 0.8
const DOUBT = 4
const START_CHANCE = 0.1
const HEAVY_CHANCE = 0.3
const MOST_KEPT = 20_000
const MOST_PARTS = 25
const MOST_WORDS = 40
const MOST_READ = 200_000
const MOST_TEXT = 4000
const UNKNOWN: Cost = { cores: 0, memory: 0 }

const HEREDOC = /(?<!<)<<-?[ \t]{0,9}['"]?([A-Za-z_]\w{0,99})/
const WORKTREE = /\/\S*\/\.claude\/worktrees\/[^/\s]+\/?/g
const TEMPORARY = /(?:\/tmp|\/var\/tmp|\/dev\/shm)\/\S*/g
const HEX = /\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/g
const DIGITS = /\d+/g
const QUOTES = /["']/g
const REDIRECT = /^[#&]?[<>]/
const ASSIGNS = /^[A-Za-z_]\w*=/
const INNER = /(?:^|\s)(?:\/[\w./-]{1,60}\/)?(?:ba|z|da|k)?sh\s+(?:-[a-z]*o\s+\w+\s+|--?[a-z]+\s+){0,3}-[a-z]*c\s+(["'])([\s\S]*)\1[^"']*$/
const WRAPPERS = new Map<string, readonly string[]>([
  ...['!', '{', 'command', 'do', 'elif', 'else', 'exec', 'if', 'nohup', 'setsid', 'then', 'until', 'while', 'xvfb-run'].map(w => [w, []] as const),
  ['env', ['-u', '-C']], ['nice', ['-n']], ['stdbuf', ['-i', '-o', '-e']], ['sudo', ['-u', '-g', '--user', '--group']], ['time', ['-f', '-o']], ['timeout', ['-k', '-s', '--kill-after', '--signal']],
])
const LIGHT = new Set(['.', '[', '[[', 'break', 'case', 'cat', 'cd', 'continue', 'done', 'echo', 'esac', 'exit', 'export', 'false', 'fi', 'for', 'grep', 'head', 'kill', 'local', 'ls', 'mkdir', 'printf', 'pwd', 'read', 'return', 'set', 'sleep', 'sort', 'source', 'tail', 'tee', 'test', 'trap', 'true', 'uniq', 'unset', 'wait', 'wc', '}'])
const LOOKS_UP = /^-[vV]$/
const CONTINUED = /\\\n/g

function withoutHeredocs(text: string): string {
  const lines = text.split('\n')
  const lastAt = new Map(lines.map((l, i) => [l.trim(), i]))
  const kept: string[] = []
  let end = ''
  for (const [i, line] of lines.entries()) {
    if (end) {
      if (line.trim() === end) end = ''
      continue
    }
    kept.push(line)
    const word = HEREDOC.exec(line)?.[1] ?? ''
    if ((lastAt.get(word) ?? -1) > i) end = word
  }
  return kept.join('\n')
}

type Part = { text: string; isRest: boolean }

function partsOf(command: string): Part[] {
  const parts: Part[] = []
  let part = ''
  let isRest = false
  let quote = ''
  const text = withoutHeredocs(command.slice(0, MOST_READ)).slice(0, MOST_TEXT).replace(CONTINUED, ' ')
  for (const [i, c] of text.split('').entries()) {
    const isRedirect = c === '&' && ('<>'.includes(text[i - 1] ?? ' ') || text[i + 1] === '>')
    if (!quote && !isRedirect && ';|&\n()'.includes(c)) {
      parts.push({ text: part, isRest })
      part = ''
      isRest = c === ')'
      continue
    }
    if (quote === c) quote = ''
    else if (!quote && (c === '"' || c === "'")) quote = c
    part += c
  }
  return [...parts, { text: part, isRest }].filter(p => p.text.trim()).slice(0, MOST_PARTS)
}

function unwrapped(all: readonly string[]): string[] {
  let words = [...all]
  while (words.length) {
    const name = words[0].slice(words[0].lastIndexOf('/') + 1)
    const takesValue = WRAPPERS.get(name)
    if ((!takesValue && !ASSIGNS.test(words[0])) || (name === 'command' && LOOKS_UP.test(words[1] ?? ''))) break
    words = words.slice(1)
    while (takesValue && words[0]?.startsWith('-')) words = words.slice(takesValue.includes(words[0]) ? 2 : 1)
    if (name === 'timeout') words = words.slice(1)
  }
  return words
}

function wordsOf(part: string): string[] {
  const words = part.replace(WORKTREE, '').replace(TEMPORARY, 'TMP').replace(HEX, '#').replace(DIGITS, '#').replace(QUOTES, '').split(/\s+/).filter(w => w && !REDIRECT.test(w)).slice(0, MOST_WORDS)
  return unwrapped(words)
}

function opened({ text, isRest }: Part): string[] {
  const inner = isRest ? null : INNER.exec(text)
  return inner && !wordsOf(text.slice(0, inner.index)).length ? partsOf(inner[2]).map(p => p.text) : [text]
}

function commandsIn(text: string): string[][] {
  const all = partsOf(text).flatMap(opened).slice(0, MOST_PARTS).map(wordsOf).filter(w => w.length)
  const telling = all.filter(w => !LIGHT.has(w[0]))
  return telling.length ? telling : all
}

const keyOf = (...names: (string | number)[]): string => createHash('sha256').update(names.join('\0')).digest('base64url').slice(0, 12)

const repoOf = (cwd: string): string => cwd.replace(/\/\.claude\/worktrees\/[^/]+.*/, '')

function keysOf(words: readonly string[], repo: string): string[] {
  const plain = words.filter(w => !w.startsWith('-'))
  const levels = [words.slice(0, 1), words.slice(0, 2), words.slice(0, 3), plain.slice(0, 3), words]
  return levels.flatMap((l, i) => [keyOf(i, l.join(' ')), keyOf(repo, i, l.join(' '))])
}

const isSeen = (v: unknown): v is Seen => Array.isArray(v) && v.length === 4 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)

export type CostBook = {
  guess: (command: string, cwd: string) => Guess
  learn: (command: string, cwd: string, isHeavy: boolean, cost: Cost) => void
  saved: () => Record<string, Seen>
}

export function costBook(kept: unknown = {}): CostBook {
  const seen = new Map(Object.entries(rec(kept)).filter((e): e is [string, Seen] => isSeen(e[1])))

  function guessPart(keys: readonly string[]): Guess {
    let chance = START_CHANCE
    let cost = UNKNOWN
    for (const k of keys) {
      const s = seen.get(k)
      if (!s) continue
      chance = (s[0] + DOUBT * chance) / (s[1] + DOUBT)
      if (s[2] || s[3]) cost = { cores: s[2], memory: s[3] }
    }
    return { isHeavy: chance >= HEAVY_CHANCE, chance, cost }
  }

  function add(key: string, isHeavy: boolean, cost: Cost): void {
    const [heavy, runs, cores, memory] = seen.get(key) ?? [0, 0, 0, 0]
    seen.delete(key)
    const mixed = (was: number, now: number): number => (was ? (was + now) / 2 : now)
    seen.set(key, [heavy * FADE + (isHeavy ? 1 : 0), runs * FADE + 1, isHeavy ? mixed(cores, cost.cores) : cores, isHeavy ? Math.max(cost.memory, mixed(memory, cost.memory)) : memory])
  }

  const partKeys = (command: string, cwd: string): string[][] => commandsIn(command).map(words => keysOf(words, repoOf(cwd)))
  const likeliest = <T extends { guess: Guess }>(all: readonly T[]): T | undefined => all.reduce<T | undefined>((a, b) => (a && a.guess.chance > b.guess.chance ? a : b), undefined)
  const guessed = (command: string, cwd: string) => partKeys(command, cwd).map(keys => ({ keys, guess: guessPart(keys) }))

  return {
    guess: (command, cwd) => likeliest(guessed(command, cwd))?.guess ?? { isHeavy: false, chance: START_CHANCE, cost: UNKNOWN },
    learn: (command, cwd, isHeavy, cost) => {
      const parts = guessed(command, cwd)
      const blamed = isHeavy ? [likeliest(parts)].filter(p => p !== undefined) : parts
      for (const k of new Set(blamed.flatMap(p => p.keys))) add(k, isHeavy, cost)
      for (const k of seen.keys()) {
        if (seen.size <= MOST_KEPT) break
        seen.delete(k)
      }
    },
    saved: () => Object.fromEntries(seen),
  }
}
