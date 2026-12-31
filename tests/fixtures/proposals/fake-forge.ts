import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type RunResult, run } from '../../../backend/core/proc.ts'
import type { Clock, Exec } from '../../../backend/services/approvals/types.ts'

import { FLAGS, writeProblem } from '../forge/writes.ts'

export type Call = { cli: string; method: string; path: string; argv: string[]; fields: Record<string, string>; json?: unknown }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const ok = (out: string): RunResult => ({ ok: true, out, err: '', exit: 0 })
const failed = (exit: number, err: string): RunResult => ({ ok: false, out: '', err, exit })

export function fakeForge(routes: Record<string, unknown> = {}) {
  const calls: Call[] = []
  const MISSING = Symbol('missing')
  function answer([cli = '', ...argv]: string[]): RunResult {
    const rest = argv[0] === 'api' ? argv.slice(1) : argv
    let method = 'GET'
    let path: string | null = null
    const fields: Record<string, string> = {}
    let json: unknown
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]
      if (a.startsWith('-') && !FLAGS.includes(a)) return failed(1, `unknown flag: ${a}`)
      if (a === '--input') {
        json = JSON.parse(readFileSync(rest[i + 1], 'utf8'))
        i++
      } else if (a === '-H' || a === '--header') i++
      else if (a === '--hostname' || a === '-X' || a === '--method') {
        if (a !== '--hostname') method = rest[i + 1]
        i++
      } else if (a === '-f' || a === '-F' || a === '--raw-field' || a === '--field') {
        const kv = rest[i + 1]
        const at = kv.indexOf('=')
        fields[at < 0 ? kv : kv.slice(0, at)] = at < 0 ? '' : kv.slice(at + 1)
        i++
      } else if (path === null) path = a
    }
    calls.push({ cli, method, path: path ?? '', argv, fields, ...(json === undefined ? {} : { json }) })
    let r: unknown = MISSING
    for (const key of [`${method} ${path}`, path ?? '']) {
      if (Object.hasOwn(routes, key)) {
        r = routes[key]
        break
      }
    }
    if (r === MISSING && path) {
      const m = /^(.*?)[?&]per_page=100&page=(\d+)$/.exec(path)
      if (m && m[2] === '1') {
        if (Object.hasOwn(routes, `${method} ${m[1]}`)) r = routes[`${method} ${m[1]}`]
        else if (Object.hasOwn(routes, m[1])) r = routes[m[1]]
      } else if (m) r = []
    }
    if (method !== 'GET') {
      const problem = writeProblem(cli, method, path ?? '', [...new Set([...Object.keys(fields), ...(isObject(json) ? Object.keys(json) : [])])])
      if (problem) throw new Error(problem)
    }
    if (r === MISSING) return method === 'GET' ? failed(1, `HTTP 404: Not Found (fake: no route for ${path})`) : ok('')
    if (isObject(r) && '_exit' in r) return failed(Number(r._exit), String(r._stderr ?? ''))
    if (isObject(r) && '_raw' in r) return ok(String(r._raw))
    return ok(`${JSON.stringify(r)}\n`)
  }
  return {
    routes,
    calls,
    answer,
    serve: (more: Record<string, unknown>) => Object.assign(routes, more),
    reset: () => calls.splice(0),
    posts: () => calls.filter(c => c.method === 'POST'),
    paths: () => calls.map(c => [c.cli, c.method, c.path]),
  }
}

export type FakeForge = ReturnType<typeof fakeForge>

export const GIT_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}

const gitEnv = (): Record<string, string | undefined> => {
  const env: Record<string, string | undefined> = { ...process.env, ...GIT_ENV }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete env[k]
  return env
}

export function execWith(forge: FakeForge): Exec & { argv: string[][] } {
  const argv: string[][] = []
  const exec = async (args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<RunResult> => {
    argv.push(args)
    if (args[0] === 'gh' || args[0] === 'glab') return forge.answer(args)
    if (args[0] === 'git') return run(args, { ...(opts.cwd ? { cwd: opts.cwd } : {}), timeout: opts.timeoutMs, env: gitEnv() })
    return failed(127, `spawn ${args[0]} ENOENT`)
  }
  return Object.assign(exec, { argv })
}

export const clock = (left = 170): Clock => ({
  left: () => left,
  inTime: what => {
    if (left < 90) throw new Error(`Ran out of time before ${what}; nothing was sent`)
  },
})

export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: gitEnv() as NodeJS.ProcessEnv })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

export function gitRepo(root: string, local = 'babysit-PR91'): { remote: string; clone: string; lease: string } {
  const remote = join(root, 'remote.git')
  const clone = join(root, 'clone')
  git(root, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'clone', '-q', remote, clone)
  writeFileSync(join(clone, 'cache.py'), 'ttl = 300\n')
  git(clone, 'add', '.')
  git(clone, 'commit', '-qm', 'base')
  git(clone, 'push', '-q', 'origin', 'HEAD:feat')
  const lease = git(clone, 'rev-parse', 'HEAD')
  git(clone, 'checkout', '-qb', local)
  for (const [i, text] of ['ttl = 300\nvalid = True\n', 'cache_ttl_seconds = 300\nvalid = True\n'].entries()) {
    writeFileSync(join(clone, 'cache.py'), text)
    git(clone, 'commit', '-qam', `fix ${i}`)
  }
  return { remote, clone, lease }
}
