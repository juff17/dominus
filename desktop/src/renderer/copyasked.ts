export const copyAsked =
  (write: (text: string) => void, failed: (why: string) => void) =>
  (data: string): boolean => {
    const b64 = data.slice(data.indexOf(';') + 1)
    if (!b64 || b64 === '?') return true
    try {
      write(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))))
    } catch (err) {
      failed(`Couldn’t copy from the terminal: ${err instanceof Error ? err.message : String(err)}`)
    }
    return true
  }
