// The open kind, ticket-work's: push a worktree's branch and open a PR
// (GitHub) or MR (GitLab) for it against the repo's default branch. There is
// no PR yet, so unlike babysit.ts's push it names the repo by the worktree's
// remote, and the lease is the branch as the remote has it now, or none.
//
// Approving pushes exactly the commits shown, then opens the PR with the
// title and body shown (the body may be edited first). A push the remote
// rejects opens nothing. A push that went out before opening failed is not
// pushed again on a retry: the retry only opens the PR.

import { isAbsolute, join } from 'node:path'
import { existsSync, statSync } from 'node:fs'

import { type ForgeKind, type Repo, api, forHost, parseRemote, repoAt } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'
import { type CommitInfo, checksOf, commitInfo, lfsFirst, midRebase, pushArgs, pushCommand, remoteHead } from './babysit.ts'
import { headed, subjectOf } from './headline.ts'
import { type Caller, type Sender, GitError, call, git, proj, proposing, running, send, text, words } from './forge.ts'
import type { Kind, PrInfo, ProposeCx, Ran, RunCx, Stored, Who } from './types.ts'
import { ProposeError } from './types.ts'

const invalid = (message: string, field = ''): ProposeError => new ProposeError(422, 'invalid', message, field)

// A remote by its name: never an option, a path or a URL.
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
// GitHub's limit for a PR's title; GitLab's is the same.
const TITLE_MOST = 255

const plural = (n: number): string => (n !== 1 ? 's' : '')

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const noun = (f: Pick<Repo, 'kind'>): string => (f.kind === 'github' ? 'PR' : 'MR')

// ------------------------------------------------------------ the repo

// The forge the remote's URL names. A self-managed host whose name doesn't
// say needs the agent to name it.
async function repoOf(cx: Caller, wt: string, remote: string, forge: unknown): Promise<Repo> {
  const url = await git(cx, wt, 'remote', 'get-url', '--', remote)
  const [host, project] = parseRemote(url)
  if (!host || !project.includes('/')) throw invalid(`The remote ${remote} (${url}) isn't a GitHub or GitLab repo`, 'remote')
  if (forge !== undefined && forge !== null && forge !== 'github' && forge !== 'gitlab') throw invalid('forge must be github or gitlab', 'forge')
  const kind: ForgeKind | null = (forge as ForgeKind | undefined) ?? forHost(host)
  if (!kind) throw invalid(`Can't tell whether ${host} is GitHub or GitLab: pass forge`, 'forge')
  return repoAt(kind, host, project)
}

async function defaultBranch(cx: Caller, f: Repo): Promise<string> {
  const v = rec(await api(call(cx), f, f.kind === 'github' ? `repos/${f.project}` : proj(f)))
  const base = str(v.default_branch)
  if (!base) throw invalid(`${f.cli} named no default branch for ${f.project}`)
  return base
}

// The open PR or MR from this branch, if there is one: its link.
export async function openFor(cx: Caller, f: Repo, branch: string): Promise<string> {
  const b = encodeURIComponent(branch)
  const path =
    f.kind === 'github'
      ? `repos/${f.project}/pulls?state=open&head=${encodeURIComponent(f.project.split('/')[0])}:${b}`
      : `${proj(f)}/merge_requests?state=opened&source_branch=${b}`
  const list = await api(call(cx), f, path)
  const first = Array.isArray(list) ? rec(list[0]) : {}
  return str(first.html_url || first.web_url)
}

const prOf = (f: Repo, branch: string): PrInfo => ({
  key: `${f.host}/${f.project}@${branch}`,
  // Nothing to link to until it's opened.
  url: '',
  host: f.host,
  project: f.project,
  number: '',
  forge: f.kind,
  repo: f.project.split('/').at(-1) ?? f.project,
  ref: branch,
})

// ------------------------------------------------------------ proposing

function textOf(req: Record<string, unknown>, field: 'title' | 'body'): string {
  const v = req[field]
  if (typeof v !== 'string' || !v.trim()) throw invalid(`${field} must be text`, field)
  if (field === 'title' && (/[\r\n]/.test(v) || v.length > TITLE_MOST)) throw invalid(`title must be one line of at most ${TITLE_MOST} characters`, 'title')
  return field === 'title' ? v.trim() : v
}

