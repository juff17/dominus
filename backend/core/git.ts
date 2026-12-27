import { type RunResult, runSync } from './proc.ts'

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

const GIT_MS = 30_000
export function gitSync(cwd: string, args: string[]): RunResult {
  const listed = runSync(['git', ...SAFE_GIT, '-C', cwd, ...LIST_FILTERS], { timeout: GIT_MS })
  if (!listed.ok && listed.exit !== 1) return listed
  return runSync(['git', ...SAFE_GIT, ...withoutRepoFilters(listed.out), '-C', cwd, ...args], { timeout: GIT_MS })
}
