import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ROOT as root, trackedFiles } from '../files.ts'
import { copies } from './copies.ts'
import { compare, type Context, failed, formatBaseline, parseBaseline, prune, RATCHETS, report, worseFiles } from './ratchets.ts'

const start = (bin: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(join(root, 'node_modules', '.bin', bin), args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (err, out, said) => {
      if (typeof err?.code === 'string') reject(new Error(`${bin} did not run: ${err.message}. Run npm ci first.`))
      else if (err && !out.trim()) reject(new Error(`${bin} failed with exit ${err.code ?? err.signal}: ${said.trim()}`))
      else resolve(out)
    })
  })

const runs = new Map<string, Promise<string>>()
function tool(bin: string, args: string[]): Promise<string> {
  const key = [bin, ...args].join(' ')
  const run = runs.get(key) ?? start(bin, args)
  runs.set(key, run)
  return run
}

const pruning = process.argv.includes('--prune')
const annotate = process.env.GITHUB_ACTIONS === 'true'
const ctx: Context = { files: trackedFiles(), tool }
let bad = false

const counts = await Promise.all([...RATCHETS, copies].map(async ratchet => [ratchet, await ratchet.collect(ctx)] as const))
for (const [ratchet, current] of counts) {
  const file = join(root, ratchet.baseline)
  const baseline = parseBaseline(existsSync(file) ? readFileSync(file, 'utf8') : '')
  const kept = pruning ? prune(current, baseline) : baseline
  if (pruning) writeFileSync(file, formatBaseline(kept))
  const diff = compare(current, kept)
  if (failed(diff)) {
    bad = true
    const worse = worseFiles(diff)
    const places = worse.length > 0 ? await ratchet.places?.(ctx, worse) : []
    for (const line of report(ratchet, diff, places)) console.error(annotate ? `::error::${line}` : line)
  } else {
    console.log(`${ratchet.name}: ok, ${kept.size} files grandfathered`)
  }
}

process.exit(bad ? 1 : 0)
