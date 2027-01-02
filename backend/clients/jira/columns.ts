import { App, type Rule, rulesOf } from '../../settings/automations.ts'
import type { Board, Column } from './tracker.ts'

type Kept = Pick<Column, 'id' | 'statusIds'>

const ofStatus = (statusId: string): string => `s${statusId}`
export const columnId = (statusIds: readonly string[], place: number): string => (statusIds.length ? ofStatus(statusIds[0]) : `empty-${place}`)

export const columnOf = <C extends Kept>(columns: readonly C[], id: string): C | undefined => columns.find(c => c.id === id) ?? columns.find(c => c.statusIds.some(s => ofStatus(s) === id))

export const isByPlace = (b: Pick<Board, 'columns'>): boolean => b.columns.length > 0 && b.columns.every((c, i) => c.id === String(i))

export function withColumnIds(b: Board): Board {
  const ids = new Map(b.columns.map((c, i) => [c.id, columnId(c.statusIds, i)]))
  const moved = (tickets: Board['mine']) => tickets.map(x => ({ ...x, column: ids.get(x.column) ?? x.column }))
  return { ...b, columns: b.columns.map(c => ({ ...c, id: ids.get(c.id) ?? c.id })), unassigned: moved(b.unassigned), mine: moved(b.mine) }
}

const isColumnRule = (r: Rule, board: string): boolean => r.app === App.Jira && r.event === 'column' && r.board === board

export function rulesByColumn(rules: readonly Rule[], b: Board): readonly Rule[] | null {
  const idOf = (which: string): string | undefined => (/^\d+$/.test(which) && b.columns[Number(which)] ? columnId(b.columns[Number(which)].statusIds, Number(which)) : undefined)
  if (!rules.some(r => isColumnRule(r, b.id) && idOf(r.which))) return null
  return rulesOf(rules.map(r => (isColumnRule(r, b.id) ? { ...r, which: idOf(r.which) ?? r.which } : r)))
}

export type Here = { board: string; columns: readonly Kept[]; site: string }

export const isElsewhere = (r: Rule, site: string): boolean => !!r.site && !!site && r.site !== site

export function rulesHere(rules: readonly Rule[], { board, columns, site }: Here): Rule[] {
  const shown = rules.filter(r => !isElsewhere(r, site)).map(r => (isColumnRule(r, board) ? { ...r, which: columnOf(columns, r.which)?.id ?? r.which } : r))
  const isDouble = (a: Rule, b: Rule): boolean => isColumnRule(a, board) && isColumnRule(b, board) && a.which === b.which && a.act === b.act
  return shown.filter((r, i) => !shown.some((o, k) => k !== i && isDouble(o, r) && (o.isOn === r.isOn ? k < i : o.isOn)))
}

export const leftSite = (rules: readonly Rule[], site: string): readonly Rule[] | null =>
  rules.some(r => r.event === 'column' && !r.site) ? rules.map(r => (r.event === 'column' && !r.site ? { ...r, site } : r)) : null
