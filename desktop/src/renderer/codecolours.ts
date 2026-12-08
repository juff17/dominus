// How code is coloured in diffs, by the setting general.codeColours: the
// app's own colours (app.css, under [data-code="dominus"]), or one of
// highlight.js's schemes, scoped to the diff's text. Every scheme's rules
// are in the page at once, each under its own [data-code], so a change of
// the setting only changes the attribute on <html>.

// The schemes as the setting names them (backend/settings/catalog.ts has
// the same list), each with highlight.js's file under styles/.
export const SCHEMES = {
  'github-dark': 'github-dark',
  'github-dark-dimmed': 'github-dark-dimmed',
  'one-dark': 'atom-one-dark',
  'vs-dark': 'vs2015',
  monokai: 'monokai',
  dracula: 'base16/dracula',
  nord: 'nord',
  'tokyo-night': 'tokyo-night-dark',
  'gruvbox-dark': 'base16/gruvbox-dark-medium',
  'solarized-dark': 'base16/solarized-dark',
} as const
export type Scheme = keyof typeof SCHEMES | 'dominus'

export const schemeOf = (v: unknown): Scheme => (typeof v === 'string' && Object.hasOwn(SCHEMES, v) ? (v as Scheme) : 'dominus')

// A highlight.js theme as rules for the diff's text alone: `.hljs` (the
// code's own colour) becomes the line's text, every `.hljs-*` token is
// looked for inside it, and what's for a <pre> or <code> block goes. The
// diff keeps its own backgrounds, the tints of added and removed lines, so
// no rule sets one.
export function scoped(css: string, scheme: string): string {
  const root = `[data-code="${scheme}"] .cd-t`
  const rules: string[] = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]
      .split(',')
      .map(s => s.trim())
      .flatMap(s => (s === '.hljs' ? [root] : /^\.hljs[-\w]/.test(s) && !s.includes('::') ? [`${root} ${s}`] : []))
    const decls = m[2]
      .split(';')
      .map(d => d.trim())
      .filter(d => d && !/^background(-color|-image)?\s*:/i.test(d))
    if (selectors.length && decls.length) rules.push(`${selectors.join(', ')} { ${decls.join('; ')} }`)
  }
  return rules.join('\n')
}
