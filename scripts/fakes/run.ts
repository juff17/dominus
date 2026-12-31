import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { list } from '../../backend/core/coerce.ts'
import { type JsonRecord, rec, str } from '../../backend/core/json.ts'
import { run } from '../../backend/core/proc.ts'
import { containers, inspect } from '../../backend/services/logs/docker.ts'
import { githubArgs } from '../../backend/clients/forge/prs.ts'
import { dockerState } from '../../backend/services/logs/watch/logs-docker.ts'
import { PrGitHub } from '../../backend/services/monitors/watchers/pr-forge.ts'
import { type Cli, type Enums, REAL, type Read, type Real, differences, loadShapes } from './shape.ts'

const REPO = 'cli/cli'
const PROJECT = encodeURIComponent('gitlab-org/cli')
const HOST = { gh: 'github.com', glab: 'gitlab.com' } as const
const SAMPLES = 4
const DOCKER_STATES = ['created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead']
const GITHUB_ENUMS = ['CheckStatusState', 'CheckConclusionState', 'MergeStateStatus', 'PullRequestReviewDecision', 'StatusState', 'MergeableState', 'PullRequestReviewState']
const GITLAB_ENUMS = ['PipelineStatusEnum', 'CiJobStatus', 'DetailedMergeStatus']
const HELP: Record<string, string[]> = {
  'gh api': ['gh', 'api', '--help'],
  'glab api': ['glab', 'api', '--help'],
  'gh auth status': ['gh', 'auth', 'status', '--help'],
  'glab auth status': ['glab', 'auth', 'status', '--help'],
  'docker ps': ['docker', 'ps', '--help'],
  'docker inspect': ['docker', 'inspect', '--help'],
  'docker logs': ['docker', 'logs', '--help'],
  'kubectl get': ['kubectl', 'get', '--help'],
  'kubectl logs': ['kubectl', 'logs', '--help'],
  'kubectl config get-contexts': ['kubectl', 'config', 'get-contexts', '--help'],
  'kubectl options': ['kubectl', 'options'],
}

type Answer = { exit: number; out: string; err: string }
type Env = Record<string, string | undefined>
const ask = ([cmd, ...args]: string[], env: Env = process.env): Promise<Answer> =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { encoding: 'utf8', maxBuffer: 128 << 20, timeout: 45_000, env: { ...env, NO_COLOR: '1' } as NodeJS.ProcessEnv }, (err, out, said) => {
      if (err && typeof err.code !== 'number') reject(new Error(`${cmd} ${args.slice(0, 2).join(' ')}: ${err.message}`))
      else resolve({ exit: err ? Number(err.code) : 0, out, err: said })
    }),
  )

const api = (cli: Cli, path: string, env?: Env): Promise<Answer> => ask([cli, 'api', '--hostname', HOST[cli], path], env)

async function read(cli: Cli, path: string): Promise<unknown> {
  const r = await api(cli, path)
  if (r.exit) throw new Error(`${cli} api ${path}: ${r.err.trim()}`)
  return JSON.parse(r.out)
}

async function graphql(cli: Cli, args: string[]): Promise<JsonRecord> {
  const r = await ask([cli, ...args])
  if (r.exit) throw new Error(`${cli} graphql: ${r.err.trim()}`)
  return rec(JSON.parse(r.out))
}

const flagsIn = (help: string): string[] => [...new Set([...help.matchAll(/^\s+(?:(-\w),\s+)?(--[\w-]+)/gm)].flatMap(m => [m[1], m[2]].filter(Boolean)))].sort()

async function flags(): Promise<Record<string, string[]>> {
  const all = await Promise.all(Object.entries(HELP).map(async ([name, cmd]) => [name, flagsIn((await ask(cmd)).out)] as const))
  for (const [name, found] of all) if (!found.length) throw new Error(`${name} --help lists no flags this can read`)
  return Object.fromEntries(all)
}

