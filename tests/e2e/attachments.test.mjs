import assert from 'node:assert/strict'
import { readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

async function get(path) {
  const res = await d.call('GET', path)
  assert.deepEqual(check('GET', path, res), [], `GET ${path} answered ${res.status}`)
  return res
}

const SAVED = 'approvals/1005-jira-handed.json'
const FILE = `dominus/${SAVED}`

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('proposals: an attached file is read as text, only from dominusd’s own copy', async () => {
  const p = await w.saved(SAVED)
  const log = join(p.images[0], '..', 'run.log')
  writeFileSync(log, 'boom\n')
  const secret = join(w.box.home, 'secret.txt')
  writeFileSync(secret, 'secret')
  await w.save(FILE, { ...p, files: [log, secret] })
  try {
    assert.deepEqual((await get('/v1/proposals/1005-jira-handed')).body.files, [log, secret])
    assert.deepEqual((await get('/v1/proposals/1005-jira-handed/files/0')).body, { name: 'run.log', bytes: 5, text: 'boom\n', isCut: false })
    for (const n of ['1', '2', '-1', 'x']) assert.equal((await get(`/v1/proposals/1005-jira-handed/files/${n}`)).status, 404, n)
    assert.equal((await get('/v1/proposals/nope/files/0')).status, 404)
  } finally {
    await w.save(FILE, p)
    unlinkSync(log)
  }
})

test('proposals: a Jira comment’s screenshots, only dominusd’s own copies of them', async () => {
  const p = (await get('/v1/proposals/1005-jira-handed')).body
  assert.equal(p.images.length, 2)
  for (const n of [0, 1]) {
    const img = await get(`/v1/proposals/1005-jira-handed/images/${n}`)
    assert.equal(img.type, 'image/png')
    assert.deepEqual(img.raw, readFileSync(p.images[n]))
  }
  for (const n of ['2', '-1', '1.0', 'x']) assert.equal((await get(`/v1/proposals/1005-jira-handed/images/${n}`)).status, 404, n)
  assert.equal((await get('/v1/proposals/1001-push-gizmo/images/0')).status, 404)
  assert.equal((await get('/v1/proposals/nope/images/0')).status, 404)
  const kept = await w.saved(SAVED)
  const secret = join(w.box.home, 'secret.png')
  writeFileSync(secret, readFileSync(p.images[0]))
  const link = join(p.images[0], '..', '..', '..', 'link.png')
  symlinkSync(secret, link)
  const text = join(p.images[0], '..', 'notes.png')
  writeFileSync(text, 'not a picture')
  await w.save(FILE, { ...kept, images: [secret, link, text] })
  try {
    for (const n of [0, 1, 2]) assert.equal((await get(`/v1/proposals/1005-jira-handed/images/${n}`)).status, 404, String(n))
  } finally {
    await w.save(FILE, kept)
    rmSync(link)
    rmSync(text)
  }
})
