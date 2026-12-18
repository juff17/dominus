import { rec, str } from '../../core/json.ts'
import { targetOf } from './forge.ts'
import { type Kind, ProposeError } from './types.ts'

const NoticeCategory = { Released: 'released', Setting: 'setting' } as const
type NoticeCategory = (typeof NoticeCategory)[keyof typeof NoticeCategory]
export const NOTICE_CATEGORIES: readonly NoticeCategory[] = Object.values(NoticeCategory)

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
      key: `notice:${name}`,
      pr,
      category: cat,
      job: { name, ...(id ? { id } : {}), ...(url ? { url } : {}), stage: str(job.stage) },
      cause: field(req, 'cause'),
      fix: field(req, 'fix'),
    }
  },
  mustAsk: () => true,
  run: async () => {
    throw new Error('A notice has nothing to run: dismiss it once you have read it')
  },
}
