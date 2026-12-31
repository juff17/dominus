import { type ChangeMessage, type Stamp, type State, applied } from './changes.ts'

export type Whole<S extends State> = S & Partial<Stamp> & { reads?: readonly string[] }
export type Stale = readonly string[] | 'all'

type World<S extends State> = {
  askWhole: () => Promise<Whole<S> | null>
  onState: (state: S, stale: Stale) => void
  onMismatch: (what: { seq: number; parts: readonly string[] }) => void
}

export type Follower<S extends State> = {
  whole: (state: Whole<S>) => void
  changes: (message: ChangeMessage) => void
  ask: () => Promise<void>
  check: () => Promise<void>
  held: () => (Stamp & { state: S }) | null
}

const MOST_WAITING = 1000

function plain<S extends State>(given: Whole<S>): S {
  const state: S & Partial<Stamp> & { reads?: unknown; revs?: unknown } = { ...given }
  delete state.run
  delete state.seq
  delete state.reads
  delete state.revs
  return state
}

const differing = (a: State, b: State): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]))

export function followState<S extends State>({ askWhole, onState, onMismatch }: World<S>): Follower<S> {
  let held: (Stamp & { state: S }) | null = null
  let waiting: ChangeMessage[] = []
  let asking: Promise<void> | null = null
  let asked = 0
  let toCompare: Whole<S> | null = null

  const hold = (stamp: Stamp, state: S, stale: Stale) => {
    held = { run: stamp.run, seq: stamp.seq, state }
    onState(state, stale)
    if (toCompare) compare(toCompare)
  }

  function compare(given: Whole<S>): void {
    toCompare = given.run === held?.run && (given.seq ?? 0) > (held?.seq ?? 0) ? given : null
    if (!held || given.run !== held.run || given.seq !== held.seq) return
    const state = plain(given)
    const parts = differing(held.state, state)
    if (!parts.length) return
    onMismatch({ seq: held.seq, parts })
    hold(held, state, 'all')
  }

  function take(message: ChangeMessage): boolean {
    if (!held || message.run !== held.run || message.seq > held.seq + 1) return false
    if (message.seq <= held.seq) return true
    const next = applied(held.state, message)
    if (!next) {
      onMismatch({ seq: message.seq, parts: Object.keys(message.lists) })
      return false
    }
    hold(message, next, message.reads)
    return true
  }

  function takeWaiting(): void {
    const { run } = held ?? {}
    const left = waiting.filter(m => m.run === run).sort((a, b) => a.seq - b.seq)
    waiting = []
    const missed = left.filter(m => held && m.seq <= held.seq).flatMap(m => m.reads)
    if (held && missed.length) onState(held.state, missed)
    for (const [i, m] of left.entries()) {
      if (take(m)) continue
      waiting = left.slice(i)
      void ask()
      return
    }
  }

  function whole(given: Whole<S>): void {
    const { run, seq, reads } = given
    if (run === undefined || seq === undefined) return
    asked++
    asking = null
    if (held?.run === run && seq === held.seq) compare(given)
    else if (held?.run !== run || seq > held.seq) {
      const isNext = held?.run === run && seq === held.seq + 1 && reads !== undefined
      hold({ run, seq }, plain(given), held === null ? [] : isNext ? reads : 'all')
    }
    takeWaiting()
  }

  function ask(): Promise<void> {
    if (asking) return asking
    const mine = ++asked
    asking = askWhole().then(state => {
      if (mine !== asked) return
      asking = null
      if (state) whole(state)
    })
    return asking
  }

  return {
    whole,
    ask,
    check: async () => {
      const given = await askWhole()
      if (given) compare(given)
    },
    held: () => held,
    changes: message => {
      if (take(message)) return
      if (waiting.length < MOST_WAITING) waiting.push(message)
      void ask()
    },
  }
}
