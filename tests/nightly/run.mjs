import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { REPO } from '../harness.mjs'
import { Outcome, resultOf } from './result.mjs'
import { commandOf, pick } from './tests.mjs'

const SPARE_MINUTES = 20
const MOST_SEED = 1e9

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { list: { type: 'boolean', default: false }, seed: { type: 'string', default: String(Date.now()) }, cases: { type: 'string', default: '' }, out: { type: 'string', default: '' } },
})

async function main() {
  if (values.list) {
    console.log(JSON.stringify(pick(positionals.join(' ')).map(t => ({ name: t.name, limit: t.minutes + SPARE_MINUTES }))))
    return 0
  }
  const [t, ...more] = positionals.length ? pick(positionals.join(' ')) : []
  if (!t || more.length || !/^\d+$/.test(values.seed)) throw new Error(`Name one test, from: ${pick('').map(x => x.name).join(', ')}`)
  const command = commandOf(t, { seed: Number(values.seed) % MOST_SEED || 1, cases: values.cases })
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim()
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => stop.abort())
  console.log(`${t.name}: ${command.join(' ')}`)
  const result = await resultOf(command, { test: t.name, commit, ms: t.minutes * 60_000, cwd: REPO, stop: stop.signal, show: text => process.stdout.write(text) })
  if (values.out) {
    mkdirSync(values.out, { recursive: true })
    writeFileSync(join(values.out, `${t.name}.json`), `${JSON.stringify(result, null, 2)}\n`)
  }
  console.log(`${t.name}: ${result.outcome} in ${result.seconds} s on ${commit}`)
  for (const again of result.repeat) console.log(`To see this again: ${again}`)
  return result.outcome === Outcome.Passed ? 0 : 1
}

try {
  process.exitCode = await main()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 2
}
