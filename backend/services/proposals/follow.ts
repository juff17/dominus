import { str } from '../../core/json.ts'
import { t } from '../../core/text.ts'
import { FollowUntil } from '../../settings/automations.ts'
import { prInfo, prUrlOf } from './forge.ts'
import { headed, subjectOf } from './headline.ts'
import { type Kind, ProposeError } from './types.ts'

const BRANCH = /^[^\s\x00-\x1f\x7f]{1,250}$/
const SHA = /^[0-9a-f]{7,64}$/
const isUntil = (v: unknown): v is FollowUntil => Object.values(FollowUntil).some(u => u === v)

const invalid = (message: string, field: string): ProposeError => new ProposeError(422, 'invalid', message, field)

export const follow: Kind = {
  kinds: ['follow'],
  isEditable: false,
  build: async req => {
    const pr = prInfo(prUrlOf(req))
    const base = str(req.base)
    const sha = str(req.sha)
    if (!BRANCH.test(base)) throw invalid('base is not a branch name', 'base')
    if (!SHA.test(sha)) throw invalid('sha is not a commit', 'sha')
    if (!isUntil(req.until)) throw invalid('until must be finishes, passes or fails', 'until')
    const until = t(`approvals.follow.until.${req.until}`)
    return {
      kind: 'follow',
      ...headed({ subject: subjectOf(str(req.branch), pr), action: t('approvals.follow.action', { base }), detail: until }),
      key: 'follow',
      pr,
      base,
      sha,
      briefing: t('approvals.follow.briefing', { ref: pr.ref, base, sha: sha.slice(0, 8), until }),
    }
  },
  run: async p => ({ message: t('approvals.follow.started', { base: str(p.base) }) }),
}
