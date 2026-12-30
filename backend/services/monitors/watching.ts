import { sameLogin } from '../../settings/automations.ts'

export type Watching = { authors: readonly string[]; repos: readonly string[]; isAnyone?: boolean }

export const othersThan = (authors: readonly string[], me: string): string[] => authors.filter(a => !sameLogin(a, me))

const SEARCH_MOST = 256

const authorIs = (a: string): string => ` author:${/\[bot\]$/i.test(a) ? `app/${a.slice(0, -5)}` : a}`

export function covers(search: string, pr: { author: string; repo: string }): boolean {
  const words = search.toLowerCase().split(' ')
  const author = words.find(x => x.startsWith('author:'))?.replace(/^author:(app\/)?/, '')
  return words.includes(`repo:${pr.repo.toLowerCase()}`) && (author === undefined || sameLogin(author, pr.author))
}

export function watchedSearches(authors: readonly string[], repos: readonly string[], isAnyone = false): string[] {
  const out: string[] = []
  for (const who of isAnyone ? [''] : authors.map(authorIs)) {
    const base = `is:pr is:open archived:false${who}`
    let q = base
    for (const r of repos) {
      const more = `${q} repo:${r}`
      if (more.length > SEARCH_MOST && q !== base) {
        out.push(q)
        q = `${base} repo:${r}`
      } else q = more
    }
    if (q !== base) out.push(q)
  }
  return out
}
