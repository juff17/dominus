import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { REPO } from '../../harness.mjs'
import { manyLines, notOneOf, quietLog, unclean } from '../clean.mjs'
import { bent, brokenJson, mutated, text } from '../junk.mjs'
import { CLONE_URL, GITLAB_HOST, LOGIN, mrUrl, PROJECT, pullUrl, TEAM_PROJECT } from '../../fixtures/names.ts'

const FIXTURES = join(REPO, 'tests/fixtures/forge')
const MOST_CALLS = 400
const PIPELINE = ['passed', 'failed', 'running', 'pending', 'manual', 'canceled', 'none']
const JOB = ['running', 'success', 'failed', 'canceled', 'skipped', 'manual', 'pending', 'waiting']
const PIPE = [...PIPELINE, 'skipped']
const BRANCH = ['ok', 'behind', 'conflict', 'unknown']
const LINKS = [pullUrl(77), mrUrl(128, TEAM_PROJECT, GITLAB_HOST), 'https://github.com/jd/gizmo/actions/runs/601', 'https://gitlab.example.com/platform/api/-/pipelines/4510', 'gitlab.example.com/platform/api@main', CLONE_URL, 'https://github.com/a%2Fb/pull/1', 'https://github.com/a/b%2F..%2F..%2Fuser/pull/1']
const GIT = ['M\0a.ts\0R100\0old.ts\0new.ts\0D\0gone\0', '1\t2\ta.ts\0-\t-\tpic.png\0' + '3\t0\t\0old\0new\0', '@@ -1,3 +1,4 @@ fn\n a\n-b\n+c\n+d\n e\n']
const WORD_FIELD = /"(status|state|conclusion|source|event|mergeable|mergeStateStatus|reviewDecision|detailed_merge_status)":"\w+"/g
const USER = { login: LOGIN, id: 1 }

const SNAPSHOT = {
  pulls: { state: 'open', merged: false, html_url: pullUrl(77), title: 'Retry', head: { sha: 'a'.repeat(40), ref: 'jd/x', repo: { full_name: PROJECT } }, base: { ref: 'main', repo: { full_name: PROJECT } }, mergeable: true, mergeable_state: 'behind' },
  compare: { behind_by: 2 },
  checkRuns: { check_runs: [{ id: 1, name: 'ci / test', status: 'completed', conclusion: 'failure', html_url: 'u', started_at: '2026-12-26T10:00:00Z', completed_at: '2026-12-26T10:05:00Z' }] },
  status: { total_count: 1, statuses: [{ id: 5, state: 'pending', context: 'legacy', target_url: 'u', created_at: '2026-12-26T10:00:00Z' }] },
  runs: { workflow_runs: [{ id: 9, name: 'ci', status: 'completed', conclusion: 'action_required', html_url: 'u', head_repository: USER, repository: USER }] },
  comments: [{ id: 3, user: USER, body: 'why?\nreally', html_url: 'u' }],
  reviews: [{ id: 4, user: USER, state: 'CHANGES_REQUESTED', body: 'no', html_url: 'u' }],
  graphql: { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: 'c' }, nodes: [{ id: 'T', isResolved: false, path: 'a.ts', line: 3, originalLine: 3, comments: { pageInfo: { hasNextPage: false, endCursor: 'd' }, nodes: [{ databaseId: 8, author: { login: 'amy', __typename: 'User' }, body: 'x', url: 'u' }] } }] } } } } },
  mr: { state: 'opened', web_url: 'https://gitlab.example.com/a/b/-/merge_requests/1', title: 'x', source_branch: 'x', target_branch: 'main', sha: 'b'.repeat(40), source_project_id: 1, target_project_id: 1, detailed_merge_status: 'need_rebase', has_conflicts: false, diverged_commits_count: 3, head_pipeline: { id: 7, ref: 'x', sha: 'b'.repeat(40) } },
  jobs: [{ id: 1, name: 'test', stage: 'test', status: 'failed', web_url: 'u', queued_duration: 3, started_at: '2026-12-26T10:00:00Z', finished_at: '2026-12-26T10:05:00Z', allow_failure: false }],
  bridges: [{ id: 2, name: 'down', stage: 'deploy', status: 'manual', web_url: 'u', downstream_pipeline: { web_url: 'd' } }],
  discussions: [{ id: 'D', notes: [{ id: 6, system: false, author: { username: 'amy' }, body: 'x', position: { new_path: 'a.ts', new_line: 3 }, resolvable: true, resolved: false }] }],
  approvals: { approved_by: [{ user: { username: 'amy' } }] },
}

