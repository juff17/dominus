import { dirname, join } from 'node:path'

export type Files = Map<string, string>

const CODE = /\.(ts|tsx|mjs)$/
const TEST = /\.test\.ts$/
const HELPER = /(^|\/)(tests|fixtures)\//

export const isTest = (path: string): boolean => TEST.test(path)

export function importsOf(path: string, text: string): string[] {
  return [...text.matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)].map(m => join(dirname(path), m[1]!))
}

const quoted = (text: string): string[] => [...text.matchAll(/(['"`])([^'"`\n]+)\1/g)].map(m => m[2]!.split('/').pop()!)

function edges(files: Files): Map<string, string[]> {
  const byName = new Map<string, string[]>()
  for (const path of files.keys()) {
    const name = path.split('/').pop()!
    byName.set(name, [...(byName.get(name) ?? []), path])
  }
  const usedBy = new Map<string, string[]>()
  for (const [path, text] of files) {
    if (!CODE.test(path)) continue
    const named = isTest(path) || HELPER.test(path) ? quoted(text).flatMap(n => byName.get(n) ?? []) : []
    for (const target of new Set([...importsOf(path, text), ...named])) usedBy.set(target, [...(usedBy.get(target) ?? []), path])
  }
  return usedBy
}

export function affectedTests(files: Files, changed: readonly string[]): string[] {
  const usedBy = edges(files)
  const seen = new Set(changed)
  const queue = [...changed]
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    for (const user of usedBy.get(path) ?? []) {
      if (seen.has(user)) continue
      seen.add(user)
      queue.push(user)
    }
  }
  return [...seen].filter(p => isTest(p) && files.has(p)).sort()
}
