import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import { isRecord, readPlain, rec, str } from '../../core/json.ts'
import { errCode } from '../../core/log.ts'
import { prRef, prWord } from '../../core/pr-label.ts'
import { ApiError, ForgeKind, MERGE_REF, type Repo, api, pages, parseRemote } from '../../core/forge.ts'
import { type Caller, type Sender, GitError, call, forgeOf, git, headNow, lines, log, parseUrl, prInfo, prUrlOf, proj, proposing, running, send, targetOf, testsHead, text, words } from './forge.ts'
import { PUSH_REASONS, PushReason, headed, prBranch, pushHeadline, subjectOf } from './headline.ts'
import { type HandBack, type Kind, type PrInfo, type ProposeCx, ProposeError, type Ran, type RunCx, type Stored, type Who } from './types.ts'
import { JOB_KINDS, JobKind, RebaseKind } from './babysit-kinds.ts'

const invalid = (message: string, field = ''): ProposeError => new ProposeError(422, 'invalid', message, field)

export const DEPLOYS = /deploy|release|prod/i

const SHA = /^[0-9a-fA-F]{4,40}$/
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

const plural = (n: number): string => (n !== 1 ? 's' : '')

const partition = (s: string, sep: string): [string, string] => {
  const at = s.indexOf(sep)
  return at < 0 ? [s, ''] : [s.slice(0, at), s.slice(at + sep.length)]
}

export const NOTE_KEYS = ['lease_sha', 'worktree', 'clone', 'branch', 'remote', 'base', 'base_remote'] as const
export type Notes = Partial<Record<(typeof NOTE_KEYS)[number], string>>

export function notesPath(env: Record<string, string | undefined>, f: Pick<Repo, 'host' | 'project'>, number: number | string, session: string): string {
  const cache = env.XDG_CACHE_HOME || join(env.HOME || homedir(), '.cache')
  const name = `${f.host}_${f.project}_${number}`.replace(/[^A-Za-z0-9_.-]/g, '_')
  return join(cache, 'pr-babysit', `${name}.${session}.notes.json`)
}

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

export function savedNotes(env: Record<string, string | undefined>, url: string, session: string): Notes {
  if (!session || session.includes('/') || session.includes('\0')) return {}
  const { repo, number } = parseUrl(url)
  return loadNotes(notesPath(env, repo, number, session))
}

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

export async function pushesTo(cx: Caller, wt: string, remote: string): Promise<string> {
  const urls = lines(await git(cx, wt, 'remote', 'get-url', '--push', '--all', '--', remote)).filter(Boolean)
  const repos = [...new Set(urls.map(u => parseRemote(u).join('/').toLowerCase()))]
  return repos.length === 1 && repos[0] !== '/' ? repos[0] : ''
}

type BranchFacts = { worktree: string; remote: string; branch: string; lease: string; base: string; base_remote: string; local: string }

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

