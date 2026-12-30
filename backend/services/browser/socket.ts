import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Logger } from '../../core/log.ts'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MOST_BYTES = 256 << 20
export const Op = { Continued: 0, Text: 1, Binary: 2, Close: 8, Ping: 9, Pong: 10 } as const

export type Socket = { send: (text: string) => void; close: () => void; listen: (onText: (text: string) => void, onClose: () => void) => void }

export function frameOf(op: number, payload: Buffer): Buffer {
  const length = payload.length
  const head = Buffer.alloc(length < 126 ? 2 : length < 65_536 ? 4 : 10)
  head[0] = 0x80 | op
  if (length < 126) head[1] = length
  else if (length < 65_536) {
    head[1] = 126
    head.writeUInt16BE(length, 2)
  } else {
    head[1] = 127
    head.writeBigUInt64BE(BigInt(length), 2)
  }
  return Buffer.concat([head, payload])
}

type Read = { op: number; isLast: boolean; payload: Buffer }

export function frameReader(onFrame: (f: Read) => void, onBad: () => void): (chunk: Buffer) => void {
  let parts: Buffer[] = []
  let size = 0
  let need = 2
  let isBad = false
  return chunk => {
    if (isBad) return
    parts.push(chunk)
    size += chunk.length
    while (size >= need) {
      const all = parts.length === 1 ? parts[0] : Buffer.concat(parts)
      parts = [all]
      const short = all[1] & 0x7f
      const extra = short === 126 ? 2 : short === 127 ? 8 : 0
      const head = 2 + extra + 4
      if (!(all[1] & 0x80)) {
        isBad = true
        return onBad()
      }
      if (size < head) {
        need = head
        return
      }
      const length = short === 126 ? all.readUInt16BE(2) : short === 127 ? Number(all.readBigUInt64BE(2)) : short
      if (length > MOST_BYTES) {
        isBad = true
        return onBad()
      }
      if (size < head + length) {
        need = head + length
        return
      }
      const mask = all.subarray(head - 4, head)
      const payload = Buffer.from(all.subarray(head, head + length))
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
      const rest = all.subarray(head + length)
      parts = [rest]
      size = rest.length
      need = 2
      onFrame({ op: all[0] & 0x0f, isLast: Boolean(all[0] & 0x80), payload })
    }
  }
}

export function accept(req: IncomingMessage, stream: Duplex, first: Buffer, log: Logger): Socket | null {
  const key = req.headers['sec-websocket-key']
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || typeof key !== 'string') return null
  const answer = createHash('sha1').update(`${key}${GUID}`).digest('base64')
  stream.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${answer}\r\n\r\n`)
  let isClosed = false
  let onText: (text: string) => void = () => {}
  let onClose: () => void = () => {}
  let pieces: Buffer[] = []
  let size = 0
  const closed = () => {
    if (isClosed) return
    isClosed = true
    stream.destroy()
    onClose()
  }
  const write = (op: number, payload: Buffer) => {
    if (!isClosed) stream.write(frameOf(op, payload))
  }
  const read = frameReader(
    ({ op, isLast, payload }) => {
      if (op === Op.Ping) return write(Op.Pong, payload)
      if (op === Op.Pong) return
      if (op === Op.Close) {
        write(Op.Close, payload)
        return closed()
      }
      pieces.push(payload)
      size += payload.length
      if (size > MOST_BYTES) {
        log.warn('browser client sent too much', { size })
        return closed()
      }
      if (!isLast) return
      const text = Buffer.concat(pieces).toString('utf8')
      pieces = []
      size = 0
      onText(text)
    },
    () => {
      log.warn('browser client sent a bad frame', {})
      closed()
    },
  )
  stream.on('error', err => {
    log.debug('browser client socket failed', { err })
    closed()
  })
  stream.on('close', closed)
  stream.on('end', closed)
  return {
    send: text => write(Op.Text, Buffer.from(text)),
    close: () => {
      write(Op.Close, Buffer.alloc(0))
      closed()
    },
    listen: (text, close) => {
      onText = text
      onClose = close
      stream.on('data', read)
      if (first.length) read(first)
      if (isClosed) close()
    },
  }
}