async function buildOpen(req: Record<string, unknown>, _who: Who, cx: ProposeCx) {
  const title = textOf(req, 'title')
  const body = textOf(req, 'body')
  const checks = checksOf(req.checks).map(c => ({ name: c.name, ok: c.isOk === true }))
  const wt = req.worktree
  if (typeof wt !== 'string' || !isAbsolute(wt)) throw invalid('worktree must be the absolute path of the git worktree to push from', 'worktree')
  if (!isDir(wt) || !existsSync(join(wt, '.git'))) throw new ProposeError(422, 'not-a-worktree', `${wt} isn't a git worktree's folder (it has no .git)`, 'worktree')
  const remote = req.remote === undefined || req.remote === null || req.remote === '' ? 'origin' : req.remote
  if (typeof remote !== 'string' || !REMOTE_NAME.test(remote) || !words(await git(cx, wt, 'remote')).includes(remote))
    throw invalid(`${JSON.stringify(remote)} isn't one of the worktree's remotes (git remote)`, 'remote')
  const f = await repoOf(cx, wt, remote, req.forge)
  const branch = await git(cx, wt, 'branch', '--show-current')
  if (!branch || (await midRebase(cx, wt))) throw invalid('The worktree is in the middle of a rebase, or on no branch: finish it or abort it first', 'worktree')
  const base = await defaultBranch(cx, f)
  if (branch === base) throw invalid(`${branch} is the default branch: commit on the ticket's own branch`, 'worktree')
  const open = await openFor(cx, f, branch)
  if (open) throw invalid(`${open} is already open for ${branch}: propose a push to it with propose_push`, 'worktree')
  if (await git(cx, wt, 'status', '--porcelain', '--untracked-files=no')) throw invalid('The worktree has uncommitted changes; commit or drop them first', 'worktree')
  const baseRef = `refs/remotes/${remote}/${base}`
  try {
    await git(cx, wt, 'rev-parse', '--verify', '--quiet', baseRef)
  } catch (e) {
    if (e instanceof GitError) throw invalid(`The worktree has no ${remote}/${base}: run git fetch ${remote} first`, 'worktree')
    throw e
  }
  const head = await git(cx, wt, 'rev-parse', 'HEAD')
  const shas = words(await git(cx, wt, 'rev-list', '--reverse', head, '--not', baseRef))
  if (!shas.length) throw invalid(`Nothing to open: ${branch} has no commits past ${remote}/${base}`, 'worktree')
  const commits: CommitInfo[] = []
  for (const sha of shas) commits.push(await commitInfo(cx, wt, sha))
  // What the diff is shown from: where the branch left the base.
  const from = await git(cx, wt, 'merge-base', baseRef, head)
  // The branch as the remote has it: the push may only move it forward.
  const lease = await remoteHead(cx, wt, remote, branch)
  if (lease && lease !== head) {
    try {
      await git(cx, wt, 'merge-base', '--is-ancestor', lease, head)
    } catch (e) {
      if (!(e instanceof GitError)) throw e
      throw invalid(
        e.code === 1 ? `${remote}/${branch} has commits ${branch} doesn't: pull or rebase them in first` : `${remote}/${branch} is at ${lease.slice(0, 7)}, which the worktree doesn't have: run git fetch ${remote} first`,
        'worktree',
      )
    }
  }
  const plan = { worktree: wt, remote, branch, local: branch, base, from, lease, head, commits, checks, removes: [] }
  return {
    kind: 'open',
    ...headed({ subject: subjectOf(branch, prOf(f, branch)), action: `Open ${noun(f)}`, detail: title }),
    key: 'open',
    pr: prOf(f, branch),
    ...plan,
    pr_title: title,
    body,
    command: pushCommand(plan),
    where: `${prOf(f, branch).repo} ${branch} → ${base}`,
  }
}

// ------------------------------------------------------------ reviewing

