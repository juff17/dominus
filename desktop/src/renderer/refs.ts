// A review comment's context as clickable pieces: the agent names code as
// path:line or path:start-end and sources as URLs (bare or as Markdown
// links), and each becomes a link. Code opens on the forge at the commit the
// comment was read on, so the line is the one the agent meant however the
// PR moves on.

export type Piece = { text: string; url?: string; isCode?: boolean }

type Pr = { url?: string; project?: string; forge?: string }

// A file's lines on the forge at one commit, or null when the PR's link or
// the commit isn't known.
export function codeUrl(pr: Pr | null, sha: string | undefined, path: string, start: number, end?: number): string | null {
  if (!pr?.url || !pr.project || !sha) return null
  let origin: string
  try {
    origin = new URL(pr.url).origin
  } catch {
    return null
  }
  const file = path.replace(/^\.?\//, '').split('/').map(encodeURIComponent).join('/')
  const gitlab = pr.forge === 'gitlab' || pr.forge === 'gl'
  const span = end && end > start ? (gitlab ? `#L${start}-${end}` : `#L${start}-L${end}`) : `#L${start}`
  return `${origin}/${pr.project}/${gitlab ? '-/' : ''}blob/${sha}/${file}${span}`
}

// A bare URL leaves out parentheses and the punctuation that ends a sentence.
const URL_SOURCE = String.raw`https?:\/\/[^\s<>()\`]*[^\s<>()\`.,;:!?'"]`
// One alternation, read left to right: a Markdown link, a code span, a bare
// URL, then a code reference. A URL's own "host:port" or "file.ts:3" is
// never read as a reference, as the URL matches first. A reference needs a
// "/" or a "." in its path, so "note:3" or "step 2:1" stay text.
const TOKEN = new RegExp(String.raw`\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\`([^\`\n]+)\`|(${URL_SOURCE})|(?<![\w/.:@-])([\w.@-]+(?:\/[\w.@-]+)*):(\d+)(?:-(\d+))?(?![\w])`, 'g')

const isPath = (p: string): boolean => /[./]/.test(p) && !/^\.+$/.test(p)

export function pieces(text: string, toCode: (path: string, start: number, end?: number) => string | null): Piece[] {
  const out: Piece[] = []
  const plain = (t: string) => {
    if (!t) return
    const last = out.at(-1)
    if (last && !last.url && !last.isCode) last.text += t
    else out.push({ text: t })
  }
  const ref = (path: string, a: string, b: string | undefined, shown: string, isCode: boolean) => {
    const url = isPath(path) ? toCode(path, Number(a), b ? Number(b) : undefined) : null
    if (url) out.push({ text: shown, url, isCode: true })
    else if (isCode) out.push({ text: shown, isCode: true })
    else plain(shown)
  }
  let at = 0
  for (const m of text.matchAll(TOKEN)) {
    plain(text.slice(at, m.index))
    at = m.index + m[0].length
    const [whole, label, link, span, bare, path, a, b] = m
    if (link) out.push({ text: label, url: link })
    else if (bare) out.push({ text: bare, url: bare })
    else if (path) ref(path, a, b, whole, false)
    else if (span !== undefined) {
      // A code span that is a reference links whole; any other stays code.
      const one = /^([\w.@/-]+):(\d+)(?:-(\d+))?$/.exec(span)
      if (one) ref(one[1], one[2], one[3], span, true)
      else out.push({ text: span, isCode: true })
    }
  }
  plain(text.slice(at))
  return out
}

// Only the bare URLs in a line, as links: a toast's message.
export function links(text: string): Piece[] {
  const out: Piece[] = []
  let at = 0
  for (const m of text.matchAll(new RegExp(URL_SOURCE, 'g'))) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) })
    out.push({ text: m[0], url: m[0] })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ text: text.slice(at) })
  return out
}