const PARTS = [[/graphql/, 'graphql'], [/check-runs/, 'checkRuns'], [/\/status\?|\/status$/, 'status'], [/actions\/runs/, 'runs'], [/compare\//, 'compare'], [/issues\/\d+\/comments/, 'comments'], [/\/reviews/, 'reviews'], [/\/pulls\//, 'pulls'], [/\/discussions/, 'discussions'], [/\/approvals/, 'approvals'], [/\/bridges/, 'bridges'], [/\/jobs/, 'jobs'], [/merge_requests/, 'mr']]

function fixtures() {
  const out = new Map([['graphql', JSON.parse(readFileSync(join(FIXTURES, 'gh-graphql.json'), 'utf8').replace(/"@-\d+[mhd]"/g, '"2026-12-26T10:00:00Z"'))]])
  for (const cli of ['gh', 'glab'])
    for (const name of readdirSync(join(FIXTURES, cli))) if (name.endsWith('.json')) out.set(`${cli}/${name}`, JSON.parse(readFileSync(join(FIXTURES, cli, name), 'utf8').replace(/"@-\d+[mhd]"/g, '"2026-12-26T10:00:00Z"')))
  return out
}

function nameOf(args) {
  if (args.includes('graphql')) return 'graphql'
  const [base, query = ''] = (args.at(-1) ?? '').split('?')
  if (args[0] === 'glab' && base === 'merge_requests') return `glab/merge_requests_${/created_by_me/.test(query) ? 'mine' : /assigned_to_me/.test(query) ? 'assigned' : 'review'}.json`
  const more = /scope=tags/.test(query) ? '_tags' : /head_sha=/.test(query) ? '_pr' : ''
  return `${args[0]}/${base.replaceAll('/', '_')}${more}.json`
}

/** @param {import('../rng.mjs').Rng} r @param {string} json */
const oddWords = (r, json) => (r.chance(0.2) ? json.replace(WORD_FIELD, (had, field) => (r.chance(0.2) ? `"${field}":"${r.pick(['constructor', '__proto__', 'toString', ''])}"` : had)) : json)

export async function open() {
  if (!existsSync(FIXTURES)) throw new Error(`${FIXTURES} is gone`)
  const known = fixtures()
  const { forgeClient } = await import('../../../backend/clients/forge/prs.ts')
  const { pipelinesClient } = await import('../../../backend/clients/forge/pipelines.ts')
  const { parsePipeTarget, targetLabel } = await import('../../../backend/clients/forge/pipelines.ts')
  const { parsePrUrl: rowUrl } = await import('../../../backend/core/pr-url.ts')
  const { SetupError, parseTarget } = await import('../../../backend/services/monitors/watchers/pipeline.ts')
  const { gitlabMine, githubMine } = await import('../../../backend/services/monitors/autowatch.ts')
  const { stateOf } = await import('../../../backend/clients/forge/pr-state.ts')
  const { PrGitHub, PrGitLab } = await import('../../../backend/services/monitors/watchers/pr-forge.ts')
  const { report } = await import('../../../backend/services/monitors/watchers/pr.ts')
  const { duration, progress, stages } = await import('../../../backend/services/monitors/watchers/forge.ts')
  const { emitter, isRetryable } = await import('../../../backend/agents/watching/shared.ts')
  const { parsePipelineUrl, parsePrUrl, parseRemote } = await import('../../../backend/core/forge.ts')
  const { parseNameStatus, parseNumstat } = await import('../../../backend/services/approvals/diffs/diff.ts')
  const { excerpt, keptLine } = await import('../../../backend/services/approvals/review.ts')
  const { weakened } = await import('../../../backend/services/approvals/diffs/weakened.ts')
  const { parseStatus } = await import('../../../backend/services/settings/logins.ts')
  const notes = { prs: 0, pipelines: 0, watched: 0, links: 0, git: 0 }
  let shown = ''

  function runner(r) {
    let calls = 0
    const said = []
    const run = async args => {
      if (++calls > MOST_CALLS) throw new Error(`it asked the forge more than ${MOST_CALLS} times`)
      const had = known.get(nameOf(args))
      if (had === undefined || r.chance(0.03)) return { ok: false, out: r.chance(0.3) ? text(r) : '', err: r.pick(['404 Not Found', 'HTTP 429', 'HTTP 401 Bad credentials', text(r)]), exit: 1 }
      const out = brokenJson(r, oddWords(r, JSON.stringify(mutated(r, had, 0.01))))
      said.push(`${args.slice(0, 2).join(' ')} ${args.at(-1)?.slice(0, 80)}\n    ${out}`)
      shown = said.join('\n  ').slice(-6000)
      return { ok: true, out, err: '', exit: 0 }
    }
    return run
  }

  async function prs(r) {
    notes.prs++
    const forge = r.pick(['gh', 'gl'])
    const host = forge === 'gh' ? 'github.com' : GITLAB_HOST
    const watching = r.chance(0.3) ? { authors: ['amy'], repos: [PROJECT], isAnyone: r.chance(0.5) } : undefined
    const got = await forgeClient({ run: runner(r), log: quietLog }).fetch(forge, host, undefined, watching)
    for (const pr of got.prs) {
      const bad = notOneOf(pr.pipeline.state, PIPELINE, 'a PR’s pipeline') || notOneOf(pr.branch.state, BRANCH, 'a PR’s branch') || (typeof pr.title === 'string' && pr.url && pr.number ? '' : 'a PR with no title, link or number')
      if (bad) return bad
    }
    return unclean(got)
  }

  async function pipelines(r) {
    notes.pipelines++
    const isGh = r.chance(0.5)
    const q = isGh
      ? { forge: 'gh', host: 'github.com', me: LOGIN, projects: ['jd/dot-demo', PROJECT], refs: ['main', 'v*'], prs: [{ forge: 'gh', host: 'github.com', project: PROJECT, number: 77, url: pullUrl(77), from: ['mine'] }], started: [PROJECT] }
      : { forge: 'gl', host: GITLAB_HOST, me: LOGIN, projects: [TEAM_PROJECT, 'infra/terraform'], refs: ['main', 'v*'], prs: [{ forge: 'gl', host: GITLAB_HOST, project: 'jd/ci-demo', number: 128, url: 'https://gitlab.example.com/jd/ci-demo/-/merge_requests/128', from: ['mine'] }], started: [TEAM_PROJECT] }
    const client = pipelinesClient({ run: runner(r), log: quietLog })
    const first = await client.fetch(/** @type {any} */ (q))
    const got = r.chance(0.3) ? await client.fetch(/** @type {any} */ (q), first) : first
    for (const p of got.pipes) {
      const bad = notOneOf(p.state, PIPE, 'a pipeline’s state') || p.stages.map(s => notOneOf(s.state, JOB.concat('passed'), 'a stage’s state')).find(Boolean)
      if (bad) return bad
    }
    return unclean(got)
  }

  async function watched(r) {
    notes.watched++
    const isGh = r.chance(0.5)
    let calls = 0
    const call = async args => {
      if (++calls > MOST_CALLS) throw new Error(`it asked the forge more than ${MOST_CALLS} times`)
      const part = PARTS.find(([re]) => /** @type {RegExp} */ (re).test(args.includes('graphql') ? 'graphql' : args.at(-1)))?.[1]
      const out = brokenJson(r, oddWords(r, JSON.stringify(mutated(r, SNAPSHOT[/** @type {string} */ (part)] ?? {}, 0.015))))
      shown = `${shown}\n  ${args.at(-1)?.slice(0, 80)}\n    ${out}`.slice(-6000)
      return out
    }
    shown = ''
    const forge = isGh ? new PrGitHub('github.com', PROJECT, quietLog, call) : new PrGitLab(GITLAB_HOST, 'a/b', quietLog, call)
    const lines = []
    try {
      const write = emitter(quietLog, line => void lines.push(line))
      const say = { emit: write, quiet: write }
      const state = /** @type {any} */ ({ comments: new Set(), events: new Set(), resolved: new Set() })
      for (let i = 0; i < 2; i++) {
        const snap = await forge.snapshot(1)
        report(snap, state, LOGIN, 30, say, () => {})
        const groups = stages(snap.checks)
        progress(groups)
        duration(snap.checks)
      }
    } catch (err) {
      if (!isRetryable(err)) throw err
    }
    const odd = lines.find(l => manyLines(l) || !/^\[[a-z-]+\] /.test(l))
    return odd === undefined ? '' : `the watcher printed an event that is not one line: ${JSON.stringify(odd)}`
  }

  function watchTarget(url) {
    try {
      return parseTarget(url)[0].project
    } catch (err) {
      if (!(err instanceof SetupError)) throw err
      return undefined
    }
  }

  function links(r) {
    notes.links++
    const url = r.chance(0.9) ? bent(r, r.pick(LINKS), ['/', '%2F', '..', '?', '#', '%3F', '%23', '@', ':', '/pull/', '/-/']) : text(r)
    shown = url
    const target = parsePipeTarget(url)
    for (const project of [parsePrUrl(url)?.repo.project, parsePipelineUrl(url)?.repo.project, rowUrl(url)?.repo, target?.project, watchTarget(url)]) {
      if (project === undefined) continue
      if (/[?#%\s\p{Cc}]/u.test(project) || project.split('/').some(p => p === '' || p === '.' || p === '..')) return `took ${JSON.stringify(project)} for a project, which leads elsewhere in the forge’s API`
    }
    if (target && typeof targetLabel(target) !== 'string') return 'a pipeline with no label'
    parseRemote(url)
    return unclean(target)
  }

  function git(r) {
    notes.git++
    const said = bent(r, r.pick(GIT), ['\0', '\t', '\n', '@@ -1 +1 @@', '+', '-', 'R100', 'C'])
    shown = said
    const files = parseNameStatus(said)
    if (files.some(f => typeof f.path !== 'string' || f.path === '')) return 'a changed file with no path'
    if ([...parseNumstat(said)].some(([path, c]) => typeof path !== 'string' || !Number.isFinite(c.add + c.del))) return 'a count with no file, or no number'
    const line = r.int(9)
    keptLine(said, line, r.pick(['new', 'old']))
    excerpt(said, line, r.pick(['new', 'old']))
    weakened([{ path: r.pick(['a.test.ts', 'scripts/ratchets/comments.txt', 'biome.json']), before: r.chance(0.8) ? said : null, after: r.chance(0.8) ? bent(r, said, ['test(', 'assert.', '.skip', 'timeout: 9']) : null }])
    parseStatus(bent(r, "github.com\n  ✓ Logged in to github.com account jd (keyring)\n  - Active account: true\n  - Token scopes: 'gist', 'repo'\n"))
    const own = [...known.values()]
    const answer = mutated(r, r.pick(own), 0.05)
    return unclean([gitlabMine(answer, 'h', 'p', LOGIN), githubMine(answer, 'h', 'p', LOGIN), stateOf(r.pick(['gh', 'gl']), answer)])
  }

  return { shown: () => shown, notes: () => notes, run: async r => (await r.pick([prs, pipelines, watched, links, git])(r)) || null }
}
