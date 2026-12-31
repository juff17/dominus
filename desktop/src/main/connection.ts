export const DOWN_MS = 30_000
export const STEADY_MS = 60_000
export const MOST_DROPS = 4

type World = { showDown: () => void; settled: () => void }
export type Connection = { isUp: () => boolean; isSteady: () => boolean; up: () => void; dropped: () => void; refused: () => void; stop: () => void }

export function watchConnection({ showDown, settled }: World): Connection {
  let isUp = false
  let drops = 0
  let down: NodeJS.Timeout | undefined
  let steady: NodeJS.Timeout | undefined

  function clear(): void {
    clearTimeout(down)
    clearTimeout(steady)
    down = undefined
  }

  return {
    isUp: () => isUp,
    isSteady: () => isUp && drops < MOST_DROPS,
    up: () => {
      clear()
      isUp = true
      steady = setTimeout(() => {
        drops = 0
        settled()
      }, STEADY_MS)
    },
    dropped: () => {
      clearTimeout(steady)
      if (isUp && ++drops === MOST_DROPS) showDown()
      isUp = false
      down ??= setTimeout(() => {
        down = undefined
        showDown()
      }, DOWN_MS)
    },
    refused: () => {
      clear()
      isUp = false
    },
    stop: clear,
  }
}
