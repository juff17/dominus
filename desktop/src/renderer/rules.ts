export type Rule = { match: { authors: string[]; [k: string]: unknown }; action: string; [k: string]: unknown }

export function moveRule(rules: readonly Rule[], i: number, by: -1 | 1): Rule[] {
  const j = i + by
  if (i < 0 || j < 0 || i >= rules.length || j >= rules.length) return [...rules]
  const out = [...rules]
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}

export const removeRule = (rules: readonly Rule[], i: number): Rule[] => rules.filter((_, k) => k !== i)

export function putRule(rules: readonly Rule[], i: number, authors: string[], action: string): Rule[] {
  const old = rules[i]
  const rule: Rule = old ? { ...old, match: { ...old.match, authors }, action } : { match: { authors }, action }
  return i < rules.length ? rules.map((r, k) => (k === i ? rule : r)) : [...rules, rule]
}

export type Added = { authors: string[]; bad: string[] }

export function addAuthors(authors: readonly string[], typed: string, pattern: RegExp): Added {
  const out = [...authors]
  const bad: string[] = []
  for (const name of typed.split(/[\s,]+/).map(s => s.replace(/^@/, '')).filter(Boolean)) {
    if (!pattern.test(name)) bad.push(name)
    else if (!out.some(a => a.toLowerCase() === name.toLowerCase())) out.push(name)
  }
  return { authors: out, bad }
}
