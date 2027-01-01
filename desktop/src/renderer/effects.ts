import type { RefObject } from 'preact'
import { useSyncExternalStore } from 'preact/compat'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

type Undo = () => void

export function useSync(connect: () => Undo | null, deps: readonly unknown[]): void {
  useEffect(() => connect() ?? undefined, [...deps])
}

export function useDom<E extends Element>(ref: RefObject<E | null>, write: (el: E) => Undo | void, deps: readonly unknown[]): void {
  useLayoutEffect(() => (ref.current ? write(ref.current) : undefined), [...deps])
}

export function useAdjust(adjust: () => void, deps: readonly unknown[], { isAtStart = false } = {}): void {
  const [was, setWas] = useState<readonly unknown[] | null>(isAtStart ? null : deps)
  if (was && was.length === deps.length && was.every((x, i) => Object.is(x, deps[i]))) return
  setWas(deps)
  adjust()
}

export function useRetry(isUp: boolean, hasFailed: boolean, again: () => void): void {
  useAdjust(() => {
    if (isUp && hasFailed) again()
  }, [isUp])
}

export function useWhileShown<A extends unknown[]>(run: (...a: A) => void, onceGone?: (...a: A) => void): (...a: A) => void {
  const isShown = useRef(true)
  useSync(
    () => () => {
      isShown.current = false
    },
    [],
  )
  return (...a) => {
    if (isShown.current) run(...a)
    else onceGone?.(...a)
  }
}

export function useSteady<A extends unknown[], R>(run: (...a: A) => R): (...a: A) => R {
  const latest = useRef(run)
  latest.current = run
  return useRef((...a: A): R => latest.current(...a)).current
}

type Answer<T> = { data: T | null; confirmed: () => Promise<T | null> }
export function useFill<T>({ data, confirmed }: Answer<T>, fill: (from: T) => void): void {
  const filled = useRef<T | null>(null)
  const fillFrom = useWhileShown((from: T | null) => {
    if (from === null || from === filled.current) return
    filled.current = from
    fill(from)
  })
  useAdjust(
    () => {
      if (!filled.current) fillFrom(data)
    },
    [data],
    { isAtStart: true },
  )
  useSync(() => {
    void confirmed().then(fillFrom)
    return null
  }, [])
}

export type Changes = { tell: () => void; listen: (l: () => void) => Undo; useChanges: () => void }
export function changes(): Changes {
  let version = 0
  const listeners = new Set<() => void>()
  const subscribe = (l: () => void): Undo => {
    listeners.add(l)
    return () => void listeners.delete(l)
  }
  const now = () => version
  return {
    tell: () => {
      version++
      for (const l of listeners) l()
    },
    listen: subscribe,
    useChanges: () => void useSyncExternalStore(subscribe, now),
  }
}
