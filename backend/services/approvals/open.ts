import { isAbsolute, join } from 'node:path'
import { existsSync } from 'node:fs'

import { ApiError, ForgeKind, type Repo, Why, api, forHost, isUnanswered, listOf, parseRemote, repoAt } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'
import { errorMessage } from '../../core/log.ts'
import { prWord } from '../../core/pr-label.ts'
import { isDir } from '../../core/repos.ts'
import { t } from '../../core/text.ts'
import { shotsWord } from '../../core/video.ts'
import { illustrated, texts } from './attachments.ts'
import { type CommitInfo, OPEN_HANDOFF_MOST, checksOf, commitInfo, handoffOf, lfsFirst, midRebase, pushCommand, pushesTo, remoteHead, sendPush } from './babysit.ts'
import { headed, subjectOf } from './headline.ts'
import { checkHeadings } from './pr-body.ts'
import { type Caller, type Sender, GitError, call, git, isDirty, log, proj, proposing, running, send, text, words } from './forge.ts'
import type { Kind, PrInfo, ProposeCx, Ran, RunCx, Stored, Who } from './types.ts'
import { OnlyUserError, ProposeError } from './types.ts'
import { uiShots } from './ui-shots.ts'

const invalid = (message: string, field = ''): ProposeError => new ProposeError(422, 'invalid', message, field)

const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const TITLE_MOST = 255

const plural = (n: number): string => (n !== 1 ? 's' : '')


async function repoOf(cx: Caller, wt: string, remote: string, forge: unknown): Promise<Repo> {
  const url = await git(cx, wt, 'remote', 'get-url', '--', remote)
  const [host, project] = parseRemote(url)
  if (!host || !project.includes('/')) throw invalid(`The remote ${remote} (${url}) isn’t a GitHub or GitLab repo`, 'remote')
  if (forge !== undefined && forge !== null && forge !== 'github' && forge !== 'gitlab') throw invalid('forge must be github or gitlab', 'forge')
  const kind: ForgeKind | null = (forge as ForgeKind | undefined) ?? forHost(host)
  if (!kind) throw invalid(`Can’t tell whether ${host} is GitHub or GitLab: pass forge`, 'forge')
  return repoAt(kind, host, project)
}

async function projectOf(cx: Caller, f: Repo): Promise<{ project: Record<string, unknown>; base: string }> {
  const project = rec(await api(call(cx), f, f.kind === ForgeKind.Github ? `repos/${f.project}` : proj(f)))
  const base = str(project.default_branch)
  if (!base) throw invalid(`${f.cli} named no default branch for ${f.project}`)
  return { project, base }
}

async function openFor(cx: Caller, f: Repo, branch: string): Promise<string> {
  const b = encodeURIComponent(branch)
  const path =
    f.kind === ForgeKind.Github
      ? `repos/${f.project}/pulls?state=open&head=${encodeURIComponent(f.project.split('/')[0])}:${b}`
      : `${proj(f)}/merge_requests?state=opened&source_branch=${b}`
  const first = rec(listOf(await api(call(cx), f, path), 'open PRs')[0])
  return str(first.html_url || first.web_url)
}

const prOf = (f: Repo, branch: string): PrInfo => ({
  key: `${f.host}/${f.project}@${branch}`,
  url: '',
  host: f.host,
  project: f.project,
  number: '',
  forge: f.kind,
  repo: f.project.split('/').at(-1) ?? f.project,
  ref: branch,
})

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
  const handoff = handoffOf(req.handoff, OPEN_HANDOFF_MOST)
  const wt = req.worktree
  if (typeof wt !== 'string' || !isAbsolute(wt)) throw invalid('worktree must be the absolute path of the git worktree to push from', 'worktree')
  if (!isDir(wt) || !existsSync(join(wt, '.git'))) throw new ProposeError(422, 'not-a-worktree', `${wt} isn’t a git worktree’s folder (it has no .git)`, 'worktree')
  const remote = req.remote === undefined || req.remote === null || req.remote === '' ? 'origin' : req.remote
  if (typeof remote !== 'string' || !REMOTE_NAME.test(remote) || !words(await git(cx, wt, 'remote')).includes(remote))
    throw invalid(`${JSON.stringify(remote)} isn’t one of the worktree’s remotes (git remote)`, 'remote')
  const f = await repoOf(cx, wt, remote, req.forge)
  const branch = await git(cx, wt, 'branch', '--show-current')
  if (!branch || (await midRebase(cx, wt))) throw invalid('The worktree is in the middle of a rebase, or on no branch: finish it or abort it first', 'worktree')
  const { project, base } = await projectOf(cx, f)
  if (branch === base) throw invalid(`${branch} is the default branch: commit on the ticket’s own branch`, 'worktree')
  const open = await openFor(cx, f, branch)
  if (open) throw invalid(`${open} is already open for ${branch}: propose a push to it with propose_push`, 'worktree')
  if (await isDirty(cx, wt)) throw invalid('The worktree has uncommitted changes; commit or drop them first', 'worktree')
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
  const from = await git(cx, wt, 'merge-base', baseRef, head)
  await checkHeadings(cx, wt, from, project, body)
  const lease = await remoteHead(cx, wt, remote, branch)
  if (lease && lease !== head) {
    try {
      await git(cx, wt, 'merge-base', '--is-ancestor', lease, head)
    } catch (e) {
      if (!(e instanceof GitError)) throw e
      throw invalid(
        e.code === 1 ? `${remote}/${branch} has commits ${branch} doesn’t: pull or rebase them in first` : `${remote}/${branch} is at ${lease.slice(0, 7)}, which the worktree doesn’t have: run git fetch ${remote} first`,
        'worktree',
      )
    }
  }
  const plan = { worktree: wt, remote, branch, local: branch, base, from, lease, head, commits, checks, removes: [] }
  return {
    kind: 'open',
    ...headed({ subject: subjectOf(branch, prOf(f, branch)), action: `Open ${prWord(f.kind)}`, detail: title }),
    key: 'open',
    pr: prOf(f, branch),
    ...plan,
    pr_title: title,
    pushes_to: await pushesTo(cx, wt, remote),
    body,
    ...handoff,
    ...(await uiShots(cx, wt, { from, head }, req, { repo: f, body })),
    command: pushCommand(plan),
    where: `${prOf(f, branch).repo} ${branch} → ${base}`,
  }
}

