import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Proposal } from './proposals.ts'

const TMP = mkdtempSync(join(tmpdir(), 'proposals-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
process.env.AGENT_HUB_SETTINGS = join(TMP, 'settings.json')
const { readApprovals, runGroup } = await import('./proposals.ts')

function proposal(kind: string, extra: object = {}): Proposal {
  const fake: Proposal = {
    id: `1-${kind}-ab`,
    kind,
    at: 5000,
    status: 'pending',
    claude_session: 's1',
    pane: '',
    pr: { repo: 'ci-demo', ref: '!128' },
    title: `${kind} title`,
    script: '/x/approval.py',
  }
  return { ...fake, ...extra }
}

test('readApprovals lists pending and failed proposals, skipping settled and broken files', () => {
  const dir = mkdtempSync(join(TMP, 'approvals-'))
  writeFileSync(join(dir, '1.json'), JSON.stringify(proposal('reply', { id: '1' })))
  writeFileSync(join(dir, '2.json'), JSON.stringify(proposal('push', { id: '2', status: 'failed' })))
  writeFileSync(join(dir, '3.json'), JSON.stringify(proposal('retry', { id: '3', status: 'done' })))
  writeFileSync(join(dir, '4.json'), '{ broken')
  writeFileSync(join(dir, 'log.jsonl'), '')
  writeFileSync(join(dir, '5.json'), JSON.stringify(proposal('reply', { id: '1' })))
  assert.deepEqual(
    readApprovals(dir).map(p => p.status),
    ['pending', 'failed'],
  )
  assert.deepEqual(readApprovals(join(dir, 'missing')), [])
})

test('a proposal with parts of the wrong shape is read without them', () => {
  const dir = mkdtempSync(join(TMP, 'shapes-'))
  const odd = { ...proposal('push', { id: 'o1' }), commits: null, removes: [null, { sha: 'a', subject: 'x' }], images: ['/a.png', 3], pr: { url: 'https://git^hub.com/o/r/pull/1', project: 'o/r', repo: 5 }, thread: 'not a record' }
  writeFileSync(join(dir, 'o1.json'), JSON.stringify(odd))
  const [p] = readApprovals(dir)
  assert.deepEqual(
    [p.commits, p.removes?.length, p.images, p.pr?.repo, p.thread],
    [[], 1, ['/a.png'], undefined, undefined],
    'A proposal field of the wrong type must be dropped when read. One bad file would otherwise throw in every snapshot and crash dominusd.',
  )
})

test('a proposal’s time too big for a number is read as no time', () => {
  const dir = mkdtempSync(join(TMP, 'times-'))
  writeFileSync(join(dir, 'o1.json'), JSON.stringify({ ...proposal('push', { id: 'o1' }), at: 'AT', fresh: 'AT' }).replaceAll('"AT"', '1e999'))
  const [p] = readApprovals(dir)
  assert.deepEqual([p.id, p.at, p.fresh], ['o1', undefined, undefined])
})

test('runGroup stops the whole process group on a timeout, so a child of the script can’t finish its work after', async () => {
  const pidFile = join(TMP, 'child.pid')
  const r = await runGroup(['sh', '-c', `sleep 30 & echo $! > ${pidFile}; wait`], { timeout: 300 })
  assert.equal(r.exit, null)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  const alive = () => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  for (let i = 0; i < 40 && alive(); i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(alive(), false)
})
