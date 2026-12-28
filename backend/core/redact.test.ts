import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redactor } from './redact.ts'

const SECRETS = [
  { name: 'PASSWORD', value: 'p@ss/w"rd+1é' },
  { name: 'API_TOKEN', value: 'tok-abcdef' },
]

function through(chunks: readonly (string | Buffer)[], secrets = SECRETS, plain: string[] = ['bot@acme.example']): string {
  const r = redactor(secrets, plain)
  return Buffer.concat([...chunks.map(c => r.push(Buffer.from(c as string))), r.end()]).toString('utf8')
}
const b64 = (s: string) => Buffer.from(s).toString('base64')

test('a secret is replaced by its name, plain or in the ways curl and scripts write it', () => {
  const p = SECRETS[0].value
  for (const form of [p, encodeURIComponent(p), JSON.stringify(p).slice(1, -1), b64(p), b64(`${p}\n`), b64(`bot@acme.example:${p}`), b64(`:${p}`)]) {
    const out = through([`a ${form} b`])
    assert.match(out, /^a <PASSWORD>=* b$/, form)
  }
  assert.equal(through(['tok-abcdef tok-abcdef']), '<API_TOKEN> <API_TOKEN>')
  assert.equal(through(['nothing to hide\n']), 'nothing to hide\n')
})

test('a secret split across writes is still caught, wherever it is cut', () => {
  const text = `x=${SECRETS[0].value}; y=${SECRETS[1].value}!`
  const bytes = Buffer.from(text)
  for (let i = 0; i <= bytes.length; i++) assert.equal(through([bytes.subarray(0, i), bytes.subarray(i)]), 'x=<PASSWORD>; y=<API_TOKEN>!', `cut at ${i}`)
  assert.equal(through([...bytes].map(b => Buffer.from([b]))), 'x=<PASSWORD>; y=<API_TOKEN>!', 'one byte at a time')
})

test('a secret that starts another, or ends the way it starts, leaves nothing behind', () => {
  const nested = [
    { name: 'SHORT', value: 'abcd' },
    { name: 'LONG', value: 'abcdefgh' },
  ]
  assert.equal(through(['abcd', 'efgh'], nested, []), '<LONG>')
  assert.equal(through(['abcd', 'efgX'], nested, []), '<SHORT>efgX')
  assert.equal(through(['tokenXtok', 'enXt'], [{ name: 'T', value: 'tokenXt' }], []), '<T>okenXt')
})

test('text that only starts like a secret is let through, and nothing else waits', () => {
  const r = redactor(SECRETS)
  assert.equal(r.push(Buffer.from('listening on :3000\n')).toString(), 'listening on :3000\n')
  assert.equal(r.push(Buffer.from('tok-a')).toString(), '')
  assert.equal(r.push(Buffer.from(' is short\n')).toString(), 'tok-a is short\n')
})

test('bytes that are not text come out as they went in', () => {
  const bytes = Buffer.from([...Array(256).keys()])
  const r = redactor([{ name: 'S', value: 'zzzzzz' }])
  assert.deepEqual(Buffer.concat([r.push(bytes), r.end()]), bytes)
})

test('with no secrets, or only empty ones, every byte goes through at once', () => {
  for (const secrets of [[], [{ name: 'EMPTY', value: '' }]]) {
    const r = redactor(secrets)
    assert.equal(r.push(Buffer.from('all of it')).toString(), 'all of it')
    assert.equal(r.end().toString(), '')
  }
})

test('only a tail that could still become a secret waits for the next write', () => {
  const r = redactor([{ name: 'S', value: 'abcd' }])
  assert.equal(r.push(Buffer.from('xabc')).toString(), 'x')
  assert.equal(r.push(Buffer.from('dabcd')).toString(), '<S><S>')
  assert.equal(r.end().toString(), '')
})
