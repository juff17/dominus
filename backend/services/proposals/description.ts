import { AuthError, ForgeKind, type Repo, api } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'
import { errorMessage } from '../../core/log.ts'
import { prWord } from '../../core/pr-label.ts'
import { localPictures } from './attachments.ts'
import { type Caller, type Sender, call, forgeOf, parseUrl, proj, send } from './forge.ts'
import { ProposeError, type Stored } from './types.ts'

const invalid = (message: string): ProposeError => new ProposeError(422, 'invalid', message, 'body')

type Pr = { repo: Repo; number: number }

const pathOf = ({ repo: f, number }: Pr): string => (f.kind === ForgeKind.Github ? `repos/${f.project}/pulls/${number}` : `${proj(f)}/merge_requests/${number}`)
const plain = (body: string): string => body.replaceAll('\r\n', '\n').trim()

async function descriptionNow(cx: Caller, at: Pr): Promise<string> {
  const pr = rec(await api(call(cx), at.repo, pathOf(at)))
  return str(at.repo.kind === ForgeKind.Github ? pr.body : pr.description)
}

export async function newDescription(cx: Caller, url: string, body: unknown): Promise<{ body?: string; body_was?: string }> {
  if (body === undefined || body === null) return {}
  if (typeof body !== 'string' || !body.trim()) throw invalid('body must be text: the whole new description')
  const at = parseUrl(url)
  const local = localPictures(body, at.repo.kind)[0]
  if (local) throw invalid(`${local} isn’t on the web: a push’s screenshots go in a comment, so keep only the pictures the description already links`)
  const was = await descriptionNow(cx, at)
  return plain(was) === plain(body) ? {} : { body, body_was: was }
}

export async function describe(cx: Sender, p: Stored): Promise<boolean> {
  if (typeof p.body !== 'string') return false
  const at = forgeOf(p)
  const word = prWord(at.repo.kind)
  const now = plain(await descriptionNow(cx, at))
  if (now === plain(p.body)) return true
  if (now !== plain(str(p.body_was))) throw new Error(`Someone edited the ${word}’s description since the proposal, so nothing was pushed; read it again and propose it again`)
  const isGithub = at.repo.kind === ForgeKind.Github
  try {
    await send(cx, at.repo, pathOf(at), isGithub ? 'PATCH' : 'PUT', isGithub ? { body: p.body } : { description: p.body })
  } catch (e) {
    if (e instanceof AuthError) throw e
    throw new Error(`The ${word}’s description wasn’t updated, so nothing was pushed (${errorMessage(e)})`)
  }
  return true
}
