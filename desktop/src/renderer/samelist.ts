import { useMemo, useRef } from 'preact/hooks'

function keepSame<T>(was: readonly T[], now: readonly T[], keyOf: (x: T) => string): readonly T[] {
  const before = new Map(was.map(x => [keyOf(x), x]))
  const list = now.map(x => {
    const old = before.get(keyOf(x))
    return old !== undefined && old !== x && JSON.stringify(old) === JSON.stringify(x) ? old : x
  })
  return list.length === was.length && list.every((x, i) => x === was[i]) ? was : list
}

export function useSameList<T>(now: readonly T[], keyOf: (x: T) => string): readonly T[] {
  const last = useRef(now)
  return useMemo(() => {
    last.current = keepSame(last.current, now, keyOf)
    return last.current
  }, [now])
}
