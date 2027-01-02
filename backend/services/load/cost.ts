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
const REDIRECT = /^#?[<>]/
const ASSIGNS = /^[A-Za-z_]\w*=/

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

function partsOf(command: string): string[] {
  const parts: string[] = []
  let part = ''
  let quote = ''
  for (const c of withoutHeredocs(command.slice(0, MOST_READ)).slice(0, MOST_TEXT)) {
    if (!quote && ';|&\n()'.includes(c)) {
      parts.push(part)
      part = ''
      continue
    }
    if (quote === c) quote = ''
    else if (!quote && (c === '"' || c === "'")) quote = c
    part += c
  }
  return [...parts, part].filter(p => p.trim()).slice(0, MOST_PARTS)
}

function wordsOf(part: string): string[] {
  const words = part.replace(WORKTREE, '').replace(TEMPORARY, 'TMP').replace(HEX, '#').replace(DIGITS, '#').replace(QUOTES, '').split(/\s+/).filter(w => w && !REDIRECT.test(w)).slice(0, MOST_WORDS)
  const first = words.findIndex(w => !ASSIGNS.test(w))
  return first < 0 ? [] : words.slice(first)
}

const keyOf = (...names: (string | number)[]): string => createHash('sha256').update(names.join('\0')).digest('base64url').slice(0, 12)

const repoOf = (cwd: string): string => cwd.replace(/\/\.claude\/worktrees\/[^/]+.*/, '')

function keysOf(part: string, repo: string): string[] {
  const words = wordsOf(part)
  if (!words.length) return []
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

  const partKeys = (command: string, cwd: string): string[][] => partsOf(command).map(p => keysOf(p, repoOf(cwd))).filter(k => k.length)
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
