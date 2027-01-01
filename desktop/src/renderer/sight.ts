const page = globalThis.document as Document | undefined
const owed = new Set<() => void>()

const isHidden = (): boolean => page?.visibilityState === 'hidden'

export function onceSeen(run: () => void): void {
  if (isHidden()) owed.add(run)
  else run()
}

export function catchUp(): void {
  const runs = [...owed]
  owed.clear()
  for (const run of runs) {
    try {
      run()
    } catch (err) {
      reportError(err)
    }
  }
}

export function everySeen(run: () => void, ms: number): () => void {
  const timer = setInterval(() => onceSeen(run), ms)
  return () => {
    clearInterval(timer)
    owed.delete(run)
  }
}

page?.addEventListener('visibilitychange', () => {
  if (!isHidden()) catchUp()
})