type Where = { worktree?: unknown; remote?: unknown; base?: unknown; head?: unknown; [field: string]: unknown }
const baseRefOf = (p: Where): string => `refs/remotes/${text(p.remote) || 'origin'}/${text(p.base)}`

// An open's review as the base is now, rather than as it was when it was
// proposed: the commits past <remote>/<base> and where the branch leaves
// it. Once the base has what the branch was built on (pushed from here, or
// fetched after a merge elsewhere), those commits leave the review, as they
// leave the PR. Nothing that runs on approval reads these.
export async function openReview(cx: Caller, p: Where): Promise<{ from: string; commits: CommitInfo[] }> {
  const wt = text(p.worktree)
  const shas = words(await git(cx, wt, 'rev-list', '--reverse', '--end-of-options', text(p.head), `^${baseRefOf(p)}`))
  const commits: CommitInfo[] = []
  for (const sha of shas) commits.push(await commitInfo(cx, wt, sha))
  return { from: await openFrom(cx, p), commits }
}

// Where the branch leaves the base now: what the review's diff is from.
export const openFrom = (cx: Caller, p: Where): Promise<string> => git(cx, text(p.worktree), 'merge-base', '--end-of-options', baseRefOf(p), text(p.head))

// ------------------------------------------------------------ approving

const repoFrom = (p: Stored): Repo => {
  const pr = p.pr ?? ({} as PrInfo)
  if ((pr.forge !== 'github' && pr.forge !== 'gitlab') || !pr.host || !pr.project) throw new Error('The proposal names no repo; propose it again')
  return repoAt(pr.forge, pr.host, pr.project)
}

async function create(cx: Sender, f: Repo, p: Stored): Promise<string> {
  const title = str(p.pr_title)
  const body = str(p.body)
  const branch = str(p.branch)
  const base = str(p.base)
  const made =
    f.kind === 'github'
      ? await send(cx, f, `repos/${f.project}/pulls`, 'POST', { title, head: branch, base, body })
      : await send(cx, f, `${proj(f)}/merge_requests`, 'POST', { title, source_branch: branch, target_branch: base, description: body })
  const url = str(rec(made).html_url || rec(made).web_url)
  if (!url) throw new Error(`${f.cli} answered without the ${noun(f)}'s link`)
  return url
}

async function runOpen(p: Stored, cx: Sender): Promise<Ran> {
  const f = repoFrom(p)
  const wt = str(p.worktree)
  const head = str(p.head)
  const branch = str(p.branch)
  const remote = str(p.remote)
  if (p.command !== pushCommand(p)) throw new Error("The push to run isn't the one shown; propose it again")
  const now = await git(cx, wt, 'rev-parse', 'HEAD')
  if (now !== head) throw new Error(`${branch} moved since the proposal (${head.slice(0, 7)} → ${now.slice(0, 7)}); propose it again`)
  const open = await openFor(cx, f, branch)
  if (open) throw new Error(`${open} is already open for ${branch}; nothing was pushed`)
  const theirs = await remoteHead(cx, wt, remote, branch)
  // An earlier try pushed, then failed to open it: only the opening is left.
  if (theirs !== head) {
    if (theirs !== text(p.lease)) throw new Error(`Someone pushed to ${branch} since the proposal (now ${theirs.slice(0, 7) || 'gone'}); nothing was pushed`)
    await lfsFirst(cx, wt, p)
    cx.clock.inTime('the push')
    await git(cx, wt, ...pushArgs(p))
  }
  let url: string
  try {
    url = await create(cx, f, p)
  } catch (e) {
    throw new Error(`Pushed ${branch}, but the ${noun(f)} wasn't opened (${e instanceof Error ? e.message : String(e)}). Try again opens it`)
  }
  const n = Array.isArray(p.commits) ? p.commits.length : 0
  return { message: `Pushed ${n} commit${plural(n)} to ${branch} and opened ${url}`, extra: { url, head } }
}

export const open: Kind = {
  kinds: ['open'],
  isEditable: true,
  build: (req, who, cx) => proposing('', () => buildOpen(req, who, cx)) as ReturnType<Kind['build']>,
  run: (p: Stored, cx: RunCx) => running(p, () => runOpen(p, cx)),
}
