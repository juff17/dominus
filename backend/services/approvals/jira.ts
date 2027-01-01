import { isRecord, readPlain, rec, str } from '../../core/json.ts'
import { errCode, errorMessage } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { TokenKind, envFile, readEnv } from '../../settings/env.ts'
import { type FetchLike, JiraFailed, type JiraLogin, browseUrl, cloudBase, jiraCall, mayHaveWorked, trimSite } from '../../clients/jira/jira.ts'
import { log, text as asText } from './forge.ts'
import { headed } from './headline.ts'
import { keepShots, placesOf } from './pictures.ts'
import type { Clock, Kind, ProposeCx, Ran, RunCx, Stored, Who } from './types.ts'
import { OnlyUserError, ProposeError } from './types.ts'
import { Why } from '../../clients/jira/tracker.ts'
import { names, shot } from '../../core/pictures.ts'
import { isVideoName } from '../../core/video.ts'
import { wiki } from '../../clients/jira/wiki.ts'
import { attachment } from '../../clients/jira/attachment.ts'

type Env = Record<string, string | undefined>

const TIMEOUT_S = 30
const TITLE_TIMEOUT_S = 5
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/
const SCOPES = 'write:comment:jira and write:attachment:jira'

class JiraError extends Error {}

export function config(env: Env): JiraLogin {
  const path = envFile(env)
  let unread = ''
  const values = readEnv({
    file: path,
    environ: env,
    read: f => {
      try {
        return readPlain(f)
      } catch (e) {
        unread = String(errCode(e) ?? errorMessage(e))
        return undefined
      }
    },
  })
  if (unread && !values.JIRA_API_TOKEN) throw new JiraError(`No Jira login: couldn’t read ${path}: ${unread}`)
  let site = trimSite(values.JIRA_SITE ?? '')
  if (site && !site.startsWith('https://')) site = `https://${site.replace(/^http:\/\//, '')}`
  const gone = (
    [
      ['JIRA_SITE', site],
      ['JIRA_EMAIL', values.JIRA_EMAIL],
      ['JIRA_API_TOKEN', values.JIRA_API_TOKEN],
    ] as const
  )
    .filter(([, v]) => !v)
    .map(([k]) => k)
  if (gone.length) throw new JiraError(`No Jira login: ${gone.join(', ')} not set in ${path}`)
  return { site, email: values.JIRA_EMAIL as string, token: values.JIRA_API_TOKEN as string, kind: values.JIRA_TOKEN_KIND === 'classic' ? TokenKind.Classic : TokenKind.Scoped }
}

type CallCx = { fetch: FetchLike; clock?: Clock }
type CallOpts = { method?: string; body?: Uint8Array | string; headers?: Record<string, string> }

async function call(cx: CallCx, c: JiraLogin, url: string, opts: CallOpts = {}): Promise<unknown> {
  const seconds = Math.max(1, Math.min(TIMEOUT_S, cx.clock ? cx.clock.left() : TIMEOUT_S))
  try {
    return await jiraCall(cx.fetch, c, url, { ...opts, timeoutMs: seconds * 1000 })
  } catch (e) {
    if (e instanceof JiraFailed && e.why === Why.Auth) throw new JiraFailed(Why.Auth, `Jira refused the hub’s token (${e.message}): it needs ${SCOPES}, as README.md’s Jira part says`, e.status)
    throw e
  }
}

async function base(cx: CallCx, c: JiraLogin): Promise<string> {
  if (c.kind === TokenKind.Classic) return c.site
  const seconds = Math.max(1, Math.min(TIMEOUT_S, cx.clock ? cx.clock.left() : TIMEOUT_S))
  return (await cloudBase(cx.fetch, c, seconds * 1000)).base
}

async function upload(cx: CallCx, c: JiraLogin, root: string, key: string, name: string, data: Uint8Array): Promise<void> {
  await call(cx, c, `${root}/rest/api/2/issue/${key}/attachments`, { method: 'POST', ...attachment(name, data) })
}

export function ticketKey(url: string, c: Pick<JiraLogin, 'site'>): string {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new JiraError(`Not a Jira ticket link: ${url}`)
  }
  const m = /\/browse\/([A-Z][A-Z0-9_]*-\d+)$/.exec(u.pathname.replace(/\/+$/, ''))
  if (!m) throw new JiraError(`Not a Jira ticket link: ${url}`)
  const site = new URL(c.site)
  if (u.protocol !== 'https:' || u.username || u.password || u.host.toLowerCase() !== site.host.toLowerCase()) throw new JiraError(`${url} isn’t on the hub’s Jira site (${c.site})`)
  return m[1]
}

