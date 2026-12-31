import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..')
export const changelogPath = join(root, 'CHANGELOG.md')

export function changeFiles(): Map<string, string> {
  const tracked = execFileSync('git', ['ls-files', '-z', 'changelog.d'], { cwd: root, encoding: 'utf8', timeout: 60_000 }).split('\0').filter(Boolean)
  return new Map(tracked.filter(f => existsSync(join(root, f))).map(f => [f, readFileSync(join(root, f), 'utf8')]))
}
