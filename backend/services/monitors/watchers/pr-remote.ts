import { ApiError, AuthError, parseRemote } from '../../../core/forge.ts'
import { NO_FSMONITOR } from '../../../core/git.ts'
import { logger } from '../../../core/log.ts'
import { type Forge, callFor } from './forge.ts'
import { ShapeError } from '../../../agents/watching/reply.ts'
import { isSystemError } from '../../../agents/watching/shared.ts'

const LOG = logger('watch_pr')

export async function findRemote(forge: Pick<Forge, 'host' | 'project'>, cwd: string, git: (cwd: string) => Promise<string> = c => callFor(LOG)(['git', ...NO_FSMONITOR, 'remote', '-v'], c)): Promise<string | null> {
  let out: string
  try {
    out = await git(cwd)
  } catch (err) {
    if (err instanceof ApiError || err instanceof AuthError || isSystemError(err)) return null
    throw err
  }
  const wantHost = forge.host.split(':')[0].toLowerCase()
  const wantProject = forge.project.toLowerCase()
  const byPath = new Set<string>()
  for (const line of out.split('\n')) {
    if (line === '') continue
    const words = line.split(/\s+/).filter(Boolean)
    if (words.length < 2) throw new ShapeError(`git remote -v gave a line without a URL: ${JSON.stringify(line)}`)
    const [name, url] = words
    const [host, project] = parseRemote(url)
    if (host.toLowerCase() === wantHost && project.toLowerCase() === wantProject) return name
    const alias = !host.includes('.') || host.toLowerCase().startsWith(`${wantHost}-`) || host.toLowerCase().startsWith(`${wantHost}_`)
    if (project.toLowerCase() === wantProject && alias) byPath.add(name)
  }
  return byPath.size === 1 ? [...byPath][0] : null
}
