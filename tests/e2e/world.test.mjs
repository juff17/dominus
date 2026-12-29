import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { world } from './world.mjs'

const LATE_WORDS = `import { spawn } from 'node:child_process'
spawn('sh', ['-c', 'sleep 0.5; echo ENOSPC >&2'], { stdio: ['ignore', 'ignore', 'inherit'] }).unref()
process.exit(7)`

let w

before(async () => {
  w = await world()
})
after(async () => {
  await w?.close()
})

test('a dominusd that exits at start is reported with everything it said, however late it arrives', async () => {
  const early = ['--import', `data:text/javascript,${encodeURIComponent(LATE_WORDS)}`]
  await assert.rejects(w.dominusd({ nodeArgs: early }), /dominusd exited 7: ENOSPC/)
})
