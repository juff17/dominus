import { ForgeKind } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'
import { errorMessage } from '../../core/log.ts'
import { type Caller, type Sender, call, forgeOf, parseUrl, posting, prInfo, prUrlOf, proj, proposing, running, send } from './forge.ts'
import { headed, prFacts, subjectOf } from './headline.ts'
import { type Thread, threadsOn } from './threads.ts'
import { type Kind, OnlyUserError, OutdatedError, ProposeError, type Ran, type Stored } from './types.ts'

const RetractKind = { Delete: 'delete', Resolve: 'resolve' } as const
type RetractKind = (typeof RetractKind)[keyof typeof RetractKind]

export type PostedOn = (prUrl: string) => ReadonlySet<string>
export type PostedComment = Pick<Thread, 'id' | 'path' | 'line' | 'body' | 'url' | 'isResolved' | 'reactions' | 'replies'> & { canDelete: boolean; canResolve: boolean }

const COMMENT_ID = /^(rc|note):[0-9]+$/

const invalid = (message: string, field: string): ProposeError => new ProposeError(422, 'invalid', message, field)

export const plainBody = (body: string): string => body.replace(/\r\n?/g, '\n').trim()

const placeOf = (t: Pick<Thread, 'path' | 'line'>): string => (t.line ? `${t.path}:${t.line}` : t.path)

function keptWhy(kind: RetractKind, t: Thread): string {
  const other = t.replies.find(r => !r.isMine)
  if (other) return `@${other.author} replied to the comment on ${placeOf(t)}: answer them in the thread instead`
  if (t.isResolved) return `The thread on ${placeOf(t)} is already resolved: leave it`
  if (kind === RetractKind.Resolve) return ''
  if (t.replies.length) return `The comment on ${placeOf(t)} has a reply: reply and resolve it instead of deleting it`
  if (t.reactions) return `Someone reacted to the comment on ${placeOf(t)}, so it was read: reply and resolve it instead of deleting it`
  return ''
}

const isPosted = (t: Thread, bodies: ReadonlySet<string>): boolean => t.isMine && bodies.has(plainBody(t.body))

export async function postedComments(cx: Caller, url: string, postedOn: PostedOn): Promise<PostedComment[]> {
  return proposing(url, async () => {
    const { repo, number } = parseUrl(url)
    const bodies = postedOn(url)
    if (!bodies.size) return []
    const found = await threadsOn(cx, repo, number, t => isPosted(t, bodies))
    return found.map(t => {
      const { id, path, line, body, url, isResolved, reactions, replies } = t
      return { id, path, line, body, url, isResolved, reactions, replies, canDelete: !keptWhy(RetractKind.Delete, t), canResolve: !keptWhy(RetractKind.Resolve, t) }
    })
  })
}

function needText(req: Record<string, unknown>, key: string): string {
  const v = req[key]
  if (typeof v !== 'string' || !v.trim()) throw invalid(`Taking back a comment needs ${key}`, key)
  return v
}

async function build(kind: RetractKind, req: Record<string, unknown>, cx: Caller, postedOn: PostedOn) {
  const url = prUrlOf(req)
  const pr = prInfo(url)
  const { repo, number } = parseUrl(url)
  const id = needText(req, 'commentId')
  if (!COMMENT_ID.test(id)) throw invalid(`Not a comment id from list_posted_comments: ${id}`, 'commentId')
  const context = needText(req, 'context')
  const body = kind === RetractKind.Resolve ? { body: needText(req, 'body') } : {}
  const [t] = await threadsOn(cx, repo, number, x => x.id === id)
  if (!t) throw invalid(`${id} starts no thread on a line of ${pr.ref}: it may be deleted already`, 'commentId')
  if (!isPosted(t, postedOn(url))) throw invalid(`Dominus didn’t post ${id}, or its text was changed since: only the user takes it back`, 'commentId')
  const why = keptWhy(kind, t)
  if (why) throw invalid(why, 'commentId')
  const where = placeOf(t)
  const { branch, title } = await prFacts(cx, url)
  const head = headed({ subject: subjectOf(branch, pr), action: kind === RetractKind.Delete ? 'Delete comment' : 'Resolve comment', detail: where })
  return { kind, ...head, key: `retract:${id}`, pr: { ...pr, title }, thread: { id, author: t.author, where, body: t.body, url: t.url }, context, ...body, where: `${pr.repo} ${pr.ref}` }
}

async function current(kind: RetractKind, p: Stored, cx: Sender): Promise<Thread> {
  const { repo, number } = forgeOf(p)
  const was = rec(p.thread)
  const [t] = await threadsOn(cx, repo, number, x => x.id === was.id)
  if (!t) throw new OutdatedError(`The comment on ${str(was.where)} is already gone`)
  if (!t.isMine || t.body !== was.body) throw new OutdatedError(`The comment on ${str(was.where)} changed since this was proposed; nothing was sent`)
  const why = keptWhy(kind, t)
  if (why) throw new OutdatedError(why)
  return t
}

async function runDelete(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f, number } = forgeOf(p)
  const t = await current(RetractKind.Delete, p, cx)
  const id = t.id.split(':')[1]
  await send(cx, f, f.kind === ForgeKind.Github ? `repos/${f.project}/pulls/comments/${id}` : `${proj(f)}/merge_requests/${number}/notes/${id}`, 'DELETE')
  return { message: `Deleted the comment on ${placeOf(t)}` }
}

const RESOLVE = 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }'

async function runResolve(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f, number } = forgeOf(p)
  const t = await current(RetractKind.Resolve, p, cx)
  const isGithub = f.kind === ForgeKind.Github
  const thread = `${proj(f)}/merge_requests/${number}/discussions/${t.node}`
  const body = plainBody(str(p.body))
  const isThere = (p.isReplied === true && p.edited !== true) || t.replies.some(r => r.isMine && plainBody(r.body) === body)
  if (!isThere) {
    await posting(p, () => send(cx, f, isGithub ? `repos/${f.project}/pulls/${number}/comments/${t.id.split(':')[1]}/replies` : `${thread}/notes`, 'POST', { body: str(p.body) }))
    p.isReplied = true
  }
  try {
    if (isGithub) await call(cx)([f.cli, 'api', 'graphql', '--hostname', f.host, '-f', `query=${RESOLVE}`, '-f', `id=${t.node}`])
    else await send(cx, f, thread, 'PUT', { resolved: 'true' })
  } catch (err) {
    throw new OnlyUserError(`The reply is posted, but its thread wasn’t resolved: ${errorMessage(err)}`)
  }
  return { message: `Replied to the comment on ${placeOf(t)} and resolved its thread` }
}

export const retractKinds = (postedOn: PostedOn): readonly Kind[] =>
  ([[RetractKind.Delete, runDelete], [RetractKind.Resolve, runResolve]] as const).map(([kind, run]) => ({
    kinds: [kind],
    isEditable: kind === RetractKind.Resolve,
    build: (req, _who, cx) => proposing(typeof req.prUrl === 'string' ? req.prUrl : '', () => build(kind, req, cx, postedOn)),
    run: (p, cx) => running(p, () => run(p, cx)),
  }))
