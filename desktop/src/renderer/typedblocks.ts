const MOST_BLOCKS = 20

export const remembered = (blocks: readonly string[], text: string): string[] => {
  const block = text.trim()
  if (!block) return [...blocks]
  return [...blocks.filter(b => b !== block), block].slice(-MOST_BLOCKS)
}

export function backspacesFor(before: string, blocks: readonly string[]): number {
  for (const block of [...blocks].reverse()) {
    if (before.endsWith(`${block} `)) return [...block].length + 1
    if (before.endsWith(block)) return [...block].length
  }
  return 0
}
