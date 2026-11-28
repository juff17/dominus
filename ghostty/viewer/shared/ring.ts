// Stepping round a fixed list of choices, as a key that cycles a value does
// (Todo's category, type and model, Logs' level and env). A value that isn't
// in the ring steps to its first going forward and its last going back.
export function around<T>(ring: readonly T[], at: T, by: number): T {
  const n = ring.length
  const i = ring.indexOf(at)
  const from = i >= 0 ? i : by > 0 ? -1 : n
  return ring[(((from + by) % n) + n) % n]
}
