type Inflight = { start: () => () => void; idle: () => Promise<void> }

function inflight(): Inflight {
  let n = 0
  let waiting: (() => void)[] = []
  return {
    start: () => {
      n++
      let isOver = false
      return () => {
        if (isOver) return
        isOver = true
        if (--n) return
        for (const w of waiting) w()
        waiting = []
      }
    },
    idle: () => (n ? new Promise<void>(r => void waiting.push(r)) : Promise.resolve()),
  }
}

export type Requests = {
  begin: (isChange: boolean) => () => void
  refuseChanges: () => void
  areChangesRefused: () => boolean
  changesDone: () => Promise<void>
  idle: () => Promise<void>
}

export function openRequests(): Requests {
  const [changes, all] = [inflight(), inflight()]
  let isRefusing = false
  return {
    begin: isChange => {
      const ends = [all.start(), ...(isChange ? [changes.start()] : [])]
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
  }
}
