import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
export const MAX_MESSAGE = 64 * 1024 * 1024
const CLOSE_WAIT_MS = 2000

export const Op = { Continue: 0, Text: 1, Binary: 2, Close: 8, Ping: 9, Pong: 10 } as const

export class WsError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

export const acceptKey = (key: string): string =>
  createHash('sha1')
    .update(key + GUID)
    .digest('base64')

export function encode(op: number, payload: Buffer, mask?: Buffer): Buffer {
  const n = payload.length
  const size = n < 126 ? 0 : n < 0x10000 ? 2 : 8
  const head = Buffer.alloc(2 + size + (mask ? 4 : 0))
  head[0] = 0x80 | op
  head[1] = (mask ? 0x80 : 0) | (size === 0 ? n : size === 2 ? 126 : 127)
  if (size === 2) head.writeUInt16BE(n, 2)
  if (size === 8) head.writeBigUInt64BE(BigInt(n), 2)
  if (!mask) return Buffer.concat([head, payload])
  mask.copy(head, 2 + size)
  const body = Buffer.from(payload)
  for (let i = 0; i < n; i++) body[i] ^= mask[i & 3]
  return Buffer.concat([head, body])
}

export type Frame = { fin: boolean; op: number; payload: Buffer }

export function decoder(isMasked: boolean, most = MAX_MESSAGE): (chunk: Buffer) => Frame[] {
  let waiting: Buffer[] = []
  let size = 0
  let need = 2
  return chunk => {
    waiting.push(chunk)
    size += chunk.length
    if (size < need) return []
    let buf = waiting.length === 1 ? waiting[0] : Buffer.concat(waiting, size)
    const frames: Frame[] = []
    for (;;) {
      need = 2
      if (buf.length < 2) break
      const fin = (buf[0] & 0x80) !== 0
      if (buf[0] & 0x70) throw new WsError(1002, 'reserved bits set')
      const op = buf[0] & 0x0f
      const masked = (buf[1] & 0x80) !== 0
      if (masked !== isMasked) throw new WsError(1002, isMasked ? 'client frame not masked' : 'server frame masked')
      let n = buf[1] & 0x7f
      let at = 2
      if (n === 126) {
        need = 4
        if (buf.length < 4) break
        n = buf.readUInt16BE(2)
        at = 4
      } else if (n === 127) {
        need = 10
        if (buf.length < 10) break
        const big = buf.readBigUInt64BE(2)
        if (big > BigInt(most)) throw new WsError(1009, 'message too big')
        n = Number(big)
        at = 10
      }
      if (op >= 8 && (n > 125 || !fin)) throw new WsError(1002, 'bad control frame')
      if (n > most) throw new WsError(1009, 'message too big')
      need = at + (masked ? 4 : 0) + n
      if (buf.length < need) break
      const payload = Buffer.from(buf.subarray(need - n, need))
      if (masked) {
        const key = buf.subarray(at, at + 4)
        for (let i = 0; i < n; i++) payload[i] ^= key[i & 3]
      }
      frames.push({ fin, op, payload })
      buf = buf.subarray(need)
    }
    waiting = buf.length ? [buf] : []
    size = buf.length
    return frames
  }
}

export type Ws = {
  send: (text: string) => void
  close: (code?: number, reason?: string) => void
  onMessage: (fn: (text: string) => void) => void
  onClose: (fn: () => void) => void
}

export function handshakeProblem(req: IncomingMessage): string | null {
  if (req.method !== 'GET') return 'not a GET'
  if (String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket') return 'no websocket upgrade'
  if (req.headers['sec-websocket-version'] !== '13') return 'not websocket version 13'
  const key = String(req.headers['sec-websocket-key'] ?? '')
  if (Buffer.from(key, 'base64').length !== 16) return 'bad websocket key'
  return null
}

export function accept(req: IncomingMessage, socket: Duplex, head: Buffer, most = MAX_MESSAGE): Ws {
  const key = String(req.headers['sec-websocket-key'])
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${acceptKey(key)}`, '', ''].join('\r\n'))
  return framed(socket, head, true, most)
}

export function framed(socket: Duplex, head: Buffer, isServer: boolean, most = MAX_MESSAGE): Ws {
  const read = decoder(isServer, most)
  const mask = (): Buffer | undefined => (isServer ? undefined : randomBytes(4))
  const onMessage: ((text: string) => void)[] = []
  const onClose: (() => void)[] = []
  let parts: Buffer[] = []
  let partsSize = 0
  let closing = false
  let closed = false
  const write = (op: number, payload: Buffer) => {
    if (!socket.destroyed && socket.writable) socket.write(encode(op, payload, mask()))
  }
  const ended = () => {
    if (closed) return
    closed = true
    for (const fn of onClose) fn()
  }
  const close = (code = 1000, reason = '') => {
    if (closing) return
    closing = true
    const body = Buffer.alloc(2 + Buffer.byteLength(reason))
    body.writeUInt16BE(code, 0)
    body.write(reason, 2)
    write(Op.Close, body)
    socket.end()
    setTimeout(() => socket.destroy(), CLOSE_WAIT_MS).unref()
  }
  const take = (f: Frame) => {
    if (f.op === Op.Ping) return write(Op.Pong, f.payload)
    if (f.op === Op.Pong) return
    if (f.op === Op.Close) return close(f.payload.length >= 2 ? f.payload.readUInt16BE(0) : 1000)
    if (f.op !== Op.Continue && f.op !== Op.Text && f.op !== Op.Binary) throw new WsError(1002, 'unknown opcode')
    if ((f.op === Op.Continue) === (parts.length === 0)) throw new WsError(1002, 'bad continuation')
    parts.push(f.payload)
    partsSize += f.payload.length
    if (partsSize > most) throw new WsError(1009, 'message too big')
    if (!f.fin) return
    const text = Buffer.concat(parts).toString('utf8')
    parts = []
    partsSize = 0
    for (const fn of onMessage) fn(text)
  }
  const onData = (chunk: Buffer) => {
    try {
      for (const f of read(chunk)) take(f)
    } catch (err) {
      close(err instanceof WsError ? err.code : 1011, err instanceof Error ? err.message.slice(0, 100) : '')
    }
  }
  socket.on('data', onData)
  socket.on('close', ended)
  socket.on('error', () => socket.destroy())
  if (head.length) queueMicrotask(() => onData(head))
  return {
    send: text => !closing && write(Op.Text, Buffer.from(text, 'utf8')),
    close,
    onMessage: fn => void onMessage.push(fn),
    onClose: fn => void (closed ? fn() : onClose.push(fn)),
  }
}
