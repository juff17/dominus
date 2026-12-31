import { randomUUID } from 'node:crypto'
import { readTextFile, writeAtomic } from './json.ts'

export function loginId(path: string): string {
  const had = readTextFile(path)?.trim()
  if (had) return had
  const id = randomUUID()
  writeAtomic(path, id)
  return id
}
