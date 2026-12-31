import { closeSync, openSync, read, readSync } from 'node:fs'
import { promisify } from 'node:util'

const readFrom = promisify(read)

export type Line = { at: number; text: string }

const FORWARD = 1 << 20
export const IN_ONE_GO = 1 << 21
export const IN_BACKGROUND = 1 << 18
const FIRST_BACK = 1 << 18
const MOST_BACK = 1 << 21
const FIRST_ONE = 1 << 16
const LINE_END = 10

export async function withFile<T>(path: string, use: (file: number) => Promise<T> | T): Promise<T> {
  const file = openSync(path, 'r')
  try {
    return await use(file)
  } finally {
    closeSync(file)
  }
}

export function bytesNow(file: number, at: number, length: number): Buffer {
  const buffer = Buffer.allocUnsafe(length)
  return buffer.subarray(0, readSync(file, buffer, 0, length, at))
}

async function bytesSoon(file: number, at: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await readFrom(file, Buffer.allocUnsafe(length), 0, length, at)
  return buffer.subarray(0, bytesRead)
}

function split(data: Buffer, at: number): { lines: Line[]; end: number } {
  const lines: Line[] = []
  let start = 0
  for (let end = data.indexOf(LINE_END); end >= 0; end = data.indexOf(LINE_END, start)) {
    if (end > start) lines.push({ at: at + start, text: data.toString('utf8', start, end) })
    start = end + 1
  }
  return { lines, end: start }
}

export async function* linesFrom(file: number, from: number, to: number, piece = FORWARD): AsyncGenerator<{ lines: Line[]; end: number }> {
  if (to <= from) return
  if (to - from <= IN_ONE_GO) {
    const { lines, end } = split(bytesNow(file, from, to - from), from)
    if (end > 0) yield { lines, end: from + end }
    return
  }
  let rest: Buffer[] = []
  let done = from
  for (let at = from; at < to; ) {
    // ast-grep-ignore: await-in-loop
    const data = await bytesSoon(file, at, Math.min(piece, to - at))
    if (!data.length) return
    at += data.length
    const whole = data.lastIndexOf(LINE_END) + 1
    if (whole === 0) {
      rest.push(data)
      continue
    }
    const { lines, end } = split(Buffer.concat([...rest, data.subarray(0, whole)]), done)
    rest = [data.subarray(whole)]
    done += end
    yield { lines, end: done }
  }
}

export async function* linesBefore(file: number, to: number): AsyncGenerator<Line[]> {
  let rest: Buffer[] = []
  let end = to
  for (let size = FIRST_BACK; end > 0; size = Math.min(size * 2, MOST_BACK)) {
    const from = Math.max(0, end - size)
    // ast-grep-ignore: await-in-loop
    const data = to - from <= IN_ONE_GO ? bytesNow(file, from, end - from) : await bytesSoon(file, from, end - from)
    const first = from === 0 ? 0 : data.indexOf(LINE_END) + 1
    end = from
    if (from > 0 && first === 0) {
      rest.unshift(data)
      continue
    }
    yield split(Buffer.concat([data.subarray(first), ...rest]), from + first).lines
    rest = [data.subarray(0, first)]
  }
}

export async function lineAt(file: number, at: number, size = FIRST_ONE): Promise<Line> {
  const data = await bytesSoon(file, at, size)
  const end = data.indexOf(LINE_END)
  if (end >= 0) return { at, text: data.toString('utf8', 0, end) }
  return data.length < size ? { at, text: '' } : lineAt(file, at, size * 8)
}

export async function lineStart(file: number, from: number, size = FIRST_ONE): Promise<number> {
  if (from <= 0) return 0
  const data = size > FIRST_ONE ? await bytesSoon(file, from - 1, size) : bytesNow(file, from - 1, size)
  const end = data.indexOf(LINE_END)
  if (end >= 0) return from + end
  return data.length < size ? from - 1 + data.length : lineStart(file, from, size * 8)
}
