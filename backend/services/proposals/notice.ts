// The notice kind, a pipeline watcher's: a failed job the agent can't fix
// or retry, for the user to read in Approvals and dismiss. Either the fix is
// a code change in code already merged or being released (`released`), or
// it isn't code at all: a setting, a CI variable or secret, a permission or
// a quota (`setting`). It holds the job, its link, the log line that shows
// the cause and the fix the agent suggests. Nothing runs: it's only ever
// dismissed.

import { rec, str } from '../../core/json.ts'
import { targetOf } from './forge.ts'
import { type Kind, ProposeError } from './types.ts'

export const NOTICE_CATEGORIES = ['released', 'setting'] as const
export type NoticeCategory = (typeof NOTICE_CATEGORIES)[number]

// Long enough for a log line and a few lines of fix; a whole log isn't one.
const MOST = 2000

const invalid = (message: string, field: string): ProposeError => new ProposeError(422, 'invalid', message, field)

function field(req: Record<string, unknown>, key: string, most = MOST): string {
  const v = req[key]
  if (typeof v !== 'string' || !v.trim()) throw invalid(`A notice needs ${key}`, key)
  if (v.length > most) throw invalid(`${key} is longer than ${most} characters: quote the one line that matters`, key)
  return v.trim()
}

const TITLE: Record<NoticeCategory, string> = {
  released: 'needs a fix in code already merged',
  setting: 'needs a setting changed',
}

export const notice: Kind = {
  kinds: ['notice'],
  isEditable: false,
  isDismissOnly: true,
  build: async req => {
    const pr = targetOf(req)
    const category = req.category
    if (!NOTICE_CATEGORIES.includes(category as NoticeCategory)) throw invalid(`category must be one of ${NOTICE_CATEGORIES.join(', ')}`, 'category')
    const job = rec(req.job)
    const name = str(job.name).trim()
    if (!name) throw invalid('A notice needs job.name', 'job')
    const url = str(job.url).trim()
    if (url && !/^https?:\/\//i.test(url)) throw invalid('job.url must be the job\'s http(s) link', 'job')
    const id = typeof job.id === 'number' ? String(job.id) : str(job.id)
    const cat = category as NoticeCategory
    return {
      kind: 'notice',
      title: `${name} ${TITLE[cat]}`,
      // One notice a job on a pipeline: a newer one about it replaces it.
      key: `notice:${name}`,
      pr,
      category: cat,
      job: { name, ...(id ? { id } : {}), ...(url ? { url } : {}), stage: str(job.stage) },
      cause: field(req, 'cause'),
      fix: field(req, 'fix'),
    }
  },
  // Settings can't make a notice run on its own: there is nothing to run.
  mustAsk: () => true,
  run: async () => {
    throw new Error('A notice has nothing to run: dismiss it once you have read it')
  },
}
