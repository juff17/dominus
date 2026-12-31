import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { API_NUMBER } from '../../backend/core/build.ts'
import { compareVersions, isRelease } from '../../backend/release/layout.ts'
import { breaking } from '../../scripts/spec/breaking.ts'
import { REPO, failure } from '../harness.mjs'

const SPEC = 'docs/api/openapi.yaml'
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 })
const releases = git('tag', '--list', 'v*').split('\n').filter(t => isRelease(t.slice(1))).sort((a, b) => compareVersions(b, a))
const numberOf = spec => Number(String(spec.info.version).split('.')[0])
const now = parse(readFileSync(join(REPO, SPEC), 'utf8'))

test('the spec’s version starts with the API number dominusd says', () => {
  assert.equal(numberOf(now), API_NUMBER, 'Change info.version in docs/api/head.yaml with API_NUMBER in backend/core/build.ts, then run npm run spec.')
})

test('a change that breaks the last release’s app raises the API number', { skip: !releases.length && process.env.CI !== 'true' && 'this checkout has no release tags' }, () => {
  assert.ok(releases.length, 'CI needs the release tags: the contract job checks out with fetch-depth: 0')
  const was = parse(git('show', `${releases[0]}:${SPEC}`))
  assert.ok(API_NUMBER >= numberOf(was), `the API number went down from ${numberOf(was)}`)
  if (API_NUMBER > numberOf(was)) return
  const broken = breaking(was, now)
  assert.deepEqual(broken, [], failure(`An app from ${releases[0]} can’t work with these. Keep the old shape too, or raise API_NUMBER in backend/core/build.ts and info.version in docs/api/head.yaml. The older app then asks to be restarted.`, broken))
})
