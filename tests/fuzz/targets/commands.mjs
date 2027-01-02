import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { BIN } from '../../harness.mjs'
import { manyLines } from '../clean.mjs'
import { bent, text } from '../junk.mjs'
import { pullUrl } from '../../fixtures/names.ts'

const SCRIPT_CHANCE = 0.004
const WATCH_CHANCE = 0.04
const QUICK_MS = 2000
const SPAWN_MS = 20_000
const TODO = ['add', 'list', 'done', 'undo', 'rm', 'edit', 'repos', 'help', 'file', 'constructor']
const FLAGS = ['--cat', '--cat=bug', '--type', '--type=none', '--note', '--dir', '--dir=none', '--by', '--by=claude', '--filing', '--title', '--all', '--done', '--json', '--retry', '--image', '--', '--constructor', '--__proto__=x']
const WORDS = ['abc', 'ab', 'fix it', 'bug', 'constructor', '/nowhere', '.', 'you']
const WATCH = ['--once', '--session', '--session=x', '--interval', '--interval=5', '-C', '--stuck-after', '--set', 'worktree=/x', 'lease_sha=abc', '--until', '--forge=github', pullUrl(77), 'https://github.com/jd/gizmo/actions/runs/601', 'gitlab.example.com/a/b@main', 'https://gitlab.example.com/a/b/-/merge_requests/1', '-h', '--']
const LOGS = ['docker', 'k8s', '--context', 'prod', '-n', 'payments', '--deployment', 'web', '-l', 'app=web', '--match', 'boom', '--since', '5m', '--dedup', '3', 'web', '--only-match', '--kubeconfig=/x']
const RUNS = ['use', 'version', 'rollback', 'help', '--help', 'constructor', 'restrat']
const STAMP = 1_700_000_000_000
const ITEMS = { v: 1, items: [{ id: 'abc', title: 'one', cat: 'bug', note: 'n', by: 'you', created: STAMP, done: null, root: '/w', repo: 'w' }, { id: 'abd', title: 'two', cat: 'docs', note: '', by: 'you', created: STAMP, done: null, root: '/w', repo: 'w' }] }

