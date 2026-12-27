import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'follows-'))
const { followedShas } = await import('./follows.ts')

test('the merge commits monitors follow come from their saved notes, for a day', () => {
  const dir = mkdtempSync(join(tmpdir(), 'follows-'))
  const put = (name: string, text: string) => {
    writeFileSync(join(dir, name), text)
    return join(dir, name)
  }
  try {
    put('github.com_jd_gizmo_91.s1.notes.json', JSON.stringify({ follows: 'c1', base: 'main' }))
    put('github.com_jd_gizmo_92.s2.notes.json', JSON.stringify({ base: 'main' }))
    put('github.com_jd_gizmo_93.s3.notes.json', '[]')
    put('github.com_jd_gizmo_94.s4.json', JSON.stringify({ follows: 'c4' }))
    const now = Date.now()
    const old = put('github.com_jd_gizmo_95.s5.notes.json', JSON.stringify({ follows: 'c5' }))
    utimesSync(old, new Date(now - 2 * 24 * 3600_000), new Date(now - 2 * 24 * 3600_000))
    assert.deepEqual([...followedShas(now, dir)], ['c1'])
    assert.deepEqual([...followedShas(now, join(dir, 'none'))], [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
