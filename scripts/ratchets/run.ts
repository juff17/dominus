import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ROOT as root, trackedFiles } from '../files.ts'
import { compare, type Context, failed, formatBaseline, parseBaseline, prune, RATCHETS, report } from './ratchets.ts'

function tool(bin: string, args: string[]): string {
  const r = spawnSync(join(root, 'node_modules', '.bin', bin), args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.error) throw new Error(`${bin} did not run: ${r.error.message}. Run npm ci first.`)
  if (r.status !== 0 && !r.stdout.trim()) throw new Error(`${bin} failed with exit ${r.status}: ${r.stderr.trim()}`)
  return r.stdout
}

const pruning = process.argv.includes('--prune')
const annotate = process.env.GITHUB_ACTIONS === 'true'
const ctx: Context = { files: trackedFiles(), tool }
let bad = false

for (const ratchet of RATCHETS) {
  const file = join(root, ratchet.baseline)
  const baseline = parseBaseline(existsSync(file) ? readFileSync(file, 'utf8') : '')
  const current = ratchet.collect(ctx)
  const kept = pruning ? prune(current, baseline) : baseline
  if (pruning) writeFileSync(file, formatBaseline(kept))
  const diff = compare(current, kept)
  if (failed(diff)) {
    bad = true
    for (const line of report(ratchet, diff)) console.error(annotate ? `::error::${line}` : line)
  } else {
    console.log(`${ratchet.name}: ok, ${kept.size} files grandfathered`)
  }
}

process.exit(bad ? 1 : 0)
