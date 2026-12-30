import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { memoryOf } from './proc-usage.ts'

test('memory is the process’s share, its own part when that is closed, and null once it is gone', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'proc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const put = (pid: number, name: string, text: string): string => {
    mkdirSync(join(dir, String(pid)), { recursive: true })
    const path = join(dir, String(pid), name)
    writeFileSync(path, text)
    return path
  }
  put(1, 'smaps_rollup', 'Rss:  900 kB\nPss:   300 kB\nPss_Anon: 200 kB\nSwapPss:  40 kB\n')
  assert.deepEqual(await memoryOf(1, dir), { kb: 300, swapKb: 40 })
  assert.equal(await memoryOf(2, dir), null)
  if (process.getuid?.() === 0) return
  chmodSync(put(3, 'smaps_rollup', ''), 0o000)
  put(3, 'status', 'VmRSS:  900 kB\nRssAnon:  250 kB\nVmSwap:  10 kB\n')
  assert.deepEqual(await memoryOf(3, dir), { kb: 250, swapKb: 10 })
})
