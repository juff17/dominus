import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlaceError, hasBelow, isReadable, kindSegment, levelOf, parsePlace, sayPath, serviceOf, textOf } from './place.ts'

test('a place reads back as it was written, whichever way the slashes are spaced', () => {
  for (const s of ['local', 'local/photocraft/api', 'prod-eu/photocraft/upscale-worker/upscale-worker-7b9-tq7/worker']) assert.equal(textOf(parsePlace(s)), s)
  assert.equal(textOf(parsePlace('prod-eu / photocraft / upscale-worker')), 'prod-eu/photocraft/upscale-worker')
  assert.equal(textOf(parsePlace('prod-eu/photocraft/')), 'prod-eu/photocraft')
})

test('a context with a slash in its name stays one level', () => {
  const p = parsePlace('arn:aws:eks:eu-west-1:1:cluster%2Fprod/photocraft')
  assert.deepEqual(p.path, ['arn:aws:eks:eu-west-1:1:cluster/prod', 'photocraft'])
  assert.equal(textOf(p), 'arn:aws:eks:eu-west-1:1:cluster%2Fprod/photocraft')
})

test('a workload that is not a deployment names its kind, and shows without it', () => {
  assert.equal(kindSegment('deployment', 'api'), 'api')
  const p = parsePlace('prod-eu/photocraft/statefulset:redis-cache')
  assert.equal(sayPath(p.path), 'prod-eu / photocraft / redis-cache')
})

test('anything that could become an option or a path is refused', () => {
  for (const bad of ['', '--kubeconfig=/etc/passwd', '-n/x', 'prod-eu/--all-namespaces', 'prod-eu/a b', 'prod-eu/ns/..', 'prod-eu/ns/pod;rm', 'prod-eu/NS', 'local/../x', 'local/a/-f', 'prod-eu/a/b/c/d/e', 'local/a/b/c/d', '%E0%A4%A', 'x'.repeat(2000)]) assert.throws(() => parsePlace(bad), PlaceError, bad)
})

test('logs can be read from one service down, and levels are named', () => {
  assert.deepEqual(['local/p', 'prod-eu/ns/w', 'prod-eu/ns/w/p'].map(s => isReadable(parsePlace(s))), [true, true, true])
  assert.deepEqual(['local', 'prod-eu', 'prod-eu/ns'].map(s => isReadable(parsePlace(s))), [false, false, false])
  assert.equal(levelOf(parsePlace('prod-eu/ns'), 1), 'Workload')
  assert.equal(hasBelow(parsePlace('prod-eu/ns/w/p/c')), false)
  assert.equal(textOf(serviceOf(parsePlace('prod-eu/ns/w/p/c'))), 'prod-eu/ns/w')
})

test('a place that starts with a control character is refused', () => {
  for (const place of ['%00', '%00/ns/web', '%1b']) assert.throws(() => parsePlace(place), PlaceError)
})