async function errors(): Promise<Real['errors']> {
  const empty = mkdtempSync(join(tmpdir(), 'dominus-fakes-'))
  const out = { PATH: process.env.PATH, HOME: empty, GH_CONFIG_DIR: empty, GLAB_CONFIG_DIR: empty, XDG_CONFIG_HOME: empty }
  try {
    const [ghMissing, glabMissing, ghOut, glabOut] = await Promise.all([api('gh', `repos/${REPO}-gone`), api('glab', `${`projects/${PROJECT}`}-gone`, out), api('gh', 'user', out), api('glab', 'user', out)])
    return { 'gh missing': ghMissing, 'glab missing': glabMissing, 'gh logged out': ghOut, 'glab logged out': glabOut }
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
}

const valuesOf = (type: unknown): string[] => list(rec(type).enumValues).map(v => str(rec(v).name)).sort()

async function enums(): Promise<Enums> {
  const github = await Promise.all(
    GITHUB_ENUMS.map(async name => [name, valuesOf(rec((await graphql('gh', ['api', 'graphql', '--hostname', HOST.gh, '-f', `query=query{type:__type(name:"${name}"){enumValues{name}}}`])).data).type)] as const),
  )
  const schema = rec(rec((await graphql('glab', ['api', 'graphql', '--hostname', HOST.glab, '-f', `query=query{type:__type(name:"${GITLAB_ENUMS[0]}"){enumValues{name}}}`])).data).__schema)
  const gitlab = GITLAB_ENUMS.map(name => [name, valuesOf(list(schema.types).find(t => rec(t).name === name))] as const)
  for (const [name, values] of [...github, ...gitlab]) if (!values.length) throw new Error(`no values for ${name}`)
  return { github: Object.fromEntries(github), gitlab: Object.fromEntries(gitlab) }
}

type Names = Record<string, string>

async function githubNames(): Promise<Names[]> {
  const [runs, pulls] = await Promise.all([read('gh', `repos/${REPO}/actions/runs?per_page=${SAMPLES}`), read('gh', `repos/${REPO}/pulls?state=closed&sort=popularity&direction=desc&per_page=50`)])
  const ids = list(rec(runs).workflow_runs).map(r => String(rec(r).id))
  const merged = list(pulls).map(rec).filter(p => p.merged_at)
  return ids.map((run, i) => ({ repo: REPO, run, pull: String(merged[i].number), sha: str(rec(merged[i].head).sha), base: str(rec(merged[i].base).ref) }))
}

async function gitlabNames(): Promise<Names[]> {
  const [mrs, pipelines] = await Promise.all([read('glab', `projects/${PROJECT}/merge_requests?state=opened&per_page=${SAMPLES}`), read('glab', `projects/${PROJECT}/pipelines?per_page=${SAMPLES}`)])
  return Promise.all(
    list(pipelines).map(rec).map(async (p, i) => {
      const [job] = list(await read('glab', `projects/${PROJECT}/pipelines/${p.id}/jobs?per_page=1`))
      return { project: PROJECT, pipeline: String(p.id), sha: str(p.sha), mr: String(rec(list(mrs)[i]).iid), job: String(rec(job).id ?? 0) }
    }),
  )
}

const QUERIES: Record<string, (n: Names) => string[]> = {
  prs: () => githubArgs(HOST.gh).map(a => a.replace(/^mine=.*/, `mine=repo:${REPO} is:pr is:merged review:approved`).replace(/^(review|reviewed|assigned)=.*/, `$1=repo:${REPO} is:pr is:open`).replaceAll('type: ISSUE, first: 50', 'type: ISSUE, first: 5')),
  threads: n => ['api', 'graphql', '--hostname', HOST.gh, '-f', `query=${PrGitHub.THREADS_QUERY}`, '-f', `owner=${REPO.split('/')[0]}`, '-f', `name=${REPO.split('/')[1]}`, '-F', `number=${n.pull}`],
}

type Compared = { name: string; differences: string[]; note: string }

async function compare(cli: Cli, name: string, r: Read, all: Names[], real: Pick<Real, 'enums'>): Promise<Compared> {
  const found = new Set<string>()
  const empties: Set<string>[] = []
  const query = r.query ? QUERIES[r.query] : undefined
  const asked = query ? [...new Set(all.map(n => query(n).join('\n')))].map(a => a.split('\n')) : []
  const paths = [...new Set(all.map(n => (r.read ?? '').replace(/\{(\w+)\}/g, (_, k: string) => n[k])))]
  const answers = query ? await Promise.all(all.slice(0, r.query === 'prs' ? 1 : asked.length).map(async n => ({ exit: 0, err: '', out: JSON.stringify(await graphql(cli, query(n))) }))) : await Promise.all(paths.map(p => api(cli, p)))
  for (const a of answers) {
    if (a.exit && r.needsLogin && /\b401\b/.test(a.err)) return { name, differences: [], note: `not compared: run ${cli} auth login --hostname ${HOST[cli]} first` }
    if (a.exit) {
      found.add(a.err.trim())
      continue
    }
    const empty = new Set<string>()
    for (const d of differences(JSON.parse(a.out), r.shape, { parts: SHAPES.parts, enums: real.enums, isFake: false, empty })) found.add(d)
    empties.push(empty)
  }
  const unseen = [...(empties[0] ?? [])].filter(e => empties.every(x => x.has(e)))
  return { name, differences: [...found], note: unseen.length ? `no sample of ${unseen.join(', ')}` : '' }
}

async function docker(): Promise<Compared> {
  const name = 'docker ps and inspect'
  const up = await run(['docker', 'ps', '-q'], { timeout: 10_000 })
  if (!up.ok) return { name, differences: [], note: 'not compared: docker isn’t running' }
  const [first] = await containers({ run })
  if (!first) return { name, differences: [], note: 'not compared: docker has no container' }
  const [seen, state] = await Promise.all([inspect({ run }, [first.id]), dockerState(first.id)])
  const got = [/^[0-9a-f]{64}$/.test(first.id), DOCKER_STATES.includes(first.state), seen.get(first.id)?.status === first.state, state?.status === first.state, /^\d+$/.test(state?.exit ?? '')]
  return { name, differences: got.every(Boolean) ? [] : ['a container’s id, state or exit code isn’t read as docker prints it'], note: '' }
}

const SHAPES = loadShapes()
const isWrite = process.argv.includes('--write')
const version = async (cli: string, ...args: string[]): Promise<string> => /\d+\.\d+\.\d+/.exec((await ask([cli, ...args])).out)?.[0] ?? ''

const [flagsNow, errorsNow, enumsNow, gh, glab, dockerVersion, kubectl, githubSamples, gitlabSamples] = await Promise.all([
  flags(),
  errors(),
  enums(),
  version('gh', '--version'),
  version('glab', '--version'),
  version('docker', '--version'),
  version('kubectl', 'version', '--client'),
  githubNames(),
  gitlabNames(),
])
const now: Real = { compared: new Date().toISOString().slice(0, 10), versions: { gh, glab, docker: dockerVersion, kubectl }, flags: flagsNow, errors: errorsNow, enums: enumsNow }

const results = await Promise.all([docker(), ...(['gh', 'glab'] as const).flatMap(cli => Object.entries(SHAPES[cli]).map(([name, r]) => compare(cli, `${cli} ${name}`, r, cli === 'gh' ? githubSamples : gitlabSamples, now)))])
for (const r of results) {
  console.log(`${r.differences.length ? 'DIFFERS' : r.note.startsWith('not') ? 'skipped' : 'ok     '} ${r.name}${r.note ? ` (${r.note})` : ''}`)
  for (const d of r.differences.slice(0, 20)) console.log(`          ${d}`)
}
if (isWrite) {
  writeFileSync(REAL, `${JSON.stringify(now, null, 2)}\n`)
  console.log(`wrote ${REAL}`)
}
if (results.some(r => r.differences.length)) {
  console.error('Real answers differ from tests/fixtures/forge/shapes.json. Fix the shape, then the code that reads it and the fakes ./test.sh contract names.')
  process.exitCode = 1
}
