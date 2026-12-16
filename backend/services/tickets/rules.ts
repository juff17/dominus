import { ROLES, type Role } from '../../agents/launch.ts'
import { isRecord } from '../../core/json.ts'

export type Rule = { column: string; role: Role; isFix: boolean; isOn: boolean }
export type RuleBook = Record<string, Rule[]>

const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v)

export function ruleOf(v: unknown): Rule | null {
  if (!isRecord(v) || typeof v.column !== 'string' || !v.column || !isRole(v.role)) return null
  return { column: v.column, role: v.role, isFix: v.role !== 'work' && v.isFix === true, isOn: v.isOn !== false }
}

export function uniqueRules(rules: readonly Rule[]): Rule[] {
  const seen = new Set<string>()
  return rules.filter(r => {
    const id = `${r.column}\n${r.role}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

export function ruleBookOf(v: unknown): RuleBook {
  if (!isRecord(v)) return {}
  const out: RuleBook = {}
  for (const [board, list] of Object.entries(v)) {
    if (!Array.isArray(list)) continue
    const rules = uniqueRules(list.map(ruleOf).filter((r): r is Rule => !!r))
    if (rules.length) out[board] = rules
  }
  return out
}

export const rulesFor = (rules: readonly Rule[], column: string): Rule[] => rules.filter(r => r.isOn && r.column === column)
