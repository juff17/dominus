import assert from 'node:assert/strict'

import { fc, holds } from '../../tests/property.ts'
import { type Secret, redactor } from './redact.ts'

const LETTERS = ['a', 'b', 'c', '1', '/', '"', '+', ' ', 'é', '\\', '.']
const word = (minLength: number, maxLength: number) => fc.string({ unit: fc.constantFrom(...LETTERS), minLength, maxLength })
const secretsOf = fc.array(word(3, 8), { minLength: 1, maxLength: 3 }).map(values => values.map((value, i): Secret => ({ name: `S${i}`, value })))

const base64 = (text: string): string => Buffer.from(text).toString('base64').replace(/=+$/, '')
const WRITTEN: ((value: string) => string)[] = [value => value, encodeURIComponent, value => new URLSearchParams({ v: value }).toString().slice(2), value => Buffer.from(value).toString('base64url'), value => JSON.stringify(value).slice(1, -1), base64, value => base64(`${value}\n`), value => base64(`bot:${value}`)]

const output = fc.tuple(secretsOf, fc.array(fc.oneof(word(0, 4), fc.record({ secret: fc.nat(2), form: fc.nat(WRITTEN.length - 1) })), { maxLength: 6 })).map(([secrets, parts]) => ({
  secrets,
  text: parts.map(p => (typeof p === 'string' ? p : WRITTEN[p.form](secrets[p.secret % secrets.length].value))).join(''),
}))

function through(chunks: readonly Uint8Array[], secrets: readonly Secret[]): string {
  const r = redactor(secrets, ['bot'])
  return Buffer.concat([...chunks.map(c => r.push(Buffer.from(c))), r.end()]).toString('utf8')
}

function cut(text: string, at: readonly number[]): Uint8Array[] {
  const bytes = Buffer.from(text)
  const ends = [...at.map(n => n % (bytes.length + 1)), bytes.length].sort((a, b) => a - b)
  return ends.map((end, i) => bytes.subarray(ends[i - 1] ?? 0, end))
}

holds('no secret survives redaction, however it was written and wherever the output was cut', fc.property(output, fc.array(fc.nat(200), { maxLength: 5 }), ({ secrets, text }, at) => {
  const pieces = through(cut(text, at), secrets).split(/<S\d>/)
  for (const { value } of secrets) for (const write of WRITTEN) assert.ok(!pieces.some(p => p.includes(write(value))), `${write(value)} is still there`)
}))

holds('the same output comes out wherever it was cut', fc.property(output, fc.array(fc.nat(200), { maxLength: 5 }), ({ secrets, text }, at) => assert.equal(through(cut(text, at), secrets), through([Buffer.from(text)], secrets))))

const nearly = fc.constantFrom('s', 'secret', 'secret-valu').map(text => Buffer.from(text))

holds('bytes that hold no secret come out as they went in', fc.property(fc.array(fc.oneof(fc.uint8Array({ maxLength: 20 }), nearly), { maxLength: 5 }), chunks => {
  const whole = Buffer.concat(chunks)
  fc.pre(!whole.includes('secret-value'))
  const r = redactor([{ name: 'S0', value: 'secret-value' }])
  assert.deepEqual(Buffer.concat([...chunks.map(c => r.push(Buffer.from(c))), r.end()]), whole)
}))
