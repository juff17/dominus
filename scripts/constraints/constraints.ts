import { matchesGlob } from 'node:path'

export type Rule = { section: string; line: number; paths: string[]; text: string }

export const DOC = 'docs/constraints.md'

const TOP = /^(backend|desktop|plugins|install|scripts|tests|ghostty|docs|theme|\.github)\/[^\s<>]*$/

export function rulesIn(doc: string): Rule[] {
  const out: Rule[] = []
  let section = ''
  for (const [i, line] of doc.split('\n').entries()) {
    if (line.startsWith('## ')) section = line.slice(3).trim()
    if (!line.startsWith('- ')) continue
    const m = /^- ((?:`[^`]+`(?:, | and )?)+): (.*)$/.exec(line)
    out.push({ section, line: i + 1, paths: m ? [...m[1]!.matchAll(/`([^`]+)`/g)].map(p => p[1]!) : [], text: m ? m[2]! : line.slice(2) })
  }
  return out
}

export function covers(pattern: string, path: string): boolean {
  if (pattern.endsWith('/')) return path.startsWith(pattern)
  return pattern === path || (pattern.includes('*') && matchesGlob(path, pattern))
}

export function rulesFor(rules: readonly Rule[], paths: readonly string[]): Rule[] {
  return rules.filter(r => r.paths.some(pattern => paths.some(p => covers(pattern, p))))
}

export const MOST_RULES = 15

export function problems(rules: readonly Rule[], tracked: readonly string[], read: (path: string) => string): string[] {
  const out: string[] = []
  if (rules.length > MOST_RULES) out.push(`${DOC}: ${rules.length} rules, and it holds at most ${MOST_RULES}. Turn one into a test, a lint rule or a type, or delete the one that matters least. Don't raise the limit: a long page goes stale.`)
  for (const r of rules) {
    if (r.paths.length === 0) out.push(`${DOC}:${r.line}: a rule must start with the files it covers, as "- \`path/to/file.ts\`: the rule"`)
    const quoted = [...r.text.matchAll(/`([^`]+)`/g)].map(m => m[1]!)
    const named = [...r.paths, ...quoted.filter(p => TOP.test(p))]
    for (const path of new Set(named)) {
      if (!tracked.some(t => covers(path, t) || t.startsWith(`${path}/`))) out.push(`${DOC}:${r.line}: ${path} is gone. Name the file the rule covers now, or delete the rule if the code went with it.`)
    }
    const code = quoted.filter(q => !TOP.test(q)).map(q => q.replace(/\(\)$/, ''))
    if (code.length === 0) continue
    const texts = tracked.filter(t => [...named].some(p => covers(p, t))).map(read)
    for (const name of new Set(code)) if (!texts.some(text => text.includes(name))) out.push(`${DOC}:${r.line}: \`${name}\` isn't in the files this rule names. If the code changed, check the rule still holds, then fix or delete it.`)
  }
  return out
}

export function show(rules: readonly Rule[]): string[] {
  const out: string[] = []
  let section = ''
  for (const r of rules) {
    if (r.section !== section) out.push(`${section ? '\n' : ''}${r.section}`)
    section = r.section
    out.push(`- ${r.paths.join(', ')}: ${r.text}`)
  }
  return out
}
