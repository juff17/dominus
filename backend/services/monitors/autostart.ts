import { t } from '../../core/text.ts'
import { type Settings, row } from '../../settings/catalog.ts'
import type { HostResult, Pr } from './forge.ts'
import { sameLogin } from './watching.ts'

export const ON = 'monitors.autoStart'
export const NAMES = 'monitors.autoStartAuthors'

type Names = Pick<Settings, typeof ON | typeof NAMES>

export function loginsOf(hosts: readonly HostResult[]): string[] {
  const out: string[] = []
  for (const h of hosts) if (h.me && row(NAMES).item.test(h.me) && !out.some(x => sameLogin(x, h.me))) out.push(h.me)
  return out.slice(0, row(NAMES).max)
}

export const openedBy = (pr: Pr, names: readonly string[]): boolean => names.some(n => sameLogin(n, pr.author))

export type Checked = { patch: Record<string, unknown>; warning: string }

export function autoStartPatch(patch: Record<string, unknown>, now: Names, logins: readonly string[]): Checked {
  const on = (patch[ON] ?? now[ON]) === true
  const names = NAMES in patch ? patch[NAMES] : now[NAMES]
  if (!on || (Array.isArray(names) && names.length)) return { patch, warning: '' }
  const turning = patch[ON] === true && !(NAMES in patch)
  if (turning && logins.length) return { patch: { ...patch, [NAMES]: [...logins] }, warning: '' }
  return { patch: { ...patch, [ON]: false }, warning: t(turning ? 'monitors.notes.autoStartNoLogin' : 'monitors.notes.autoStartNoNames') }
}
