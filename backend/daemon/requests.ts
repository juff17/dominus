type Inflight = { start: (name: string) => () => void; idle: () => Promise<void>; names: () => string[] }

function inflight(): Inflight {
  const names = new Map<number, string>()
  let last = 0
  let waiting: (() => void)[] = []
  return {
    start: name => {
      const id = ++last
      names.set(id, name)
      return () => {
        if (!names.delete(id)) return
        if (names.size) return
        for (const w of waiting) w()
        waiting = []
      }
    },
    idle: () => (names.size ? new Promise<void>(r => void waiting.push(r)) : Promise.resolve()),
    names: () => [...names.values()],
  }
}

export type Requests = {
  begin: (name: string, isChange: boolean) => () => void
  refuseChanges: () => void
  areChangesRefused: () => boolean
  changesDone: () => Promise<void>
  idle: () => Promise<void>
  changes: () => string[]
}

export function openRequests(): Requests {
  const [changes, all] = [inflight(), inflight()]
  let isRefusing = false
  return {
    begin: (name, isChange) => {
      const ends = [all.start(name), ...(isChange ? [changes.start(name)] : [])]
      return () => {
        for (const end of ends) end()
      }
    },
    refuseChanges: () => {
      isRefusing = true
    },
    areChangesRefused: () => isRefusing,
    changesDone: changes.idle,
    idle: all.idle,
    changes: changes.names,
  }
}
