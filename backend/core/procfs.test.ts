import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aliveIn } from './procfs.ts'

test("a monitor's command counts as running as its shell holds it, or as what it runs, quotes and all", () => {
  const cmd = "python3 watch_logs.py docker api worker --match 'order synced to ledger' 2>&1"
  // Claude's shell for it, the ' written '"'"'.
  const shell = `/bin/bash -c -l eval 'python3 watch_logs.py docker api worker --match '"'"'order synced to ledger'"'"''`
  // What it runs: the words, the quotes gone.
  const child = 'python3 watch_logs.py docker api worker --match order synced to ledger'
  assert.equal(aliveIn([shell], cmd), true)
  assert.equal(aliveIn([child], cmd), true)
  assert.equal(aliveIn(['python3 watch_logs.py docker api worker --match other'], cmd), false)
  assert.equal(aliveIn(['sleep 86401'], 'sleep 86401'), true)
  assert.equal(aliveIn(null, cmd), null, 'no scan, no answer')
  assert.equal(aliveIn([child], ''), null)
})
