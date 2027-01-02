export type Known = { readonly id: string; readonly formerIds?: readonly string[] }

export function agentAt<A extends Known>(agents: readonly A[], id: string | undefined): A | undefined {
  if (!id) return undefined
  return agents.find(a => a.id === id) ?? agents.find(a => a.formerIds?.includes(id))
}

export type View = { id: string; key: string }
let views = 0
export function viewOf(was: View | null, a: Known): View {
  if (was?.id === a.id) return was
  return { id: a.id, key: was && a.formerIds?.includes(was.id) ? was.key : `${a.id}:${++views}` }
}
