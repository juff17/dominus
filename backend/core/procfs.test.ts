import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aliveIn, statFields } from './procfs.ts'

test('a /proc stat line is split after the last ), because a process name can hold spaces and )', () => {
  assert.deepEqual(statFields('123 (a) b) S 1 2 3'), ['S', '1', '2', '3'], "statFields must split /proc/<pid>/stat after the last ')'. A process name can hold spaces and ')', so the first ')' isn't where it ends.")
})

test("a monitor's command counts as running as its shell holds it, or as what it runs, quotes and all", () => {
  const cmd = "python3 watch_logs.py docker api worker --match 'order synced to ledger' 2>&1"
  const shell = `/bin/bash -c -l eval 'python3 watch_logs.py docker api worker --match '"'"'order synced to ledger'"'"''`
  const child = 'python3 watch_logs.py docker api worker --match order synced to ledger'
  assert.equal(aliveIn([shell], cmd), true)
  assert.equal(aliveIn([child], cmd), true)
  assert.equal(aliveIn(['python3 watch_logs.py docker api worker --match other'], cmd), false)
  assert.equal(aliveIn(['sleep 86401'], 'sleep 86401'), true)
  assert.equal(aliveIn(null, cmd), null, 'no scan, no answer')
  assert.equal(aliveIn([child], ''), null)
})