type Where = { worktree?: unknown; remote?: unknown; base?: unknown; head?: unknown; [field: string]: unknown }
const baseRefOf = (p: Where): string => `refs/remotes/${text(p.remote) || 'origin'}/${text(p.base)}`

export async function openReview(cx: Caller, p: Where): Promise<{ from: string; commits: CommitInfo[] }> {
  const wt = text(p.worktree)
  const shas = words(await git(cx, wt, 'rev-list', '--reverse', '--end-of-options', text(p.head), `^${baseRefOf(p)}`))
  const commits: CommitInfo[] = []
  for (const sha of shas) commits.push(await commitInfo(cx, wt, sha))
  return { from: await openFrom(cx, p), commits }
}

export const openFrom = (cx: Caller, p: Where): Promise<string> => git(cx, text(p.worktree), 'merge-base', '--end-of-options', baseRefOf(p), text(p.head))

const repoFrom = (p: Stored): Repo => {
  const pr = p.pr ?? ({} as PrInfo)
  if ((pr.forge !== 'github' && pr.forge !== 'gitlab') || !pr.host || !pr.project) throw new Error('The proposal names no repo; propose it again')
  return repoAt(pr.forge, pr.host, pr.project)
}

async function create(cx: Sender, f: Repo, p: Stored, body: string): Promise<string> {
  const title = str(p.pr_title)
  const branch = str(p.branch)
  const base = str(p.base)
  const made =
    f.kind === ForgeKind.Github
      ? await send(cx, f, `repos/${f.project}/pulls`, 'POST', { title, head: branch, base, body })
      : await send(cx, f, `${proj(f)}/merge_requests`, 'POST', { title, source_branch: branch, target_branch: base, description: body })
  const url = str(rec(made).html_url || rec(made).web_url)
  if (!url) throw new ApiError(`${f.cli} answered without the ${prWord(f.kind)}’s link`, Why.Failed, [], 0)
  return url
}

async function openedAnyway(cx: Caller, f: Repo, p: Stored, lost: unknown): Promise<string> {
  const branch = str(p.branch)
  const unknown = new OnlyUserError(t('approvals.unansweredOpen', { branch, word: prWord(f.kind), err: errorMessage(lost) }))
  log.warn('open got no answer', { id: p.id, err: lost })
  let url: string
  try {
    url = await openFor(cx, f, branch)
  } catch (err) {
    log.warn('pr not looked for', { id: p.id, err })
    throw unknown
  }
  if (!url) throw unknown
  return url
}

async function runOpen(p: Stored, cx: RunCx): Promise<Ran> {
  const f = repoFrom(p)
  const wt = str(p.worktree)
  const head = str(p.head)
  const branch = str(p.branch)
  const remote = str(p.remote)
  if (p.command !== pushCommand(p)) throw new Error('The push to run isn’t the one shown; propose it again')
  const now = await git(cx, wt, 'rev-parse', 'HEAD')
  if (now !== head) throw new Error(`${branch} moved since the proposal (${head.slice(0, 7)} → ${now.slice(0, 7)}); propose it again`)
  const open = await openFor(cx, f, branch)
  const theirs = await remoteHead(cx, wt, remote, branch)
  const isPushed = theirs === head
  const was = rec(p.result)
  if (open && isPushed && (was.isForUser === true || was.isCutOff === true)) return { message: `The earlier try opened ${open}`, extra: { url: open, head } }
  if (open) throw new Error(`${open} is already open for ${branch}; nothing was pushed`)
  if (!isPushed && theirs !== text(p.lease)) throw new Error(`Someone pushed to ${branch} since the proposal (now ${theirs.slice(0, 7) || 'gone'}); nothing was pushed`)
  const { body, refused } = await illustrated(p, cx, f, str(p.body), `## ${shotsWord(texts(p.images))}`)
  if (!isPushed) {
    await lfsFirst(cx, wt, p)
    cx.clock.inTime('the push')
    await sendPush(cx, wt, p)
  }
  let url: string
  try {
    url = await create(cx, f, p, body)
  } catch (e) {
    if (!isUnanswered(e)) throw new Error(`Pushed ${branch}, but the ${prWord(f.kind)} wasn’t opened (${errorMessage(e)}). Try again opens it`)
    url = await openedAnyway(cx, f, p, e)
  }
  const n = Array.isArray(p.commits) ? p.commits.length : 0
  return { message: `Pushed ${n} commit${plural(n)} to ${branch} and opened ${url}${refused}`, extra: { url, head } }
}

export const open: Kind = {
  kinds: ['open'],
  isEditable: true,
  build: (req, who, cx) => proposing('', () => buildOpen(req, who, cx)) as ReturnType<Kind['build']>,
  run: (p: Stored, cx: RunCx) => running(p, () => runOpen(p, cx)),
}
