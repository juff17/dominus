export type Watching = { authors: readonly string[]; repos: readonly string[] }

const loginOf = (name: string): string => name.toLowerCase().replace(/\[bot\]$/, '')

export const sameLogin = (a: string, b: string): boolean => !!a && !!b && loginOf(a) === loginOf(b)

export const othersThan = (authors: readonly string[], me: string): string[] => authors.filter(a => !sameLogin(a, me))

const SEARCH_MOST = 256

export function watchedSearches(authors: readonly string[], repos: readonly string[]): string[] {
  const out: string[] = []
  for (const a of authors) {
    const base = `is:pr is:open archived:false author:${/\[bot\]$/i.test(a) ? `app/${a.slice(0, -5)}` : a}`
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
