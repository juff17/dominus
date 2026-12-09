// pr-babysit's kinds: a reply to a review comment, a push of the babysat
// branch, a job to retry, run (manual) or approve (deploy), and moving local
// commits onto the PR's new head. The tray, the desktop app and the
// watcher read the proposal files these write.
//
// A proposal holds exactly what will run: the reply's text and thread, the
// commits and the lease, the job. Approving runs that and nothing else.
// Anything that can't be done safely from here (dropping commits, moving
// them onto a new head) is handed back to the session instead.

import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import { isRecord, readPlain, rec, str } from '../../core/json.ts'
import { errCode } from '../../core/log.ts'
import { ApiError, MERGE_REF, type Repo, api, pages, parseRemote } from '../../core/forge.ts'
import { type Caller, type Sender, GitError, call, forgeOf, git, headNow, lines, log, parseUrl, prInfo, prUrlOf, proj, proposing, running, send, targetOf, testsHead, text, words } from './forge.ts'
import { PUSH_REASONS, type PushReason, headed, prBranch, pushHeadline, subjectOf } from './headline.ts'
import type { HandBack, Kind, PrInfo, ProposeCx, Ran, RunCx, Stored, Who } from './types.ts'
import { ProposeError } from './types.ts'

const invalid = (message: string, field = ''): ProposeError => new ProposeError(422, 'invalid', message, field)

// A manual or retried job whose name or stage says it deploys always waits
// for the user, whatever Settings say.
export const DEPLOYS = /deploy|release|prod/i

const SHA = /^[0-9a-fA-F]{4,40}$/
// A remote by its name: never an option, a path or a URL.
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

const plural = (n: number): string => (n !== 1 ? 's' : '')

const partition = (s: string, sep: string): [string, string] => {
  const at = s.indexOf(sep)
  return at < 0 ? [s, ''] : [s.slice(0, at), s.slice(at + sep.length)]
}

// ------------------------------------------------------------ the babysitter's notes

// What the session saved with the watcher's --set, and what the watcher
// saved itself (base, base_remote: the branch the PR merges into, and the PR
// repo's own remote). Read only: the watcher writes them.
export const NOTE_KEYS = ['lease_sha', 'worktree', 'clone', 'branch', 'remote', 'base', 'base_remote'] as const
export type Notes = Partial<Record<(typeof NOTE_KEYS)[number], string>>

// <XDG_CACHE_HOME or ~/.cache>/pr-babysit/<host_project_number>.<session>.notes.json,
// any character of the name outside A-Za-z0-9_.- made _, where the PR
// watcher keeps it (services/watchers/babysit.ts notesPath).
export function notesPath(env: Record<string, string | undefined>, f: Pick<Repo, 'host' | 'project'>, number: number | string, session: string): string {
  const cache = env.XDG_CACHE_HOME || join(env.HOME || homedir(), '.cache')
  const name = `${f.host}_${f.project}_${number}`.replace(/[^A-Za-z0-9_.-]/g, '_')
  return join(cache, 'pr-babysit', `${name}.${session}.notes.json`)
}

// Only a plain file is read (the cache folder is one agents write), and
// only the known keys with string values; anything else is no notes.
export function loadNotes(path: string): Notes {
  let data: unknown
  try {
    data = JSON.parse(readPlain(path))
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('babysit notes unreadable', { path, err })
    return {}
  }
  if (!isRecord(data)) return {}
  const out: Notes = {}
  for (const k of NOTE_KEYS) {
    const v = data[k]
    if (typeof v === 'string') out[k] = v
  }
  return out
}

// The notes of the caller's own babysit of this PR: a session id names the
// file, so one with a / in it names none.
export function savedNotes(env: Record<string, string | undefined>, url: string, session: string): Notes {
  if (!session || session.includes('/') || session.includes('\0')) return {}
  const { repo, number } = parseUrl(url)
  return loadNotes(notesPath(env, repo, number, session))
}

// ------------------------------------------------------------ git facts

// A commit the agent or the notes named, as a sha: anything else (an option
// such as --output=FILE) never reaches git's argv.
function shaOf(value: unknown, what: string): string {
  if (typeof value !== 'string' || !SHA.test(value)) throw invalid(`${what} needs a commit sha, not ${JSON.stringify(value ?? '')}`)
  return value
}

export type CommitInfo = { sha: string; subject: string; added: number; removed: number; files: number; note?: string }

