import { join } from 'node:path'
import { gitFoldersOf } from '../../../agents/main-checkout.ts'
import { readTextFile } from '../../../core/json.ts'
import { logger, onceLogger } from '../../../core/log.ts'
import { fileVersion } from '../../../core/versions.ts'

const log = onceLogger(logger('watch'))

const REMOTE = 'refs/remotes/origin'
const pointsTo = (file: string): string | undefined => /^ref: (.+)$/m.exec(readTextFile(file, log) ?? '')?.[1]?.trim()

export function gitStamps(cwd: string): string {
  const at = gitFoldersOf(cwd)
  if (!at) return ''
  const head = pointsTo(join(at.dir, 'HEAD'))
  const main = pointsTo(join(at.common, REMOTE, 'HEAD'))?.slice(`${REMOTE}/`.length)
  const shared = ['config', 'info/exclude', 'packed-refs', 'reftable/tables.list', `${REMOTE}/HEAD`, ...(head ? [head] : []), ...(main ? [main] : ['main', 'master']).flatMap(name => [`refs/heads/${name}`, `${REMOTE}/${name}`])]
  return [...['HEAD', 'index', 'config.worktree', 'reftable/tables.list'].map(f => join(at.dir, f)), ...shared.map(f => join(at.common, f))].map(fileVersion).join('\n')
}
