import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import { ticketsService } from './service.ts'
import { BOARD, fakeWorld, prefsAt, setup } from './fixtures.test.ts'
import { startModel as start } from './board.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'

const prefs = prefsAt('/work')
const bgAgent = (id: string, title: string, jobId: string | null): Agent => ({ id, kind: 'bg', title, jobId, state: 'idle', pane: null, monitors: [] }) as unknown as Agent

test('a note from the Start sheet goes into the prompt after the ticket facts, and a blank one adds nothing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', false, '  Look hardest at tenant isolation.\r\nSkip naming.  ')
  const lines = (spawned.at(-1)?.args.at(-1) ?? '').split('\n')
  assert.deepEqual(lines.slice(-4), ['Folder: /work', 'Context from the user:', 'Look hardest at tenant isolation.', 'Skip naming.'])
  await fx.start(BOARD.unassigned[0], 'review', false, '   ', '', 'test')
  assert.ok(!(spawned.at(-1)?.args.at(-1) ?? '').includes('Context from the user:'))
})

test("a reviewer gets a chip that points at the worker's transcript, and the worker gets none", async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  assert.deepEqual(fx.chips('ENG-1', 'review'), [])
  s.links['ENG-1'] = { work: { name: 'ENG-1-eng-1-title', at: 1, jobId: 'job-9' } }
  s.agents = [bgAgent('sess-9', 'ENG-1-eng-1-title', 'job-9')]
  assert.deepEqual(fx.chips('ENG-1', 'review'), [], 'no transcript found, no chip')
  w.transcript = a => `/home/me/.claude/projects/-work/${a.id}.jsonl`
  const [chip, ...rest] = fx.chips('ENG-1', 'review')
  assert.deepEqual(rest, [])
  assert.equal(chip?.id, 'worker-session')
  assert.equal(chip?.label, 'Worker’s session')
  assert.match(chip?.text ?? '', /^The worker's session transcript is \/home\/me\/\.claude\/projects\/-work\/sess-9\.jsonl\. Read it/)
  assert.deepEqual(fx.chips('ENG-1', 'work'), [])
})