export async function commitInfo(cx: Caller, cwd: string, sha: string): Promise<CommitInfo> {
  const out = await git(cx, cwd, 'show', '--numstat', '--format=%H%x00%s', '--end-of-options', shaOf(sha, 'a commit'))
  const [head = '', ...rest] = lines(out)
  const at = head.indexOf('\x00')
  if (at < 0) throw new GitError(`git show gave no commit for ${sha}`, 0)
  let added = 0
  let removed = 0
  let files = 0
  for (const line of rest) {
    const parts = line.split('\t')
    if (parts.length !== 3) continue
    files += 1
    added += /^\d+$/.test(parts[0]) ? Number(parts[0]) : 0
    removed += /^\d+$/.test(parts[1]) ? Number(parts[1]) : 0
  }
  return { sha: head.slice(0, at), subject: head.slice(at + 1), added, removed, files }
}

export async function remoteHead(cx: Caller, cwd: string, remote: string, branch: string): Promise<string> {
  const out = await git(cx, cwd, 'ls-remote', '--end-of-options', remote, `refs/heads/${branch}`)
  return out ? (words(out)[0] ?? '') : ''
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

type BranchFacts = { worktree: string; remote: string; branch: string; lease: string; base: string; base_remote: string; local: string }

// What a push or a move needs from the session's notes.
async function branchFacts(cx: Caller, notes: Notes): Promise<BranchFacts> {
  const need = (['worktree', 'lease_sha', 'branch', 'remote'] as const).filter(k => !notes[k])
  if (need.length) throw invalid(`Save ${need.join(', ')} first: run the watcher with --set KEY=VALUE for this PR and session`)
  const wt = notes.worktree as string
  if (!(isAbsolute(wt) && isDir(wt))) throw invalid(`The saved worktree ${JSON.stringify(wt)} isn't a folder: save it again with --set worktree=<path>`)
  const remote = notes.remote as string
  if (!REMOTE_NAME.test(remote) || !words(await git(cx, wt, 'remote')).includes(remote))
    throw invalid(`The saved remote ${JSON.stringify(remote)} isn't one of the worktree's remotes (git remote): save it again`)
  const lease = shaOf(notes.lease_sha, 'lease_sha')
  return {
    worktree: wt,
    remote,
    branch: notes.branch as string,
    lease,
    base: notes.base ?? '',
    base_remote: notes.base_remote ?? '',
    local: await git(cx, wt, 'branch', '--show-current'),
  }
}

// The PR base's remote-tracking branch, when the watcher saved it and the
// worktree has it; else nothing more, so every commit past the lease is
// listed.
async function baseRefs(cx: Caller, wt: string, f: BranchFacts): Promise<string[]> {
  if (!(f.base && f.base_remote)) return []
  const ref = `refs/remotes/${f.base_remote}/${f.base}`
  try {
    await git(cx, wt, 'rev-parse', '--verify', '--quiet', ref)
  } catch (e) {
    if (e instanceof GitError) return []
    throw e
  }
  return [ref]
}

// Whether a rebase in the worktree stopped part way (a conflict, an edit or
// break stop, a commit made in place of --continue): its HEAD then lacks the
// rest of the branch's commits.
export async function midRebase(cx: Caller, wt: string): Promise<boolean> {
  for (const d of ['rebase-merge', 'rebase-apply']) if (existsSync(resolve(wt, await git(cx, wt, 'rev-parse', '--git-path', d)))) return true
  return false
}

// ------------------------------------------------------------ the push

// Quoted as shlex.quote does, so the command shown pastes into a
// shell as it is.
const shlexQuote = (s: string): string => (s === '' ? "''" : /[^\w@%+=:,./-]/.test(s) ? `'${s.replace(/'/g, `'"'"'`)}'` : s)

// branch, lease, remote and head, from a proposal or one being made.
type PushPlan = Record<string, unknown>

// The push approving runs: the proposed head, by its sha, onto the branch,
// only while the branch is still at the lease. What the user's git config
// could add (tags, submodules) is pinned off, and the remote can't read as an
// option.
export const pushArgs = (p: PushPlan): string[] => [
  'push',
  '--no-follow-tags',
  '--no-recurse-submodules',
  `--force-with-lease=${text(p.branch)}:${text(p.lease)}`,
  '--end-of-options',
  text(p.remote),
  `${text(p.head)}:refs/heads/${text(p.branch)}`,
]

// What a push shows: exactly the command approving runs.
export const pushCommand = (p: PushPlan): string => ['git', ...pushArgs(p)].map(shlexQuote).join(' ')

// ------------------------------------------------------------ proposing

// The comment a reply answers, as the forge has it now.
export async function fetchComment(cx: Caller, url: string, cid: string): Promise<Record<string, unknown>> {
  const { repo: f, number } = parseUrl(url)
  const [kind, num] = partition(cid, ':')
  let path: string | null = null
  if (f.kind === 'github') {
    path =
      ({
        rc: `repos/${f.project}/pulls/comments/${num}`,
        ic: `repos/${f.project}/issues/comments/${num}`,
        rv: `repos/${f.project}/pulls/${number}/reviews/${num}`,
      } as Record<string, string>)[kind] ?? null
  } else if (kind === 'note') path = `${proj(f)}/merge_requests/${number}/notes/${num}`
  if (!path || !/^\d+$/.test(num)) throw invalid(`Not a comment id from a [comment] event: ${cid}`, 'threadId')
  const c = rec(await api(call(cx), f, path))
  const author = rec(c.user || c.author)
  let where: unknown = ''
  if (c.path) {
    const line = c.line || c.original_line
    where = line ? `${text(c.path)}:${text(line)}` : c.path
  }
  const pos = c.position
  if (isRecord(pos) && (pos.new_path || pos.old_path)) {
    const line = pos.new_line || pos.old_line
    const file = pos.new_path || pos.old_path
    where = line ? `${text(file)}:${text(line)}` : file
  }
  const thread: Record<string, unknown> = {
    id: cid,
    author: author.login || author.username || '',
    where,
    body: c.body || '',
    url: c.html_url || c.url || url,
  }
  // GitHub takes a reply only to a thread's first comment. The watcher tells
  // every comment in a thread, and a later one names the first as
  // in_reply_to_id.
  if (kind === 'rc') thread.reply_to = text(c.in_reply_to_id || num)
  return thread
}

const whereOf = (pr: { repo: string; ref: string }): string => `${pr.repo} ${pr.ref}`

async function buildReply(req: Record<string, unknown>, who: Who, cx: ProposeCx) {
  const url = prUrlOf(req)
  const pr = prInfo(url)
  const notes = savedNotes(cx.env, url, who.session)
  const { threadId, body, commit, briefing } = req
  if (typeof threadId !== 'string' || !threadId || typeof body !== 'string' || !body) throw invalid('A reply needs threadId and body', typeof threadId !== 'string' || !threadId ? 'threadId' : 'body')
  if (briefing !== undefined && briefing !== null && typeof briefing !== 'string') throw invalid('briefing must be text', 'briefing')
  const thread = await fetchComment(cx, url, threadId)
  const out: Record<string, unknown> = { thread, body }
  if (briefing) out.briefing = briefing
  const subject = subjectOf(notes.branch || (await prBranch(cx, url)), pr)
  const head = headed({ subject, action: 'Reply', detail: `@${text(thread.author)}${thread.where ? ` on ${text(thread.where)}` : ''}` })
  if (commit !== undefined && commit !== null && commit !== '') {
    if (!notes.worktree) throw invalid('commit needs the worktree saved with the watcher (--set worktree=...)', 'commit')
    out.commit = await commitInfo(cx, notes.worktree, shaOf(commit, 'commit'))
  }
  return { kind: 'reply', ...head, key: `reply:${threadId}`, pr, ...out, where: whereOf(pr) }
}

async function buildMove(req: Record<string, unknown>, who: Who, cx: ProposeCx) {
  const url = prUrlOf(req)
  const pr = prInfo(url)
  const facts = await branchFacts(cx, savedNotes(cx.env, url, who.session))
  if (!req.onto) throw invalid("A move needs onto, the PR's new head", 'onto')
  const onto = shaOf(req.onto, 'onto')
  const count = Number((await git(cx, facts.worktree, 'rev-list', '--count', `${facts.lease}..HEAD`)) || 0)
  const head = headed({ subject: subjectOf(facts.branch, pr), action: 'Move', detail: `${count} local commit${plural(count)} onto ${onto.slice(0, 7)}` })
  return { kind: 'move', ...head, key: 'move', pr, ...facts, onto, where: whereOf(pr) }
}

// The push's worktree, as the request names it: a git worktree's own folder,
// and the one the babysit saved, since that is the one whose lease it knows.
function pushWorktree(req: Record<string, unknown>, notes: Notes): void {
  const wt = req.worktree
  if (typeof wt !== 'string' || !isAbsolute(wt)) throw invalid('worktree must be the absolute path of the git worktree to push from', 'worktree')
  if (!isDir(wt) || !existsSync(join(wt, '.git'))) throw new ProposeError(422, 'not-a-worktree', `${wt} isn't a git worktree's folder (it has no .git)`, 'worktree')
  if (notes.worktree && resolve(notes.worktree) !== resolve(wt))
    throw invalid(`${wt} isn't the worktree this babysit saved (${notes.worktree}): push from that one, or save this one with --set worktree=<path>`, 'worktree')
}

// A push from an agent with no babysit of the PR (a ticket agent whose
// branch already has one): the facts a babysit would have saved, read now.
// The worktree's origin must be the PR's own repo and branch (no fork), and
// the lease is the branch as the remote has it now, which the push may only
// move forward.
async function forgeNotes(cx: Caller, url: string, wt: string): Promise<Notes> {
  const { repo: f, number } = parseUrl(url)
  let origin = ''
  try {
    origin = await git(cx, wt, 'remote', 'get-url', '--', 'origin')
  } catch (e) {
    // No origin: the refusal below says so.
    if (!(e instanceof GitError)) throw e
  }
  const [host, project] = parseRemote(origin)
  if (host !== f.host.split(':')[0] || project.toLowerCase() !== f.project.toLowerCase())
    throw invalid(`The worktree's origin isn't ${f.project}, and no babysit saved this PR's facts: save worktree, lease_sha, branch, remote first with the watcher's --set`, 'worktree')
  const pr = rec(await api(call(cx), f, f.kind === 'github' ? `repos/${f.project}/pulls/${number}` : `${proj(f)}/merge_requests/${number}`))
  const branch = f.kind === 'github' ? str(rec(pr.head).ref) : str(pr.source_branch)
  const fork = f.kind === 'github' ? text(rec(rec(pr.head).repo).full_name).toLowerCase() !== f.project.toLowerCase() : text(pr.source_project_id) !== text(pr.target_project_id)
  if (!branch || fork) throw invalid(`${f.project}${f.kind === 'github' ? '#' : '!'}${number} is from a fork or names no branch: babysit it to push to it`, 'prUrl')
  const lease = await remoteHead(cx, wt, 'origin', branch)
  if (!lease) throw invalid(`origin has no ${branch} to push to`, 'prUrl')
  try {
    await git(cx, wt, 'merge-base', '--is-ancestor', lease, 'HEAD')
  } catch (e) {
    if (!(e instanceof GitError)) throw e
    throw invalid(e.code === 1 ? `origin/${branch} has commits the worktree doesn't: pull or rebase them in first` : `origin/${branch} is at ${lease.slice(0, 7)}, which the worktree doesn't have: run git fetch origin first`, 'worktree')
  }
  return { worktree: wt, remote: 'origin', branch, lease_sha: lease }
}

type CheckIn = { name: string; isOk?: unknown }
type NoteIn = { sha: string; note: string }

export function checksOf(v: unknown): CheckIn[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || !v.every(c => isRecord(c) && typeof c.name === 'string')) throw invalid('checks is a list of {name, isOk}', 'checks')
  return v as CheckIn[]
}

function reasonOf(v: unknown): PushReason {
  if (v === undefined || v === null || v === '') return 'work'
  if (typeof v !== 'string' || !(PUSH_REASONS as readonly string[]).includes(v)) throw invalid(`reason is one of ${PUSH_REASONS.join(', ')}`, 'reason')
  return v as PushReason
}

function commitNotesOf(v: unknown): NoteIn[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || !v.every(n => isRecord(n) && typeof n.sha === 'string' && n.sha && typeof n.note === 'string')) throw invalid('commitNotes is a list of {sha, note}', 'commitNotes')
  return v as NoteIn[]
}

