import { type FileHandle, open } from 'node:fs/promises'

export type Line = { at: number; text: string }

const FORWARD = 1 << 20
export const IN_BACKGROUND = 1 << 18
const FIRST_BACK = 1 << 18
const MOST_BACK = 1 << 21
const FIRST_ONE = 1 << 16
const LINE_END = 10

export async function withFile<T>(path: string, use: (file: FileHandle) => Promise<T>): Promise<T> {
  const file = await open(path, 'r')
  try {
    return await use(file)
  } finally {
    await file.close()
  }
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

export async function* linesFrom(file: FileHandle, from: number, to: number, piece = FORWARD): AsyncGenerator<{ lines: Line[]; end: number }> {
  if (to <= from) return
  let rest: Buffer[] = []
  let at = from
  for await (const chunk of file.createReadStream({ start: from, end: to - 1, highWaterMark: piece, autoClose: false })) {
    const data = chunk as Buffer
    const whole = data.lastIndexOf(LINE_END) + 1
    if (whole === 0) {
      rest.push(data)
      continue
    }
    const { lines, end } = split(Buffer.concat([...rest, data.subarray(0, whole)]), at)
    rest = [data.subarray(whole)]
    at += end
    yield { lines, end: at }
  }
}

export async function bytesAt(file: FileHandle, at: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.allocUnsafe(length), 0, length, at)
  return buffer.subarray(0, bytesRead)
}

export async function* linesBefore(file: FileHandle, to: number): AsyncGenerator<Line[]> {
  let rest: Buffer[] = []
  let end = to
  for (let size = FIRST_BACK; end > 0; size = Math.min(size * 2, MOST_BACK)) {
    const from = Math.max(0, end - size)
    // ast-grep-ignore: await-in-loop
    const data = await bytesAt(file, from, end - from)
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

export async function lineAt(file: FileHandle, at: number, size = FIRST_ONE): Promise<Line> {
  const data = await bytesAt(file, at, size)
  const end = data.indexOf(LINE_END)
  if (end >= 0) return { at, text: data.toString('utf8', 0, end) }
  return data.length < size ? { at, text: '' } : lineAt(file, at, size * 8)
}

export async function lineStart(file: FileHandle, from: number, size = FIRST_ONE): Promise<number> {
  if (from <= 0) return 0
  const data = await bytesAt(file, from - 1, size)
  const end = data.indexOf(LINE_END)
  if (end >= 0) return from + end
  return data.length < size ? from - 1 + data.length : lineStart(file, from, size * 8)
}
