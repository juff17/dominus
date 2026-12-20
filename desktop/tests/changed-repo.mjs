import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const NOTE = 'Investigate why the nightly reconciliation job drops rows when the upstream ledger export arrives late'

export function changedRepo(dir) {
  const git = (...a) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const deep = join(dir, 'services', 'payments-reconciliation', 'nightly-ledger-export')
  mkdirSync(deep, { recursive: true })
  const file = join(deep, 'retry-late-upstream-exports-twice-before-dropping.ts')
  const lines = Array.from({ length: 40 }, (_, i) => `export const step${i} = ${i}`)
  git('checkout', '-qb', 'main')
  writeFileSync(file, `${lines.join('\n')}\n`)
  git('add', '.')
  git('commit', '-qm', 'Start')
  git('checkout', '-qb', 'investigate-why-the-nightly-reconciliation-job-drops-rows')
  writeFileSync(file, `${lines.map((l, i) => (i === 5 ? `${l} // ${NOTE}` : i === 30 ? 'export const late = true' : l)).join('\n')}\n`)
  writeFileSync(join(dir, 'README.md'), `${NOTE}\n`)
}