async function buildPush(req: Record<string, unknown>, who: Who, cx: ProposeCx) {
  const url = prUrlOf(req)
  const pr = prInfo(url)
  const checksIn = checksOf(req.checks)
  const notesIn = commitNotesOf(req.commitNotes)
  const reason = reasonOf(req.reason)
  const saved = savedNotes(cx.env, url, who.session)
  pushWorktree(req, saved)
  const notes = Object.keys(saved).length ? saved : await forgeNotes(cx, url, req.worktree as string)
  const facts = await branchFacts(cx, notes)
  const { worktree: wt, lease } = facts
  if (!facts.local || (await midRebase(cx, wt)))
    throw invalid('The worktree is in the middle of a rebase, or on no branch: finish it (git rebase --continue) or abort it first', 'worktree')
  const head = await git(cx, wt, 'rev-parse', 'HEAD')
  const every = words(await git(cx, wt, 'rev-list', '--reverse', `${lease}..${head}`))
  if (!every.length) throw invalid(`Nothing to push: ${facts.local} has no commits past ${lease.slice(0, 7)}`, 'worktree')
  if (await git(cx, wt, 'status', '--porcelain', '--untracked-files=no')) throw invalid('The worktree has uncommitted changes; commit or drop them first', 'worktree')
  // The branch's own commits: after a rebase, lease..HEAD holds the base's
  // new commits too, which aren't this push's to list, or to drop. Only the
  // PR's base branch is left out (on the PR repo's remote, a fork's being
  // elsewhere): another branch merged in by mistake is listed, as pushed.
  const shas = words(await git(cx, wt, 'rev-list', '--reverse', head, '--not', lease, ...(await baseRefs(cx, wt, facts))))
  const base = every.length - shas.length
  // One note per sha prefix, a later one for the same prefix replacing the
  // earlier but keeping its place.
  const notesFor = new Map<string, string>()
  for (const n of notesIn) notesFor.set(n.sha, n.note)
  const commits: CommitInfo[] = []
  for (const sha of shas) {
    const info = await commitInfo(cx, wt, sha)
    info.note = [...notesFor].find(([k]) => sha.startsWith(k))?.[1] ?? ''
    commits.push(info)
  }
  const checks = checksIn.map(c => ({ name: c.name, ok: c.isOk === true }))
  let remote_head = ''
  try {
    remote_head = await remoteHead(cx, wt, facts.remote, facts.branch)
  } catch (e) {
    if (!(e instanceof GitError)) throw e
  }
  // None for a plain push, the old commits after a rebase.
  const removes: CommitInfo[] = []
  for (const sha of words(await git(cx, wt, 'rev-list', `${head}..${lease}`))) removes.push(await commitInfo(cx, wt, sha))
  // After a rebase, the commits whose change the old branch didn't have
  // (git cherry's +): a rebase alone has none.
  const added = base ? new Set(lines(await git(cx, wt, 'cherry', lease, head)).flatMap(l => (l.startsWith('+ ') ? [l.slice(2)] : []))) : new Set<string>()
  const fresh = shas.filter(sha => added.has(sha)).length
  const headline = pushHeadline({ subject: subjectOf(facts.branch, pr), reason, n: shas.length, base, fresh, onto: facts.base })
  const plan = { ...facts, commits, head, checks, remote_head, removes }
  return { kind: 'push', ...headed(headline), ...(reason !== 'work' ? { reason } : {}), key: 'push', pr, ...plan, command: pushCommand(plan), where: whereOf(pr) }
}