async function baseRefs(cx: Caller, wt: string, f: Pick<BranchFacts, 'base' | 'base_remote'>): Promise<string[]> {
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

type Shape = { ahead: number; shas: string[]; base: number; rebase?: RebaseKind; fresh: number; removes: string[] }

async function keyed(cx: Caller, wt: string, ...range: string[]): Promise<Map<string, string>> {
  const out = await git(cx, wt, 'log', '--format=%x1e%H%x00%an%x00%ae%x00%at%x00%B', ...range)
  const keys = new Map<string, string>()
  for (const rec of out.split('\x1e')) {
    const at = rec.indexOf('\x00')
    if (at > 0) keys.set(rec.slice(0, at), rec.slice(at + 1).trimEnd())
  }
  return keys
}

async function cleanTree(cx: Caller, wt: string, oldBase: string, onto: string, lease: string): Promise<string | null> {
  try {
    return words(await git(cx, wt, 'merge-tree', '--write-tree', `--merge-base=${oldBase}`, onto, lease))[0] ?? null
  } catch (e) {
    if (e instanceof GitError && e.code === 1) return null
    throw e
  }
}

async function pushShape(cx: Caller, wt: string, lease: string, head: string, refs: string[]): Promise<Shape> {
  const every = words(await git(cx, wt, 'rev-list', '--reverse', `${lease}..${head}`))
  const shas = words(await git(cx, wt, 'rev-list', '--reverse', head, '--not', lease, ...refs))
  const base = every.length - shas.length
  const gone = words(await git(cx, wt, 'rev-list', `${head}..${lease}`))
  if (!base || !refs.length) return { ahead: every.length, shas, base, fresh: shas.length, removes: gone }
  const own = await keyed(cx, wt, lease, '--not', ...refs)
  const ours = shas.length ? await keyed(cx, wt, '--no-walk=unsorted', ...shas) : new Map<string, string>()
  const ownKeys = new Set(own.values())
  const copied = shas.map(sha => ownKeys.has(ours.get(sha) ?? '\0'))
  const lead = copied.indexOf(false) < 0 ? copied.length : copied.indexOf(false)
  const fresh = copied.filter(c => !c).length
  const copiedKeys = new Set(shas.filter((_, i) => copied[i]).map(sha => ours.get(sha)))
  const removes = gone.filter(sha => !copiedKeys.has(own.get(sha)))
  let rebase: RebaseKind = RebaseKind.Conflict
  if (lead && lead === shas.length - fresh) {
    const oldBase = await git(cx, wt, 'merge-base', lease, refs[0])
    const tree = await cleanTree(cx, wt, oldBase, `${shas[0]}^`, lease)
    if (tree && tree === (await git(cx, wt, 'rev-parse', `${shas[lead - 1]}^{tree}`))) rebase = RebaseKind.Clean
  }
  return { ahead: every.length, shas, base, rebase, fresh, removes }
}

export async function midRebase(cx: Caller, wt: string): Promise<boolean> {
  for (const d of ['rebase-merge', 'rebase-apply']) if (existsSync(resolve(wt, await git(cx, wt, 'rev-parse', '--git-path', d)))) return true
  return false
}

const shlexQuote = (s: string): string => (s === '' ? "''" : /[^\w@%+=:,./-]/.test(s) ? `'${s.replace(/'/g, `'"'"'`)}'` : s)

type PushPlan = Record<string, unknown>

export const pushArgs = (p: PushPlan): string[] => [
  'push',
  '--no-follow-tags',
  '--no-recurse-submodules',
  `--force-with-lease=${text(p.branch)}:${text(p.lease)}`,
  '--end-of-options',
  text(p.remote),
  `${text(p.head)}:refs/heads/${text(p.branch)}`,
]

export const pushCommand = (p: PushPlan): string => ['git', ...pushArgs(p)].map(shlexQuote).join(' ')

export async function fetchComment(cx: Caller, url: string, cid: string): Promise<Record<string, unknown>> {
  const { repo: f, number } = parseUrl(url)
  const [kind, num] = partition(cid, ':')
  let path: string | null = null
  if (f.kind === ForgeKind.Github) {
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

function pushWorktree(req: Record<string, unknown>, notes: Notes): void {
  const wt = req.worktree
  if (typeof wt !== 'string' || !isAbsolute(wt)) throw invalid('worktree must be the absolute path of the git worktree to push from', 'worktree')
  if (!isDir(wt) || !existsSync(join(wt, '.git'))) throw new ProposeError(422, 'not-a-worktree', `${wt} isn't a git worktree's folder (it has no .git)`, 'worktree')
  if (notes.worktree && resolve(notes.worktree) !== resolve(wt))
    throw invalid(`${wt} isn't the worktree this babysit saved (${notes.worktree}): push from that one, or save this one with --set worktree=<path>`, 'worktree')
}

async function forgeNotes(cx: Caller, url: string, wt: string): Promise<Notes> {
  const { repo: f, number } = parseUrl(url)
  let origin = ''
  try {
    origin = await git(cx, wt, 'remote', 'get-url', '--', 'origin')
  } catch (e) {
    if (!(e instanceof GitError)) throw e
  }
  const [host, project] = parseRemote(origin)
  if (host !== f.host.split(':')[0] || project.toLowerCase() !== f.project.toLowerCase())
    throw invalid(`The worktree's origin isn't ${f.project}, and no babysit saved this PR's facts: save worktree, lease_sha, branch, remote first with the watcher's --set`, 'worktree')
  const pr = rec(await api(call(cx), f, f.kind === ForgeKind.Github ? `repos/${f.project}/pulls/${number}` : `${proj(f)}/merge_requests/${number}`))
  const branch = f.kind === ForgeKind.Github ? str(rec(pr.head).ref) : str(pr.source_branch)
  const fork = f.kind === ForgeKind.Github ? text(rec(rec(pr.head).repo).full_name).toLowerCase() !== f.project.toLowerCase() : text(pr.source_project_id) !== text(pr.target_project_id)
  if (!branch || fork) throw invalid(`${f.project}${prRef(f.kind, number)} is from a fork or names no branch: babysit it to push to it`, 'prUrl')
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
  if (v === undefined || v === null || v === '') return PushReason.Work
  if (typeof v !== 'string' || !(PUSH_REASONS as readonly string[]).includes(v)) throw invalid(`reason is one of ${PUSH_REASONS.join(', ')}`, 'reason')
  return v as PushReason
}

function commitNotesOf(v: unknown): NoteIn[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || !v.every(n => isRecord(n) && typeof n.sha === 'string' && n.sha && typeof n.note === 'string')) throw invalid('commitNotes is a list of {sha, note}', 'commitNotes')
  return v as NoteIn[]
}

const MOST_COMMENTS = 50

async function authorsOf(cx: Caller, url: string, v: unknown): Promise<string[]> {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > MOST_COMMENTS || !v.every((id): id is string => typeof id === 'string' && id !== '')) throw invalid(`comments is a list of at most ${MOST_COMMENTS} comment ids`, 'comments')
  const authors = new Set<string>()
  for (const id of new Set(v)) authors.add(text((await fetchComment(cx, url, id)).author))
  return [...authors]
}

async function buildPush(req: Record<string, unknown>, who: Who, cx: ProposeCx) {
  const url = prUrlOf(req)
  const pr = prInfo(url)
  const checksIn = checksOf(req.checks)
  const notesIn = commitNotesOf(req.commitNotes)
  const reason = reasonOf(req.reason)
  const authors = reason === PushReason.Review ? await authorsOf(cx, url, req.comments) : []
  const saved = savedNotes(cx.env, url, who.session)
  pushWorktree(req, saved)
  const notes = Object.keys(saved).length ? saved : await forgeNotes(cx, url, req.worktree as string)
  const facts = await branchFacts(cx, notes)
  const { worktree: wt, lease } = facts
  if (!facts.local || (await midRebase(cx, wt)))
    throw invalid('The worktree is in the middle of a rebase, or on no branch: finish it (git rebase --continue) or abort it first', 'worktree')
  const head = await git(cx, wt, 'rev-parse', 'HEAD')
  const { ahead, shas, base, rebase, fresh, removes: gone } = await pushShape(cx, wt, lease, head, await baseRefs(cx, wt, facts))
  if (!ahead) throw invalid(`Nothing to push: ${facts.local} has no commits past ${lease.slice(0, 7)}`, 'worktree')
  if (await git(cx, wt, 'status', '--porcelain', '--untracked-files=no')) throw invalid('The worktree has uncommitted changes; commit or drop them first', 'worktree')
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
  const removes: CommitInfo[] = []
  for (const sha of gone) removes.push(await commitInfo(cx, wt, sha))
  const headline = pushHeadline({ subject: subjectOf(facts.branch, pr), reason, n: shas.length, base, fresh, onto: facts.base, conflict: rebase === RebaseKind.Conflict })
  const plan = { ...facts, commits, head, checks, remote_head, removes }
  const shape = rebase ? { rebase, fresh } : {}
  return { kind: 'push', ...headed(headline), ...(reason !== PushReason.Work ? { reason } : {}), ...(authors.length ? { authors } : {}), isWatched: Object.keys(saved).length > 0, pushes_to: await pushesTo(cx, wt, facts.remote), ...shape, key: 'push', pr, ...plan, command: pushCommand(plan), where: whereOf(pr) }
}

export const NO_ACCESS = /^(?![\s\S]*rate limit)[\s\S]*(Resource not accessible by (personal access token|integration)|HTTP 403)/i


async function jobFacts(cx: Caller, target: PrInfo, jid: string, kind: JobKind): Promise<Record<string, unknown>> {
  const { repo: f, number } = forgeOf({ pr: target } as Stored)
  const pipeline = target.isPipeline ? number : 0
  const facts: Record<string, unknown> = {}
  if (f.kind === ForgeKind.Github) {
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
      if (kind === JobKind.Deploy) {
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
    const name = typeof facts.name === 'string' ? facts.name : ''
    facts.stage = name.includes(' / ') ? name.slice(0, name.indexOf(' / ')) : ''
  } else {
    const j = rec(await api(call(cx), f, `${proj(f)}/jobs/${jid}`))
    if (j.name) facts.name = j.name
    if (j.stage) facts.stage = j.stage
    if (pipeline && Number(rec(j.pipeline).id) !== pipeline) throw invalid(`Job ${jid} isn't one of pipeline ${pipeline}'s`, 'job')
    facts.sha = rec(j.commit).id || rec(j.pipeline).sha || ''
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
  if (kind === JobKind.Manual && pr.forge === 'github') kind = JobKind.Deploy
  const job = rec(req.job)
  const id = typeof job.id === 'number' ? String(job.id) : str(job.id)
  const name = str(job.name)
  if (!id || !name) throw invalid(`A ${kind} needs job.id and job.name`, 'job')
  if (!/^(\d+|run:\d+|status:.+)$/.test(id)) throw invalid(`job.id needs a job id (digits, or run:<digits>), not ${JSON.stringify(id)}`, 'job')
  if (id.startsWith('status:')) throw invalid(`${name} is an outside CI status; it can only be rerun from its own page`, 'job')
  if (id.startsWith('run:') && kind !== JobKind.Deploy) throw invalid('A run: id is a workflow waiting for approval: propose it as manual or deploy', 'job')
  const stored: Record<string, unknown> = { id, name, reason: str(req.reason), stage: str(job.stage), ...(await jobFacts(cx, pr, id, kind)) }
  const action = { retry: 'Retry job', manual: 'Run job', deploy: 'Deploy' }[kind]
  const envs = (Array.isArray(stored.environments) ? stored.environments : []).map(e => text(rec(e).name)).join(', ')
  const url = pr.isPipeline ? '' : prUrlOf(req)
  const branch = url ? savedNotes(cx.env, url, who.session).branch || (await prBranch(cx, url)) : ''
  const subject = subjectOf(branch, pr)
  return { kind, ...headed({ subject, action, detail: `${text(stored.name)}${envs ? ` (${envs})` : ''}` }), key: `${kind}:${id}`, pr, job: stored, where: whereOf(pr) }
}

export function mustAsk(p: Stored, cx: Pick<ProposeCx, 'history'>): boolean {
  const job = rec(p.job)
  if ((p.kind === 'manual' || p.kind === 'retry') && DEPLOYS.test(`${text(job.name)} ${text(job.stage)}`)) return true
  if (p.kind === 'manual' && p.pr.isPipeline) return true
  if (p.kind === 'retry') {
    const retried = cx
      .history()
      .some(h => h.kind === 'retry' && h.pr === p.pr.key && h.auto && (h.name === job.name || text(h.job) === text(job.id)))
    if (retried) return true
  }
  return (Array.isArray(p.removes) && p.removes.length > 0) || Boolean(p.briefing)
}

export function handBack(p: Stored, drop: readonly string[]): HandBack | null {
  if (p.kind === 'move') return { message: `Approved: the session moves its commits onto ${str(p.onto).slice(0, 7)}` }
  if (p.kind === 'push' && drop.length) {
    const wanted = drop.filter(Boolean)
    const gone = (Array.isArray(p.commits) ? p.commits : []).map(c => str(rec(c).sha)).filter(sha => sha && wanted.some(d => sha.startsWith(d)))
    if (gone.length) return { message: `Approved without ${gone.length} commit(s): the session drops them, checks and asks again`, extra: { drop: gone } }
  }
  return null
}

async function runReply(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f } = forgeOf(p)
  const t = rec(p.thread)
  const body = str(p.body)
  const [kind, num] = partition(str(t.id), ':')
  const number = text(p.pr.number)
  if (f.kind === ForgeKind.Github) {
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

export async function lfsFirst(cx: Sender, wt: string, p: Stored): Promise<void> {
  try {
    await git(cx, wt, 'grep', '-q', 'filter=lfs', str(p.head), '--', ':(glob)**/.gitattributes')
  } catch (e) {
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
  if (typeof p.pushes_to === 'string' && p.pushes_to !== (await pushesTo(cx, wt, str(p.remote)))) throw new Error(`${text(p.remote)} points at another repo than when this was proposed; nothing was pushed`)
  const theirs = await remoteHead(cx, wt, str(p.remote), branch)
  if (theirs !== lease) throw new Error(`Someone pushed to ${branch} since ${lease.slice(0, 7)} (now ${theirs.slice(0, 7) || 'gone'}); nothing was pushed`)
  const { removes } = await pushShape(cx, wt, lease, head, await baseRefs(cx, wt, { base: str(p.base), base_remote: str(p.base_remote) }))
  const shown = (Array.isArray(p.removes) ? p.removes : []).map(c => str(rec(c).sha))
  if (removes.length !== shown.length || removes.some((sha, i) => sha !== shown[i])) throw new Error('The commits this push would take off the branch changed; propose it again')
  await lfsFirst(cx, wt, p)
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
  if (job.sha && !p.pr.isPipeline) {
    const head = await headNow(cx, f, text(p.pr.number))
    const sha = text(job.sha)
    if (head !== sha) throw new Error(`${name} is from ${sha.slice(0, 7)}, but the ${prWord(f.kind)} is at ${head.slice(0, 7)} now; nothing was run`)
  }
  if (f.kind === ForgeKind.Github) {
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

const built = (build: (req: Record<string, unknown>, who: Who, cx: ProposeCx) => Promise<Record<string, unknown>>): Kind['build'] =>
  (req, who, cx) => proposing(typeof req.prUrl === 'string' ? req.prUrl : typeof req.pipelineUrl === 'string' ? req.pipelineUrl : '', () => build(req, who, cx)) as ReturnType<Kind['build']>

const ran = (fn: (p: Stored, cx: Sender) => Promise<Ran>): Kind['run'] => (p: Stored, cx: RunCx) => running(p, () => fn(p, cx))

export const reply: Kind = { kinds: ['reply'], isEditable: true, build: built(buildReply), mustAsk, run: ran(runReply) }

export const push: Kind = { kinds: ['push'], isEditable: false, build: built(buildPush), mustAsk, handBack, run: ran(runPush) }

export const job: Kind = { kinds: JOB_KINDS, isEditable: false, build: built(buildJob), mustAsk, run: ran(runJob) }

export const move: Kind = {
  kinds: ['move'],
  isEditable: false,
  build: built(buildMove),
  handBack,
  run: async () => {
    throw new Error("Moving commits is the session's to do")
  },
}

export const BABYSIT_KINDS: readonly Kind[] = [reply, push, job, move]
