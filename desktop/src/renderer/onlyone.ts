import { changes } from './effects.ts'

const underWay = new Set<string>()
const underWayChanges = changes()
export async function onlyOne<T>(key: string, f: () => Promise<T>): Promise<T | null> {
  if (underWay.has(key)) return null
  underWay.add(key)
  underWayChanges.tell()
  try {
    return await f()
  } finally {
    underWay.delete(key)
    underWayChanges.tell()
  }
}

export function useOnlyOne(key: string): [boolean, <T>(f: () => Promise<T>) => Promise<T | null>] {
  underWayChanges.useChanges()
  return [underWay.has(key), f => onlyOne(key, f)]
}