// The token lacks the right; a 403 for a rate limit isn't that, and passes.
export const NO_ACCESS = /^(?![\s\S]*rate limit)[\s\S]*(Resource not accessible by (personal access token|integration)|HTTP 403)/i

const JOB_KINDS = ['retry', 'manual', 'deploy'] as const
type JobKind = (typeof JOB_KINDS)[number]

// What the forge says about a job, over what the agent passed: its real name
// and stage (which decide whether it deploys), the commit it runs on, and
// for a GitHub deployment the environments waiting, which are all that
// approving it will approve.
// On a pipeline outside a PR, the job must be one of that pipeline's (or
// run's): approving it acts on what the user was shown, nothing else.
async function jobFacts(cx: Caller, target: PrInfo, jid: string, kind: JobKind): Promise<Record<string, unknown>> {
  const { repo: f, number } = forgeOf({ pr: target } as Stored)
  const pipeline = target.isPipeline ? number : 0
  const facts: Record<string, unknown> = {}
  if (f.kind === 'github') {
    if (jid.startsWith('run:')) {
      const r = rec(await api(call(cx), f, `repos/${f.project}/actions/runs/${jid.slice(4)}`))
      facts.sha = r.head_sha ?? ''
      facts.run_id = jid.slice(4)
      if (pipeline && Number(facts.run_id) !== pipeline) throw invalid(`${jid} isn't run ${pipeline}`, 'job')
    } else {
      const j = rec(await api(call(cx), f, `repos/${f.project}/actions/jobs/${jid}`))
      if (j.name) facts.name = j.name
      facts.sha = j.head_sha ?? ''
      facts.run_id = j.run_id ?? ''
      if (pipeline && Number(facts.run_id) !== pipeline) throw invalid(`Job ${jid} isn't one of run ${pipeline}'s`, 'job')
      if (kind === 'deploy') {
        if (!facts.run_id) throw invalid(`Nothing you can approve is waiting on ${jid}: GitHub names no workflow run for it`, 'job')
        const pending = await api(call(cx), f, `repos/${f.project}/actions/runs/${text(facts.run_id)}/pending_deployments`)
        facts.environments = (Array.isArray(pending) ? pending : [])
          .filter(d => rec(d).current_user_can_approve)
          .map(d => {
            const env = rec(rec(d).environment)
            return { id: env.id, name: 'name' in env ? env.name : '' }
          })
        if (!(facts.environments as unknown[]).length) throw invalid(`Nothing you can approve is waiting on ${jid}`, 'job')
      }
    }
    // GitHub has no stages: the watcher's is the part of the job's name
    // before " / ", and with none the agent's guess isn't shown either.
    const name = typeof facts.name === 'string' ? facts.name : ''
    facts.stage = name.includes(' / ') ? name.slice(0, name.indexOf(' / ')) : ''
  } else {
    const j = rec(await api(call(cx), f, `${proj(f)}/jobs/${jid}`))
    if (j.name) facts.name = j.name
    if (j.stage) facts.stage = j.stage
    if (pipeline && Number(rec(j.pipeline).id) !== pipeline) throw invalid(`Job ${jid} isn't one of pipeline ${pipeline}'s`, 'job')
    facts.sha = rec(j.commit).id || rec(j.pipeline).sha || ''
    // A merged-results pipeline's job runs on a merge commit made for the
    // MR: the head it tests is what the run holds it to.
    const ref = rec(j.pipeline).ref || j.ref || ''
    if (!pipeline && facts.sha && typeof ref === 'string' && MERGE_REF.test(ref)) {
      const head = await headNow(cx, f, number)
      if (await testsHead(cx, f, number, ref, String(facts.sha), head)) facts.sha = head
    }
  }
  return Object.fromEntries(Object.entries(facts).filter(([k, v]) => (v !== null && v !== undefined && v !== '') || k === 'stage'))
}

