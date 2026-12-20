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

export function problems(rules: readonly Rule[], tracked: readonly string[]): string[] {
  const out: string[] = []
  for (const r of rules) {
    if (r.paths.length === 0) out.push(`${DOC}:${r.line}: a rule must start with the files it covers, as "- \`path/to/file.ts\`: the rule"`)
    const named = [...r.paths, ...[...r.text.matchAll(/`([^`]+)`/g)].map(m => m[1]!).filter(p => TOP.test(p))]
    for (const path of new Set(named)) {
      if (!tracked.some(t => covers(path, t) || t.startsWith(`${path}/`))) out.push(`${DOC}:${r.line}: ${path} is gone. Name the file the rule covers now, or delete the rule if the code went with it.`)
    }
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
