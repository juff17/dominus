import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { LaunchPlan } from '../agents/launch.ts'
import { startInBackground } from './launch.ts'

const log = { info: () => {}, error: () => {} }
const plan = (p: Partial<LaunchPlan>): LaunchPlan => ({ cwd: '/p', argv: ['claude', '--bg', 'hi'], name: 'a', ...p })

test("a sandboxed start the host can't run is refused before claude is spawned, with the plan's sockets", async () => {
  const asked: boolean[] = []
  const w = {
    spawn: () => assert.fail('spawned'),
    claude: '/bin/claude',
    log,
    sandboxHost: (sockets: boolean) => (asked.push(sockets), 'set the sandbox up'),
  }
  const r = await startInBackground(w, plan({ sandboxed: true, localSockets: true }), '/p', { id: 'a', kind: 'agent' })
  assert.deepEqual([r.ran, r.err, r.refused, asked], [false, 'set the sandbox up', 'set the sandbox up', [true]])
})

test('an unsandboxed start never asks the host', async () => {
  const w = { spawn: () => assert.fail('spawned'), claude: '/bin/claude', log, sandboxHost: () => assert.fail('asked') }
  const r = await startInBackground(w, plan({ refused: 'holds home' }), '/p', { id: 'a', kind: 'agent' })
  assert.equal(r.refused, 'holds home')
})

test('a failed start logs its options, never the prompt or the system prompt', async () => {
  const logged: unknown[] = []
  const w = { spawn: () => assert.fail('spawned'), claude: '/bin/claude', log: { ...log, error: (_: string, fields?: object) => void logged.push(fields) } }
  await startInBackground(w, plan({ argv: ['claude', '--bg', '--model', 'opus', '--append-system-prompt', 'my rules', 'my prompt'], refused: 'no' }), '/p', { id: 'a', kind: 'agent' })
  assert.deepEqual(logged, [{ id: 'a', cmd: ['claude', '--bg', '--model', 'opus', '--append-system-prompt', '…'], err: 'no' }])
})
