// Runs fn once calls stop coming for ms: a pane dragged to a new size
// resizes many times a second, and each call may ask tmux and git.
export function debounce(fn: () => void, ms: number): () => void {
  let timer: NodeJS.Timeout | undefined
  return () => {
    clearTimeout(timer)
    timer = setTimeout(fn, ms)
    timer.unref()
  }
}