export async function open(root) {
  const todos = String(process.env.TODO_FILE)
  const { main: todo } = await import('../../../backend/bin/lib/todo-cli.ts')
  const { load } = await import('../../../backend/services/workspace/todos/store.ts')
  const { changeTodo } = await import('../../../backend/services/workspace/todos/changes.ts')
  const book = { load: async () => load(), change: async c => changeTodo(c) }
  const { main: env } = await import('../../../backend/bin/lib/env-cli.ts')
  const { testEnvDir } = await import('../../../backend/agents/test-env.ts')
  const { main: watch } = await import('../../../backend/services/monitors/watchers/watch-cli.ts')
  const { parseLogs } = await import('../../../backend/services/logs/watch/logs.ts')
  const { parseSince } = await import('../../../backend/services/logs/watch/logs-filter.ts')
  const { Usage } = await import('../../../backend/agents/watching/args.ts')
  const { main: dominus } = await import('../../../backend/release/cli.ts')
  const run = join(root, 'run', 'agent-hub')
  const notes = { todo: 0, env: 0, watch: 0, logs: 0, dominus: 0, scripts: 0 }
  let shown = ''
  let limit = QUICK_MS
  const argv = (r, words, most = 7) => Array.from({ length: r.int(most) }, () => (r.chance(0.8) ? r.pick(words) : r.chance(0.5) ? bent(r, r.pick(words)) : text(r)))
  const isMistake = err => err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError

  async function todoCase(r) {
    notes.todo++
    mkdirSync(join(todos, '..'), { recursive: true })
    writeFileSync(todos, JSON.stringify(ITEMS))
    const args = [r.pick(TODO), ...argv(r, [...FLAGS, ...WORDS])]
    shown = JSON.stringify(args)
    const code = await todo(args, 'dominus-todo', book)
    if (code !== 0 && code !== 1) return `ended with ${code}`
    const after = JSON.parse(readFileSync(todos, 'utf8'))
    if (!Array.isArray(after.items) || after.items.some(i => typeof i.id !== 'string' || typeof i.title !== 'string' || !i.title.trim())) return 'left a todo with no id or title'
    if (['list', 'repos', 'help'].includes(args[0]) && JSON.stringify(after) !== JSON.stringify(ITEMS)) return `${args[0]} changed the list`
    return after.items.length < ITEMS.items.length && args[0] !== 'rm' ? `${args[0]} removed a todo` : ''
  }

  async function envCase(r) {
    notes.env++
    const id = r.pick(['abc123', '../x', '..', '/etc', '', text(r)])
    const args = r.chance(0.5) ? ['--run', id, '--', 'true'] : argv(r, ['--run', '--', 'true', '-x'])
    shown = JSON.stringify(args)
    const dir = testEnvDir(id)
    if (dir !== null && (!dir.startsWith(`${run}/`) || dir.includes('/..'))) return `reads an environment from ${JSON.stringify(dir)}`
    const err = new PassThrough()
    const code = await env(args, {}, { out: new PassThrough(), err })
    return code === 2 && String(err.read() ?? '').length > 0 ? '' : `ran a command with no environment, or said nothing (${code})`
  }

  async function watchCase(r) {
    notes.watch++
    const args = ['--once', ...argv(r, WATCH)]
    shown = JSON.stringify(args)
    const said = []
    try {
      const code = await watch(args, { write: line => void said.push(line), sleep: async () => {} })
      if (![0, 2].includes(code)) return `ended with ${code}`
    } catch (err) {
      if (isMistake(err)) throw err
    }
    const odd = said.find(manyLines)
    return odd === undefined ? '' : `printed an event that is not one line: ${JSON.stringify(odd)}`
  }

  function logsCase(r) {
    notes.logs++
    const args = [r.pick(['docker', 'k8s', 'k8s', text(r)]), ...argv(r, LOGS, 10)]
    shown = JSON.stringify(args)
    try {
      const parsed = parseLogs(args)
      if (parsed.source === 'k8s' && (typeof parsed.context !== 'string' || typeof parsed.namespace !== 'string')) return 'watches Kubernetes with no context or namespace'
      parseSince(parsed.since)
    } catch (err) {
      if (isMistake(err) && !(err instanceof Usage)) throw err
    }
    return ''
  }

  async function dominusCase(r) {
    notes.dominus++
    const args = [r.pick(RUNS), ...argv(r, ['release', 'dev', '1.2.3', '../..', '--daemon'], 3)]
    shown = JSON.stringify(args)
    const code = await dominus(args)
    if (![0, 1, 2].includes(code)) return `ended with ${code}`
    return readdirSync(join(root, 'install')).length ? 'changed an install that has no release' : ''
  }

  function scripts(r) {
    notes.scripts++
    const name = r.pick(['dominus-attach', 'dominus-term', 'dominus-watch-logs', 'dominus-watch-pr', 'dominus-env', 'dominus-logs-gate', 'dominus-session-hook', 'dominus-turn', 'dominus-hook'])
    const args = Array.from({ length: r.int(4) }, () => r.pick(['a1', '../../x', '$(touch ran)', '`touch ran`', '; touch ran', text(r).replaceAll('\0', '').slice(0, 5000)]))
    shown = JSON.stringify([name, ...args])
    const work = join(root, 'work')
    const was = [readdirSync(root).sort(), readdirSync(work).sort()].join()
    const ran = spawnSync(join(BIN, name), args, { cwd: work, input: r.pick(['', '{}', text(r)]), encoding: 'utf8', timeout: 20_000, env: { ...process.env, PATH: `${join(root, 'bin')}:${join(process.execPath, '..')}:/usr/bin:/bin` } })
    if (ran.signal) return `${name} never ended`
    if ([readdirSync(root).sort(), readdirSync(work).sort()].join() !== was) return `${name} wrote outside its folders`
    if (['dominus-session-hook', 'dominus-turn'].includes(name) && (ran.status !== 0 || typeof JSON.parse(ran.stdout) !== 'object')) return `${name} did not answer with JSON and exit 0`
    if (name === 'dominus-logs-gate' && ran.status !== 2) return `${name} let a call through without a role`
    for (const f of readdirSync(run)) if (f.endsWith('.lock')) rmSync(join(run, f))
    return ''
  }

  return {
    shown: () => shown,
    limitMs: () => limit,
    notes: () => notes,
    run: async r => {
      const pick = r.next()
      const kind = pick < SCRIPT_CHANCE ? scripts : pick < SCRIPT_CHANCE + WATCH_CHANCE ? watchCase : r.pick([todoCase, envCase, logsCase, logsCase, dominusCase])
      limit = kind === scripts || kind === watchCase ? SPAWN_MS : QUICK_MS
      return (await kind(r)) || null
    },
  }
}
