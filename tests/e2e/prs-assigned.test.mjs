import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'
import { pullUrl } from '../fixtures/names.ts'

let w
let d

const get = async path => {
  const res = await d.call('GET', path)
  assert.deepEqual(check('GET', path, res), [])
  return res
}

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

const read = async () => {
  await d.call('POST', '/v1/prs/refresh?wait=true')
  return (await get('/v1/prs')).body
}

test('a Dependabot PR assigned to you is one you review, and a host that lost a PR says its list may not be whole', async () => {
  const gh = join(w.root, 'bin', 'gh')
  const plain = readFileSync(gh, 'utf8')
  writeFileSync(gh, plain.replace('exec ', 'FAKE_FORGE_ASSIGNED=1 exec '))
  try {
    const { hosts, prs } = await read()
    const bump = prs.find(p => p.url === pullUrl(246))
    assert.deepEqual([bump?.author, bump?.review, bump?.asked], ['dependabot', true, false])
    assert.deepEqual(hosts.map(h => [h.forge, h.isOk, h.isPartial ?? false]), [['gh', true, true], ['gl', true, false]])
  } finally {
    writeFileSync(gh, plain)
  }
  const { hosts } = await read()
  assert.ok(hosts.every(h => !h.isPartial))
})
