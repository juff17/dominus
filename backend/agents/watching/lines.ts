export const Hit = { Match: 'match', Error: 'error' } as const
export type Hit = (typeof Hit)[keyof typeof Hit]
const LONGEST_LINE = 1 << 20

export const Breaks = { Any: 'any', Newline: 'newline' } as const
export type Breaks = (typeof Breaks)[keyof typeof Breaks]
export class Lines {
  private buf = ''
  private isAfterCr = false
  private readonly decoder = new TextDecoder('utf-8')
  private readonly onLine: (line: string) => void
  private readonly breaks: Breaks
  constructor(onLine: (line: string) => void, breaks: Breaks = Breaks.Any) {
    this.onLine = onLine
    this.breaks = breaks
  }
  push(chunk: Uint8Array): void {
    this.take(this.decoder.decode(chunk, { stream: true }))
  }
  end(): void {
    this.take(this.decoder.decode())
    if (this.buf) this.give()
  }
  private keep(text: string): void {
    if (this.buf.length < LONGEST_LINE) this.buf += text.slice(0, LONGEST_LINE - this.buf.length)
  }
  private give(): void {
    const line = this.buf
    this.buf = ''
    this.onLine(this.breaks === Breaks.Any ? line : line.replace(/\r$/, '').replaceAll('\r', ' '))
  }
  private take(text: string): void {
    if (!text) return
    let from = this.isAfterCr && text[0] === '\n' ? 1 : 0
    this.isAfterCr = false
    const ends = this.breaks === Breaks.Any ? /[\r\n]/g : /\n/g
    ends.lastIndex = from
    for (let m = ends.exec(text); m; m = ends.exec(text)) {
      this.keep(text.slice(from, m.index))
      this.give()
      from = m.index + 1
      if (m[0] !== '\r') continue
      if (from === text.length) this.isAfterCr = true
      else if (text[from] === '\n') ends.lastIndex = ++from
    }
    this.keep(text.slice(from))
  }
}
