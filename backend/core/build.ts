import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { errCode, logger, warnOnce } from './log.ts'
import { CONF } from './paths.ts'

const log = logger('build')

const read = (path: string): string => {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'git file unreadable', err, { path })
    return ''
  }
}

function gitDir(repo: string): string {
  const dotGit = join(repo, '.git')
  const pointer = /^gitdir: (.+)$/m.exec(read(dotGit))?.[1]
  if (!pointer) return dotGit
  return isAbsolute(pointer) ? pointer : join(repo, pointer)
}

const UNDER_WAY = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']

export function codeBuild(repo = dirname(CONF)): string {
  const dir = gitDir(repo)
  if (UNDER_WAY.some(f => existsSync(join(dir, f)))) return ''
  const head = read(join(dir, 'HEAD'))
  const ref = /^ref: (.+)$/.exec(head)?.[1]
  if (!ref) return ''
  const common = read(join(dir, 'commondir'))
  const refs = common ? (isAbsolute(common) ? common : join(dir, common)) : dir
  const loose = read(join(dir, ref)) || read(join(refs, ref))
  if (loose) return loose
  const packed = read(join(refs, 'packed-refs'))
  return packed.split('\n').find(l => l.endsWith(` ${ref}`))?.split(' ')[0] ?? ''
}

export function releaseBuild(repo = dirname(CONF), current = join(dirname(repo), '..', 'current')): string {
  if (existsSync(join(repo, '.git'))) return ''
  try {
    return realpathSync(current)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'current link unreadable', err, { path: current })
    return ''
  }
}

export const installBuild = (repo = dirname(CONF)): string => codeBuild(repo) || releaseBuild(repo)

export function buildVersion(repo = dirname(CONF)): string {
  return read(join(repo, 'VERSION'))
}

export function onNewBuild(moved: (from: string, to: string) => void, everyMs = 30_000, build: () => string = installBuild): () => void {
  const from = build()
  if (!from) return () => {}
  const timer = setInterval(() => {
    const to = build()
    if (!to || to === from) return
    clearInterval(timer)
    moved(from, to)
  }, everyMs)
  timer.unref()
  return () => clearInterval(timer)
}
