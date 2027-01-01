import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const SHARDS = {
  layout: ['layout'],
  logs: ['logs', 'logs-state', 'dictation'],
  app: ['app', 'tickets', 'hubpanel'],
  diffs: ['long-diff', 'changes-color', 'changes-reads'],
  backend: ['backend', 'approval-send', 'approval-description'],
  chat: ['chat', 'scrolling', 'popout', 'pagememory', 'termpanel', 'tasks', 'sidebar'],
  rest: [],
}
const ON_A_REAL_DESKTOP = ['tray']

export const everyTest = () =>
  readdirSync(import.meta.dirname)
    .filter(f => f.endsWith('.test.mjs'))
    .map(f => f.slice(0, -'.test.mjs'.length))
    .filter(f => !ON_A_REAL_DESKTOP.includes(f))
    .sort()

export function testsFor(args, all = everyTest()) {
  if (!args.length) return all
  if (args[0] === '--shard') {
    const shard = args[1] ?? ''
    if (!Object.hasOwn(SHARDS, shard)) throw new Error(`No shard "${shard}". Pick one of ${Object.keys(SHARDS).join(', ')}.`)
    if (shard !== 'rest') return SHARDS[shard]
    const taken = new Set(Object.values(SHARDS).flat())
    return all.filter(f => !taken.has(f))
  }
  const unknown = args.filter(a => !all.includes(a))
  if (unknown.length) throw new Error(`No desktop test "${unknown.join('", "')}". Pick from ${all.join(', ')}.`)
  return args
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let tests
  try {
    tests = testsFor(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exit(2)
  }
  const files = tests.map(f => join('tests', `${f}.test.mjs`))
  const names = process.env.DOMINUS_FAILED_TESTS
  const reporters = names ? ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${join(import.meta.dirname, '../../scripts/failed-tests.ts')}`, `--test-reporter-destination=${names}`] : []
  const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=1800000', ...reporters, ...files], { cwd: join(import.meta.dirname, '..'), stdio: 'inherit' })
  process.exit(r.status ?? 1)
}