async function buildJob(req: Record<string, unknown>, who: Who, cx: ProposeCx) {
  const pr = targetOf(req)
  let kind = req.kind as JobKind
  if (!JOB_KINDS.includes(kind)) throw invalid('kind must be retry, manual or deploy', 'kind')
  // GitHub's waiting jobs are environment or workflow approvals.
  if (kind === 'manual' && pr.forge === 'github') kind = 'deploy'
  const job = rec(req.job)
  const id = typeof job.id === 'number' ? String(job.id) : str(job.id)
  const name = str(job.name)
  if (!id || !name) throw invalid(`A ${kind} needs job.id and job.name`, 'job')
  // Only a job's own forms: it goes into an API path.
  if (!/^(\d+|run:\d+|status:.+)$/.test(id)) throw invalid(`job.id needs a job id (digits, or run:<digits>), not ${JSON.stringify(id)}`, 'job')
  if (id.startsWith('status:')) throw invalid(`${name} is an outside CI status; it can only be rerun from its own page`, 'job')
  if (id.startsWith('run:') && kind !== 'deploy') throw invalid('A run: id is a workflow waiting for approval: propose it as manual or deploy', 'job')
  const stored: Record<string, unknown> = { id, name, reason: str(req.reason), stage: str(job.stage), ...(await jobFacts(cx, pr, id, kind)) }
  const action = { retry: 'Retry job', manual: 'Run job', deploy: 'Deploy' }[kind]
  const envs = (Array.isArray(stored.environments) ? stored.environments : []).map(e => text(rec(e).name)).join(', ')
  // A pipeline outside a PR has no branch of a PR's to name it by.
  const url = pr.isPipeline ? '' : prUrlOf(req)
  const branch = url ? savedNotes(cx.env, url, who.session).branch || (await prBranch(cx, url)) : ''
  const subject = subjectOf(branch, pr)
  return { kind, ...headed({ subject, action, detail: `${text(stored.name)}${envs ? ` (${envs})` : ''}` }), key: `${kind}:${id}`, pr, job: stored, where: whereOf(pr) }
}

