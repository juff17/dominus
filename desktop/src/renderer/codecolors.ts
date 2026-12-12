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
