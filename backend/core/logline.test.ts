import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Fields, type LogLine, QueryError, fieldsOf, levelOf, matches, parseFields, parseQuery } from './logline.ts'

const none: Fields = {}
const line = (text: string, o: Partial<LogLine> = {}): LogLine => ({ ref: 'L1', at: 0, place: 'local/app/api', pod: 'app-api-1', short: 'api', container: 'api', level: levelOf(text, parseFields(text)), text, kind: 'line', head: null, ...o })
const hits = (q: string, text: string, o?: Partial<LogLine>): boolean => matches(line(text, o), parseQuery(q))

test('a level comes from the line’s own field before its words', () => {
  const at = (text: string) => levelOf(text, parseFields(text))
  assert.equal(at('{"level":"info","msg":"0 tasks failed"}'), 'info')
  assert.equal(at('{"level":50,"msg":"boom"}'), 'error')
  assert.equal(at('{"severity":"WARNING","message":"slow"}'), 'warn')
  assert.equal(at('level=debug msg="connection refused"'), 'debug')
  assert.equal(at('2026-12-16 14:40:13 UTC [33] ERROR:  relation "x" does not exist'), 'error')
  assert.equal(at('2026-12-16 14:40:13 UTC [33] LOG:  checkpoint complete'), 'info')
  assert.equal(at('E1216 14:40:13.007123       1 reflector.go:147] watch closed'), 'error')
  assert.equal(at('[warn] slow request'), 'warn')
})

test('a level is guessed from the words when the line names none', () => {
  assert.equal(levelOf('TimeoutError: S3 GetObject exceeded 10s', none), 'error')
  assert.equal(levelOf('worker killed signal=9', none), 'error')
  assert.equal(levelOf('finished with 0 errors', none), 'info')
  assert.equal(levelOf('GET /health 200', none), 'info')
  assert.equal(levelOf('the error handler is ready and listening on port', none), 'error')
})

test('fields: nested JSON becomes dotted paths, and pairs in plain text are read too', () => {
  assert.deepEqual({ ...parseFields('{"job":{"id":"a1","source":{"kind":"s3"}},"tags":[1,2],"ok":true}') }, { 'job.id': 'a1', 'job.source.kind': 's3', tags: '[1,2]', ok: true })
  assert.deepEqual({ ...parseFields('upscale tile grid=4x4 job.scale=4 note="a b"') }, { grid: '4x4', 'job.scale': 4, note: 'a b' })
  assert.deepEqual({ ...parseFields('2026-12-16 INFO api: {"a":1}') }, { a: 1 })
  assert.deepEqual({ ...parseFields('{not json}') }, {})
  assert.equal(Object.getPrototypeOf(parseFields('__proto__=1')), null)
})

test('fields are read once for a line', () => {
  const l = line('a=1')
  assert.equal(fieldsOf(l), fieldsOf(l))
})

test('a query: words must all be there, case ignored, and a phrase stays whole', () => {
  assert.ok(hits('timeout S3', 'TimeoutError: S3 GetObject'))
  assert.ok(!hits('timeout redis', 'TimeoutError: S3 GetObject'))
  assert.ok(hits('"s3 getobject"', 'TimeoutError: S3 GetObject'))
  assert.ok(hits('-redis timeout', 'TimeoutError: S3'))
  assert.ok(!hits('-s3', 'TimeoutError: S3'))
  assert.ok(hits('', 'anything'))
})

test('a query: regexes, with spaces and slashes escaped', () => {
  assert.ok(hits('/time(d )?out/', 'it timed out'))
  assert.ok(hits('/a b c/', 'x a b c'))
  assert.ok(hits('/v1\\/render/', 'POST /v1/render'))
  assert.ok(hits('/v1/render', 'POST /v1/render'), 'a path is text, not a regex')
  assert.throws(() => parseQuery('/(/'), QueryError)
})

test('a query: fields by path, with comparisons, at any depth', () => {
  assert.ok(hits('job.scale:4', 'tile job.scale=4'))
  assert.ok(!hits('job.scale:4', 'tile job.scale=40'))
  assert.ok(hits('status>=500', 'POST status=502'))
  assert.ok(hits('status:>=500', 'POST status=502'))
  assert.ok(!hits('status>=500', 'POST status=202'))
  assert.ok(!hits('status>=500', 'no field here'))
  assert.ok(hits('a.b.c:deep', '{"a":{"b":{"c":"DEEP"}}}'))
  assert.ok(hits('id:7c1e*', 'id=7c1e9a2'))
  assert.ok(hits('level:error', 'boom failed'))
  assert.ok(hits('pod:tq7', 'x', { short: 'tq7' }))
  assert.ok(hits('-status:200', 'GET status=404'))
})

test('a query: what only looks like a field still finds its text', () => {
  assert.ok(hits('http://example.com', 'GET http://example.com/x'))
  assert.ok(hits('TimeoutError:', 'TimeoutError: S3'))
  assert.ok(hits('cache:warm', 'event cache:warm done'))
})

test('a field too big to be a number is kept as text', () => {
  assert.equal(parseFields('{"level":1e999}').level, 'Infinity')
})
