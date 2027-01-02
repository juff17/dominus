export function serial(work: () => Promise<void>): () => Promise<void> {
  let now: Promise<void> | null = null
  let next: Promise<void> | null = null
  const go = (): Promise<void> => {
    if (!now) {
      now = work().finally(() => {
        now = null
      })
      return now
    }
    next ??= now.then(
      () => {},
      () => {},
    ).then(() => {
      next = null
      return go()
    })
    return next
  }
  return go
}
