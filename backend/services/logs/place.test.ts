import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlaceError, hasBelow, isReadable, kindSegment, levelOf, parsePlace, sayPath, serviceOf, textOf } from './place.ts'
import { PROD, STORE, STORE_WORKER } from '../../../tests/fixtures/names.ts'

test('a place reads back as it was written, whichever way the slashes are spaced', () => {
  for (const s of ['local', 'local/petstore/api', 'prod-1/petstore/upload-worker/upload-worker-7b9-tq7/worker']) assert.equal(textOf(parsePlace(s)), s)
  assert.equal(textOf(parsePlace('prod-1 / petstore / upload-worker')), STORE_WORKER)
  assert.equal(textOf(parsePlace('prod-1/petstore/')), STORE)
})

test('a context with a slash in its name stays one level', () => {
  const p = parsePlace('arn:aws:eks:us-east-1:1:cluster%2Fprod/petstore')
  assert.deepEqual(p.path, ['arn:aws:eks:us-east-1:1:cluster/prod', 'petstore'])
  assert.equal(textOf(p), 'arn:aws:eks:us-east-1:1:cluster%2Fprod/petstore')
})

test('a workload that is not a deployment names its kind, and shows without it', () => {
  assert.equal(kindSegment('deployment', 'api'), 'api')
  const p = parsePlace('prod-1/petstore/statefulset:redis-cache')
  assert.equal(sayPath(p.path), 'prod-1 / petstore / redis-cache')
})

test('anything that could become an option or a path is refused', () => {
  for (const bad of ['', '--kubeconfig=/etc/passwd', '-n/x', 'prod-1/--all-namespaces', 'prod-1/a b', 'prod-1/ns/..', 'prod-1/ns/pod;rm', 'prod-1/NS', 'local/../x', 'local/a/-f', 'prod-1/a/b/c/d/e', 'local/a/b/c/d', '%E0%A4%A', 'x'.repeat(2000)]) assert.throws(() => parsePlace(bad), PlaceError, bad)
})

test('logs can be read from one service down, and levels are named', () => {
  assert.deepEqual(['local/p', 'prod-1/ns/w', 'prod-1/ns/w/p'].map(s => isReadable(parsePlace(s))), [true, true, true])
  assert.deepEqual(['local', PROD, 'prod-1/ns'].map(s => isReadable(parsePlace(s))), [false, false, false])
  assert.equal(levelOf(parsePlace('prod-1/ns'), 1), 'Workload')
  assert.equal(hasBelow(parsePlace('prod-1/ns/w/p/c')), false)
  assert.equal(textOf(serviceOf(parsePlace('prod-1/ns/w/p/c'))), 'prod-1/ns/w')
})

test('a place that starts with a control character is refused', () => {
  for (const place of ['%00', '%00/ns/web', '%1b']) assert.throws(() => parsePlace(place), PlaceError)
})