// ------------------------------------------------------------ the policy

// Settings may make these ask, never skip asking: a manual or retried job
// that deploys; a retry of a job already retried on its own once on this PR
// (a retry makes a new job id, so "once" is per job name too); a push that
// takes commits off the branch; a reply with a briefing for the user.
export function mustAsk(p: Stored, cx: Pick<ProposeCx, 'history'>): boolean {
  const job = rec(p.job)
  if ((p.kind === 'manual' || p.kind === 'retry') && DEPLOYS.test(`${text(job.name)} ${text(job.stage)}`)) return true
  // A pipeline watcher never runs a manual job: it waits for the user.
  if (p.kind === 'manual' && p.pr.isPipeline) return true
  if (p.kind === 'retry') {
    const retried = cx
      .history()
      .some(h => h.kind === 'retry' && h.pr === p.pr.key && h.auto && (h.name === job.name || text(h.job) === text(job.id)))
    if (retried) return true
  }
  return (Array.isArray(p.removes) && p.removes.length > 0) || Boolean(p.briefing)
}

// A move is always the session's to do; so is a push the user approved
// without some of its commits, which the session drops, checks and proposes
// again.
export function handBack(p: Stored, drop: readonly string[]): HandBack | null {
  if (p.kind === 'move') return { message: `Approved: the session moves its commits onto ${str(p.onto).slice(0, 7)}` }
  if (p.kind === 'push' && drop.length) {
    const wanted = drop.filter(Boolean)
    const gone = (Array.isArray(p.commits) ? p.commits : []).map(c => str(rec(c).sha)).filter(sha => sha && wanted.some(d => sha.startsWith(d)))
    if (gone.length) return { message: `Approved without ${gone.length} commit(s): the session drops them, checks and asks again`, extra: { drop: gone } }
  }
  return null
}

