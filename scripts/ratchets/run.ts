import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ROOT as root, trackedFiles } from '../files.ts'
import { copies } from './copies.ts'
import { compare, type Context, failed, formatBaseline, parseBaseline, prune, type Ratchet, RATCHETS, report, worseFiles } from './ratchets.ts'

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

async function check(ratchet: Ratchet): Promise<{ isOk: boolean; lines: string[] }> {
  const current = await ratchet.collect(ctx)
  const file = join(root, ratchet.baseline)
  const baseline = parseBaseline(existsSync(file) ? readFileSync(file, 'utf8') : '')
  const kept = pruning ? prune(current, baseline) : baseline
  if (pruning) writeFileSync(file, formatBaseline(kept))
  const diff = compare(current, kept)
  if (!failed(diff)) return { isOk: true, lines: [`${ratchet.name}: ok, ${kept.size} files grandfathered`] }
  const worse = worseFiles(diff)
  const places = worse.length > 0 ? await ratchet.places?.(ctx, worse) : []
  return { isOk: false, lines: report(ratchet, diff, places) }
}

const results = await Promise.all([...RATCHETS, copies].map(check))
for (const { isOk, lines } of results) {
  for (const line of lines) {
    if (isOk) console.log(line)
    else console.error(annotate ? `::error::${line}` : line)
  }
}

process.exit(results.every(r => r.isOk) ? 0 : 1)
