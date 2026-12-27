export function bare(path: string): string {
  const text = path.trim()
  let end = text.length
  while (end > 1 && text[end - 1] === '/') end--
  return text.slice(0, end)
}

export function typedPath(text: string): { dir: string; q: string } {
  const path = text.trimStart()
  const cut = path.lastIndexOf('/')
  if (cut < 0) return { dir: '~', q: path === '~' ? '' : path }
  return { dir: bare(path.slice(0, cut) || '/'), q: path.slice(cut + 1) }
}

export const under = (dir: string, name: string): string => (dir.endsWith('/') ? dir + name : `${dir}/${name}`)

export function upFrom(dir: string): string | null {
  if (dir === '~' || dir === '/' || !dir.includes('/')) return null
  return dir.slice(0, dir.lastIndexOf('/')) || '/'
}

export function matching<T extends { name: string }>(folders: readonly T[], q: string): T[] {
  const words = q.trim().toLowerCase()
  const shown = folders.filter(f => (words.startsWith('.') || !f.name.startsWith('.')) && f.name.toLowerCase().includes(words))
  const starts = (f: T) => f.name.toLowerCase().startsWith(words)
  return [...shown.filter(starts), ...shown.filter(f => !starts(f))]
}

export function startedOver(was: string, now: string): string {
  const added = was.endsWith('/') && now.startsWith(was) ? now.slice(was.length) : ''
  if (added.length > 1 && /^(\/|~\/)/.test(added)) return added
  return now.replace(/^.+\/(?=~\/)/, '')
}
