import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

const list = async (query = '') => {
  const r = await d.call('GET', `/v1/pipelines${query}`)
  assert.deepEqual(check('GET', '/v1/pipelines', r), [])
  return r.body
}
const show = async kinds => assert.equal((await d.call('PATCH', '/v1/settings', { 'monitors.pipelines.show': kinds })).status, 200)
const kindsOf = body => [...new Set(body.pipelines.flatMap(p => p.from))].sort()
const until = async (what, fn) => {
  for (let i = 0; i < 100; i++) {
    const got = await fn()
    if (got) return got
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`never: ${what}`)
}

test('pipelines: yours and those you review by default, on both forges, and a kind turned on is read without a refresh', async () => {
  assert.equal((await d.call('GET', '/v1/prs?refresh=true')).status, 200)
  const first = await list('?refresh=true')
  assert.deepEqual(kindsOf(first), ['mine', 'started'])
  assert.deepEqual([...new Set(first.pipelines.filter(p => p.from.includes('mine')).map(p => p.forge))].sort(), ['gh', 'gl'])
  await show(['mine'])
  const mine = await list()
  assert.deepEqual(kindsOf(mine), ['mine'])
  assert.ok(mine.pipelines.length < first.pipelines.length && mine.waiting < first.waiting, 'the gates of one left out don’t count')
  await show(['branches'])
  const branches = await until('branches read', async () => {
    const body = await list()
    return body.pipelines.length ? body : null
  })
  assert.deepEqual(kindsOf(branches), ['branches'])
  await show([])
  assert.deepEqual((await list()).pipelines, [])
})
