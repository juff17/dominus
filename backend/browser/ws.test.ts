import assert from 'node:assert/strict'
import { Duplex } from 'node:stream'
import { test } from 'node:test'
import { Op, WsError, acceptKey, decoder, encode, framed } from './ws.ts'

test('the accept key is the one RFC 6455 gives for its sample key', () => {
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
})

test('frames of every length round-trip, masked from a client and plain from the server', () => {
  for (const n of [0, 5, 125, 126, 65535, 65536, 200_000]) {
    const payload = Buffer.alloc(n, 'x')
    const mask = Buffer.from([1, 2, 3, 4])
    const [masked] = decoder(true)(encode(Op.Text, payload, mask))
    assert.equal(masked.payload.toString(), payload.toString(), `masked ${n}`)
    const [plain] = decoder(false)(encode(Op.Binary, payload))
    assert.equal(plain.payload.length, n, `plain ${n}`)
    assert.equal(plain.op, Op.Binary)
  }
})

test('a frame split across chunks is read once it is whole', () => {
  const bytes = encode(Op.Text, Buffer.from('{"id":1}'), Buffer.from([9, 8, 7, 6]))
  const read = decoder(true)
  assert.deepEqual(read(bytes.subarray(0, 3)), [])
  assert.deepEqual(read(bytes.subarray(3, 7)), [])
  assert.equal(read(bytes.subarray(7))[0].payload.toString(), '{"id":1}')
})

test('a server refuses an unmasked client frame, reserved bits and an oversized message', () => {
  assert.throws(() => decoder(true)(encode(Op.Text, Buffer.from('hi'))), (e: unknown) => e instanceof WsError && e.code === 1002)
  const rsv = encode(Op.Text, Buffer.from('hi'), Buffer.alloc(4))
  rsv[0] |= 0x40
  assert.throws(() => decoder(true)(rsv), WsError)
  assert.throws(() => decoder(true, 10)(encode(Op.Text, Buffer.alloc(11), Buffer.alloc(4))), (e: unknown) => e instanceof WsError && e.code === 1009)
})

test('a fragmented message arrives whole, a ping gets its pong, and a close is answered', async () => {
  const out: Buffer[] = []
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _enc, done) {
      out.push(chunk)
      done()
    },
  })
  const ws = framed(socket, Buffer.alloc(0), true)
  const got: string[] = []
  ws.onMessage(t => got.push(t))
  const mask = Buffer.from([5, 6, 7, 8])
  const first = encode(Op.Text, Buffer.from('hel'), mask)
  first[0] &= 0x7f
  socket.push(Buffer.concat([first, encode(Op.Ping, Buffer.from('p'), mask), encode(Op.Continue, Buffer.from('lo'), mask)]))
  await new Promise(r => setImmediate(r))
  assert.deepEqual(got, ['hello'])
  const read = decoder(false)
  assert.deepEqual(
    read(Buffer.concat(out.splice(0))).map(f => [f.op, f.payload.toString()]),
    [[Op.Pong, 'p']],
  )
  socket.push(encode(Op.Close, Buffer.from([0x03, 0xe8]), mask))
  await new Promise(r => setImmediate(r))
  const [close] = read(Buffer.concat(out.splice(0)))
  assert.equal(close.op, Op.Close)
  assert.equal(close.payload.readUInt16BE(0), 1000)
})
