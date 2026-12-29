type Done = (code: number | null) => void
export type PanelTerm = { id: string; name: string; argv: string[]; done?: Done; isEnded?: boolean }
export type Panel = { isOpen: boolean; at: string; terms: readonly PanelTerm[] }

export const NO_TERMS: Panel = { isOpen: false, at: '', terms: [] }

function keep(p: Panel, isKept: (t: PanelTerm) => boolean): Panel {
  const terms = p.terms.filter(isKept)
  const was = p.terms.findIndex(t => t.id === p.at)
  const at = terms.some(t => t.id === p.at) ? p.at : (terms[Math.min(was, terms.length - 1)]?.id ?? '')
  return { isOpen: p.isOpen && terms.length > 0, at, terms }
}

const add = (p: Panel, t: PanelTerm): Panel => ({ isOpen: true, at: t.id, terms: [...p.terms, t] })

function freeName(terms: readonly PanelTerm[]): string {
  let n = 1
  while (terms.some(t => t.name === `Terminal ${n}`)) n++
  return `Terminal ${n}`
}

export const withShell = (p: Panel, id: string): Panel => add(p, { id, name: freeName(p.terms), argv: [] })

export const withJob = (p: Panel, job: PanelTerm): Panel => add({ ...p, terms: p.terms.filter(t => t.name !== job.name) }, job)

export const without = (p: Panel, id: string): Panel => keep(p, t => t.id !== id)

export const hidden = (p: Panel): Panel => ({ ...keep(p, t => !t.isEnded), isOpen: false })

export const ended = (p: Panel, id: string): Panel => ({ ...p, terms: p.terms.map(t => (t.id === id ? { ...t, isEnded: true } : t)) })