async function comment(cx: RunCx, url: string, body: string, images: readonly string[], sources: readonly string[] = []): Promise<string> {
  const c = config(cx.env)
  const key = ticketKey(url, c)
  const root = await base(cx, c)
  const pictures = images.map(path => [path, shot(path, cx.env)] as const)
  const attached = names(pictures.map(([path]) => path))
  if (pictures.length) {
    const issue = rec(await call(cx, c, `${root}/rest/api/2/issue/${key}?fields=attachment`))
    const list = rec(issue.fields).attachment
    const have = new Set((Array.isArray(list) ? list : []).filter(isRecord).map(a => `${asText(a.filename)}\0${asText(a.size)}`))
    for (const [path, data] of pictures) {
      const name = attached.get(path) as string
      if (have.has(`${name}\0${data.length}`)) continue
      cx.clock.inTime('attaching the screenshots')
      await upload(cx, c, root, key, name, data)
      log.info('screenshot attached', { id: key, path, bytes: data.length })
    }
  }
  const text = wiki(body, placesOf(attached, images, sources))
  cx.clock.inTime('posting the comment')
  const sent = { method: 'POST', body: JSON.stringify({ body: text }), headers: { 'Content-Type': 'application/json' } }
  const made = await call(cx, c, `${root}/rest/api/2/issue/${key}/comment`, sent).catch((err: unknown) => {
    if (!mayHaveWorked(err)) throw err
    log.warn('post got no answer', { id: key, kind: 'jira', err })
    throw new OnlyUserError(t('approvals.unanswered', { err: errorMessage(err), ref: key }))
  })
  const cid = isRecord(made) ? asText(made.id ?? '') : ''
  const link = `${c.site}/browse/${key}${cid ? `?focusedCommentId=${cid}` : ''}`
  log.info('comment posted', { id: key, comment: cid, images: pictures.length })
  return link
}

function ticketInfo(url: string): Stored['pr'] {
  const m = /\/browse\/([A-Z][A-Z0-9_]*-\d+)/.exec(url)
  if (!m) throw new ProposeError(422, 'invalid', `Not a Jira ticket link: ${url}`, 'ticket')
  return { key: `jira:${m[1]}`, url, number: m[1], forge: 'jira', repo: m[1], ref: '' }
}

async function ticketTitle({ fetch }: CallCx, c: JiraLogin, key: string): Promise<string> {
  const cx: CallCx = { fetch, clock: { left: () => TITLE_TIMEOUT_S, inTime: () => {} } }
  const issue = rec(await call(cx, c, `${await base(cx, c)}/rest/api/2/issue/${key}?fields=summary`))
  return str(rec(issue.fields).summary)
}

async function buildJira(req: Record<string, unknown>, who: Who, cx: ProposeCx) {
  const { ticket, body, images } = req
  if (typeof body !== 'string' || !body) throw new ProposeError(422, 'invalid', 'A Jira comment needs body', 'body')
  if (typeof ticket !== 'string' || !KEY.test(ticket)) throw new ProposeError(422, 'invalid', `ticket must be a Jira key such as ENG-412, not ${JSON.stringify(ticket ?? '')}`, 'ticket')
  let login: JiraLogin
  try {
    login = config(cx.env)
  } catch (e) {
    if (e instanceof JiraError) throw new ProposeError(422, 'forge-failed', e.message)
    throw e
  }
  const pr = ticketInfo(browseUrl(login.site, ticket))
  const shots = keepShots(images, cx.env)
  try {
    pr.title = await ticketTitle(cx, login, ticket)
  } catch (err) {
    log.warn('ticket title unread', { id: ticket, err })
  }
  const videos = shots.images.filter(isVideoName).length
  const stills = shots.images.length - videos
  const counted = (n: number, what: string): string[] => (n ? [`${n} ${what}${n !== 1 ? 's' : ''}`] : [])
  return {
    kind: 'jira',
    ...headed({ subject: String(pr.number), action: 'Jira comment', detail: [...counted(stills, 'screenshot'), ...counted(videos, 'video')].join(', ') }),
    key: `jira:${who.session}`,
    pr,
    body,
    ...shots,
    where: pr.repo,
  }
}

async function posted(p: Stored, cx: RunCx): Promise<Ran> {
  const images = Array.isArray(p.images) ? p.images.map(String) : []
  const sources = Array.isArray(p.image_sources) ? p.image_sources.map(String) : []
  const link = await comment(cx, String(p.pr.url), typeof p.body === 'string' ? p.body : '', images, sources)
  return { message: `Posted to ${asText(p.pr.number)}`, extra: { url: link } }
}

export const jira: Kind = { kinds: ['jira'], isEditable: true, build: buildJira, run: posted }