// ------------------------------------------------------------ approving

async function runReply(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f } = forgeOf(p)
  const t = rec(p.thread)
  const body = str(p.body)
  const [kind, num] = partition(str(t.id), ':')
  const number = text(p.pr.number)
  if (f.kind === 'github') {
    if (kind === 'rc') await send(cx, f, `repos/${f.project}/pulls/${number}/comments/${text(t.reply_to || num)}/replies`, 'POST', { body })
    else await send(cx, f, `repos/${f.project}/issues/${number}/comments`, 'POST', { body })
  } else {
    const found = (await pages(call(cx), f, `${proj(f)}/merge_requests/${number}/discussions`)).find(d =>
      (Array.isArray(rec(d).notes) ? (rec(d).notes as unknown[]) : []).some(n => text(rec(n).id) === num),
    )
    if (!found) throw new Error(`The thread for note ${num} is gone`)
    await send(cx, f, `${proj(f)}/merge_requests/${number}/discussions/${text(rec(found).id)}/notes`, 'POST', { body })
  }
  return { message: `Posted the reply to @${text(t.author)}` }
}

// git-lfs uploads a branch's large files from its pre-push hook, which
// approving turns off (SAFE_GIT): in a repo that tracks files with LFS they
// go first, else the branch would point at files the forge doesn't have.
// Without git-lfs installed this fails, and nothing is pushed. Any
// .gitattributes in the tree may name them, not only the top one's.
export async function lfsFirst(cx: Sender, wt: string, p: Stored): Promise<void> {
  try {
    await git(cx, wt, 'grep', '-q', 'filter=lfs', str(p.head), '--', ':(glob)**/.gitattributes')
  } catch (e) {
    // Exit 1: none names LFS.
    if (e instanceof GitError && e.code === 1) return
    throw e
  }
  cx.clock.inTime('the large files')
  await git(cx, wt, 'lfs', 'push', '--end-of-options', str(p.remote), str(p.head))
}

async function runPush(p: Stored, cx: Sender): Promise<Ran> {
  const wt = str(p.worktree)
  const head = str(p.head)
  const lease = str(p.lease)
  const branch = str(p.branch)
  if (p.command && p.command !== pushCommand(p)) throw new Error("The push to run isn't the one shown; propose it again")
  const now = await git(cx, wt, 'rev-parse', 'HEAD')
  if (now !== head) throw new Error(`${text(p.local)} moved since the proposal (${head.slice(0, 7)} → ${now.slice(0, 7)}); propose it again`)
  const theirs = await remoteHead(cx, wt, str(p.remote), branch)
  if (theirs !== lease) throw new Error(`Someone pushed to ${branch} since ${lease.slice(0, 7)} (now ${theirs.slice(0, 7) || 'gone'}); nothing was pushed`)
  const removes = words(await git(cx, wt, 'rev-list', `${head}..${lease}`))
  const shown = (Array.isArray(p.removes) ? p.removes : []).map(c => str(rec(c).sha))
  if (removes.length !== shown.length || removes.some((sha, i) => sha !== shown[i])) throw new Error('The commits this push would take off the branch changed; propose it again')
  await lfsFirst(cx, wt, p)
  // After the large files, which may have taken most of the time.
  cx.clock.inTime('the push')
  await git(cx, wt, ...pushArgs(p))
  const n = Array.isArray(p.commits) ? p.commits.length : 0
  return { message: `Pushed ${n} commit${plural(n)} to ${branch}, now at ${head.slice(0, 7)}`, extra: { head } }
}

