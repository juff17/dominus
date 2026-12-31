import { matchesGlob } from 'node:path'

import type { Repo } from '../../core/forge.ts'
import { rec } from '../../core/json.ts'
import { type Kept, attach } from './attachments.ts'
import { type Caller, GitError, git, log } from './forge.ts'
import { ProposeError } from './types.ts'
import { runsDir } from '../../core/pictures.ts'

const REASON_MOST = 300
const TEST = /\.test\.[^/]+$/

export type UiShots = Kept & { no_shots?: string }
type Range = { from: string; head: string }
type Target = { repo: Repo; body: string }

async function uiGlobs(cx: Caller, wt: string, from: string): Promise<string[]> {
  let text: string
  try {
    text = await git(cx, wt, 'show', `${from}:package.json`)
  } catch (e) {
    if (e instanceof GitError) return []
    throw e
  }
  try {
    const globs = rec(rec(JSON.parse(text)).dominus).shots
    return Array.isArray(globs) ? globs.filter(g => typeof g === 'string') : []
  } catch (err) {
    log.warn('package.json unread, so no screenshots are asked for', { path: wt, err })
    return []
  }
}

async function uiChanges(cx: Caller, wt: string, { from, head }: Range): Promise<string[]> {
  const globs = await uiGlobs(cx, wt, from)
  if (!globs.length) return []
  const changed = (await git(cx, wt, 'diff', '--name-only', '--end-of-options', from, head)).split('\n').filter(Boolean)
  return changed.filter(p => !TEST.test(p) && globs.some(g => matchesGlob(p, g)))
}

export async function uiShots(cx: Caller & { env: Record<string, string | undefined> }, wt: string, range: Range | null, req: { images?: unknown; noShots?: unknown }, to: Target): Promise<UiShots> {
  const { noShots } = req
  if (noShots !== undefined && noShots !== null && (typeof noShots !== 'string' || !noShots.trim() || noShots.length > REASON_MOST)) throw new ProposeError(422, 'invalid', `noShots is one sentence of at most ${REASON_MOST} characters`, 'noShots')
  const keep = () => attach(cx, to.repo, to.body, { images: req.images })
  const hasImages = Array.isArray(req.images) && req.images.length > 0
  if (hasImages || noShots) return { ...(await keep()), ...(!hasImages && noShots ? { no_shots: noShots.trim() } : {}) }
  const ui = range ? await uiChanges(cx, wt, range) : []
  if (!ui.length) return keep()
  const list = ui.slice(0, 5).join(', ') + (ui.length > 5 ? ` and ${ui.length - 5} more` : '')
  throw new ProposeError(422, 'invalid', `This changes what the user sees (${list}), so it needs screenshots from before and after. Take them the way the repo’s docs say, save them under ${runsDir(cx.env)} and pass their paths as images. If nothing looks different, pass noShots with the reason: the user reads it in Approvals`, 'images')
}
