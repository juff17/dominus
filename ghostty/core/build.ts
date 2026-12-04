// Which commit of this checkout the running code came from, read from .git
// as git keeps it: HEAD names a branch, the branch a commit. The processes
// that run for days (dominusd, the hub, the rails) look again now and then,
// and once it moved (a pull, a merge, a checkout) they start again on the new
// code: dominusd exits and the next client starts it, and the hub and the
// rails exit for ghostty-hub to start them. Edits not committed don't count,
// so working on the code doesn't restart what you're using. '' when there's
// no .git to read, or a branch to follow, and nothing restarts then.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { errCode, logger, warnOnce } from './log.ts'
import { CONF } from './paths.ts'

const log = logger('build')

const read = (path: string): string => {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch (err) {
    // Not there (no checkout, a ref only in packed-refs) is the usual: the
    // caller looks elsewhere, and '' means no build to follow. Anything else
    // turns following off too, so it's said.
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'git file unreadable', err, { path })
    return ''
  }
}

// The git folder: .git itself, or the one a worktree's .git file names.
function gitDir(repo: string): string {
  const dotGit = join(repo, '.git')
  const pointer = /^gitdir: (.+)$/m.exec(read(dotGit))?.[1]
  if (!pointer) return dotGit
  return isAbsolute(pointer) ? pointer : join(repo, pointer)
}

// A rebase, merge or cherry-pick under way leaves the tree half done
// (conflict markers and all), and a detached HEAD is one: restarting onto
// that would only crash. '' then, which nothing restarts on; the build is
// read again once it's over.
const UNDER_WAY = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']

export function codeBuild(repo = dirname(CONF)): string {
  const dir = gitDir(repo)
  if (UNDER_WAY.some(f => existsSync(join(dir, f)))) return ''
  const head = read(join(dir, 'HEAD'))
  const ref = /^ref: (.+)$/.exec(head)?.[1]
  if (!ref) return ''
  // A worktree keeps its branches with the main checkout's.
  const common = read(join(dir, 'commondir'))
  const refs = common ? (isAbsolute(common) ? common : join(dir, common)) : dir
  const loose = read(join(dir, ref)) || read(join(refs, ref))
  if (loose) return loose
  const packed = read(join(refs, 'packed-refs'))
  return packed.split('\n').find(l => l.endsWith(` ${ref}`))?.split(' ')[0] ?? ''
}

// Calls `moved` once, the first time the commit isn't the one this process
// started on. The timer doesn't keep the process alive.
export function onNewBuild(moved: (from: string, to: string) => void, everyMs = 30_000, build: () => string = codeBuild): () => void {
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
