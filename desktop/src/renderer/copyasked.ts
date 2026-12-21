const QUERY = '?'
const CLEAR = '!'

export const copyAsked =
  (write: (text: string) => void, failed: (why: string) => void) =>
  (data: string): boolean => {
    const b64 = data.slice(data.indexOf(';') + 1)
    if (!b64 || b64 === QUERY || b64 === CLEAR) return true
    try {
      write(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))))
    } catch (err) {
      failed(`Couldn’t copy: the terminal sent text that can’t be read (${err instanceof Error ? err.name : String(err)})`)
    }
    return true
  }
