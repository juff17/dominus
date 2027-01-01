import { ApiError, ForgeKind, type Repo, Why, api, listOf, pages } from '../../core/forge.ts'
import { isRecord, num, rec, records, str } from '../../core/json.ts'
import { type Caller, call, proj, text } from './forge.ts'

type ThreadReply = { author: string; body: string; isMine: boolean }
export type Thread = {
  id: string
  node: string
  path: string
  line: number | null
  author: string
  body: string
  url: string
  isMine: boolean
  isResolved: boolean
  reactions: number
  replies: ThreadReply[]
}

const QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id isResolved path line originalLine
      comments(first: 100) { nodes { databaseId body url viewerDidAuthor author { login } reactions { totalCount } } } }
  } } }
}`

const lineOf = (v: unknown): number | null => num(v) || null

function githubThread(t: Record<string, unknown>): Thread[] {
  const [first, ...rest] = records(rec(t.comments).nodes)
  if (!first) return []
  const login = (c: Record<string, unknown>): string => str(rec(c.author).login)
  return [
    {
      id: `rc:${text(first.databaseId)}`,
      node: str(t.id),
      path: str(t.path),
      line: lineOf(t.line) ?? lineOf(t.originalLine),
      author: login(first),
      body: str(first.body),
      url: str(first.url),
      isMine: first.viewerDidAuthor === true,
      isResolved: t.isResolved === true,
      reactions: num(rec(first.reactions).totalCount),
      replies: rest.map(c => ({ author: login(c), body: str(c.body), isMine: c.viewerDidAuthor === true })),
    },
  ]
}

async function githubThreads(cx: Caller, f: Repo, number: number): Promise<Thread[]> {
  const [owner, name] = f.project.split('/')
  const out: Thread[] = []
  for (let after = ''; ; ) {
    const cmd = [f.cli, 'api', 'graphql', '--hostname', f.host, '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`, ...(after ? ['-f', `after=${after}`] : [])]
    const data = rec(rec(JSON.parse(await call(cx)(cmd))).data)
    const found = rec(rec(data.repository).pullRequest).reviewThreads
    if (!isRecord(found)) throw new ApiError(`GitHub gave no review threads for ${f.project}#${number}`, Why.Failed, [], 0)
    out.push(...records(listOf(found.nodes, 'review threads')).flatMap(githubThread))
    const page = rec(found.pageInfo)
    after = page.hasNextPage === true ? str(page.endCursor) : ''
    if (!after) return out
  }
}

function gitlabThread(d: Record<string, unknown>, me: string, prUrl: string): Thread[] {
  const [first, ...rest] = records(d.notes).filter(n => n.system !== true)
  if (!first || !isRecord(first.position)) return []
  const at = first.position
  const login = (n: Record<string, unknown>): string => str(rec(n.author).username)
  return [
    {
      id: `note:${text(first.id)}`,
      node: str(d.id),
      path: str(at.new_path) || str(at.old_path),
      line: lineOf(at.new_line) ?? lineOf(at.old_line),
      author: login(first),
      body: str(first.body),
      url: `${prUrl}#note_${text(first.id)}`,
      isMine: login(first) === me,
      isResolved: first.resolved === true,
      reactions: 0,
      replies: rest.map(n => ({ author: login(n), body: str(n.body), isMine: login(n) === me })),
    },
  ]
}

async function gitlabThreads(cx: Caller, f: Repo, number: number): Promise<Thread[]> {
  const me = str(rec(await api(call(cx), f, 'user')).username)
  if (!me) throw new ApiError('GitLab didn’t say who is logged in', Why.Failed, [], 0)
  const url = `https://${f.host}/${f.project}/-/merge_requests/${number}`
  return records(await pages(call(cx), f, `${proj(f)}/merge_requests/${number}/discussions`)).flatMap(d => gitlabThread(d, me, url))
}

export async function threadsOn(cx: Caller, f: Repo, number: number, isWanted: (t: Thread) => boolean): Promise<Thread[]> {
  if (f.kind === ForgeKind.Github) return (await githubThreads(cx, f, number)).filter(isWanted)
  const out: Thread[] = []
  for (const t of (await gitlabThreads(cx, f, number)).filter(isWanted)) {
    const emoji = await pages(call(cx), f, `${proj(f)}/merge_requests/${number}/notes/${t.id.slice('note:'.length)}/award_emoji`)
    out.push({ ...t, reactions: emoji.length })
  }
  return out
}