async function runJob(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f } = forgeOf(p)
  const job = rec(p.job)
  const kind = p.kind
  const jid = text(job.id)
  const name = text(job.name)
  // A PR's job only runs on the head it was proposed for. A pipeline's is
  // that pipeline's, whatever its branch has moved on to.
  if (job.sha && !p.pr.isPipeline) {
    const head = await headNow(cx, f, text(p.pr.number))
    const sha = text(job.sha)
    if (head !== sha) throw new Error(`${name} is from ${sha.slice(0, 7)}, but the PR is at ${head.slice(0, 7)} now; nothing was run`)
  }
  if (f.kind === 'github') {
    if (jid.startsWith('status:')) throw new Error(`${name} is an outside CI status; it can only be rerun from its own page`)
    if (jid.startsWith('run:')) {
      if (kind !== 'deploy') throw new Error('A workflow approval is only run as a deployment')
      await send(cx, f, `repos/${f.project}/actions/runs/${jid.slice(4)}/approve`, 'POST')
      return { message: `Approved workflow run ${name}` }
    }
    if (kind === 'retry') {
      await send(cx, f, `repos/${f.project}/actions/jobs/${jid}/rerun`, 'POST')
      return { message: `Retried ${name}` }
    }
    // An environment approval: only the environments the user saw, and only
    // while every one of them still waits.
    const runId = text(job.run_id)
    const wanted = new Set((Array.isArray(job.environments) ? job.environments : []).map(e => rec(e).id))
    const pending = await api(call(cx), f, `repos/${f.project}/actions/runs/${runId}/pending_deployments`)
    const waiting = new Set((Array.isArray(pending) ? pending : []).filter(d => rec(d).current_user_can_approve).map(d => rec(rec(d).environment).id))
    if (!wanted.size || ![...wanted].every(id => waiting.has(id))) throw new Error(`What ${name} waited on changed since it was proposed; nothing was approved`)
    const envs = [...wanted].sort((a, b) => (a === b ? 0 : (a as number) < (b as number) ? -1 : 1))
    const path = `repos/${f.project}/actions/runs/${runId}/pending_deployments`
    const cmd = [f.cli, 'api', '--hostname', f.host, '-X', 'POST', path, '-f', 'state=approved', '-f', 'comment=Approved from pr-babysit']
    for (const e of envs) cmd.push('-F', `environment_ids[]=${text(e)}`)
    cx.clock.inTime('the approval')
    try {
      await call(cx)(cmd)
    } catch (e) {
      // Being a reviewer isn't enough: the token itself needs the right, and
      // asking again won't give it one.
      if (e instanceof ApiError && NO_ACCESS.test(e.message))
        throw new Error(
          `${f.cli}'s token may not approve deployments (${e.message}). Give it Deployments: Read and write (a fine-grained token) or repo (a classic one), or approve it on GitHub. Don't propose it again`,
        )
      throw e
    }
    return { message: `Approved the deployment for ${name}` }
  }
  const action = kind === 'retry' ? 'retry' : 'play'
  await send(cx, f, `${proj(f)}/jobs/${jid}/${action}`, 'POST')
  return { message: `${action === 'retry' ? 'Retried' : 'Started'} ${name}` }
}

// ------------------------------------------------------------ the kinds

const built = (build: (req: Record<string, unknown>, who: Who, cx: ProposeCx) => Promise<Record<string, unknown>>): Kind['build'] =>
  (req, who, cx) => proposing(typeof req.prUrl === 'string' ? req.prUrl : typeof req.pipelineUrl === 'string' ? req.pipelineUrl : '', () => build(req, who, cx)) as ReturnType<Kind['build']>

const ran = (fn: (p: Stored, cx: Sender) => Promise<Ran>): Kind['run'] => (p: Stored, cx: RunCx) => running(p, () => fn(p, cx))

export const reply: Kind = { kinds: ['reply'], isEditable: true, build: built(buildReply), mustAsk, run: ran(runReply) }

export const push: Kind = { kinds: ['push'], isEditable: false, build: built(buildPush), mustAsk, handBack, run: ran(runPush) }

// A retry on a pipeline outside a PR follows Settings › Pipelines' Retry
// flaky jobs rather than Approvals': on, it runs without asking (mustAsk
// still holds a second one, and one that deploys, for the user); off, it
// waits for the user.
export function jobPolicy(p: Stored, settings: Record<string, unknown>): 'auto' | 'ask' | null {
  if (p.kind !== 'retry' || !p.pr.isPipeline) return null
  return settings['monitors.pipelines.autoRetry'] === false ? 'ask' : 'auto'
}

export const job: Kind = { kinds: JOB_KINDS, isEditable: false, build: built(buildJob), mustAsk, policy: jobPolicy, run: ran(runJob) }

export const move: Kind = {
  kinds: ['move'],
  isEditable: false,
  build: built(buildMove),
  handBack,
  // handBack settles every move; this is never reached.
  run: async () => {
    throw new Error("Moving commits is the session's to do")
  },
}

export const BABYSIT_KINDS: readonly Kind[] = [reply, push, job, move]
