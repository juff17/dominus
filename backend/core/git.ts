import { type RunResult, run } from './proc.ts'

export const NO_FSMONITOR = ['-c', 'core.fsmonitor=']
export const SAFE_GIT = [...NO_FSMONITOR, '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never']

export const LIST_FILTERS = ['config', '-z', '--show-scope', '--includes', '--get-regexp', '^filter\\.']

export function withoutRepoFilters(listed: string): string[] {
  const parts = listed.split('\0')
  const drivers = new Set<string>()
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [scope, entry = ''] = [parts[i], parts[i + 1]]
    const key = entry.split('\n')[0] ?? ''
    if (scope !== 'system' && scope !== 'global') drivers.add(key.slice('filter.'.length, key.lastIndexOf('.')))
  }
  return [...drivers].flatMap(d => ['clean', 'smudge', 'process'].flatMap(k => ['-c', `filter.${d}.${k}=`]).concat('-c', `filter.${d}.required=false`))
}

const LIMIT_MS = 120_000
export const GIT_STALE_MS = LIMIT_MS + 30_000
const LIMITS = { timeout: LIMIT_MS, maxBuffer: 64 * 1024 * 1024 }
export type Git = (cwd: string, args: string[]) => Promise<RunResult>

export const git: Git = async (cwd, args) => {
  const listed = await run(['git', ...SAFE_GIT, '-C', cwd, ...LIST_FILTERS], LIMITS)
  if (!listed.ok && listed.exit !== 1) return listed
  return run(['git', ...SAFE_GIT, ...withoutRepoFilters(listed.out), '-C', cwd, ...args], LIMITS)
}
