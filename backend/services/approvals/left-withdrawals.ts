import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import * as z from 'zod'
import { readJson } from '../../core/json.ts'
import { type Logger, errCode, warnOnce } from '../../core/log.ts'
import { withdrawalsDir } from '../../core/paths.ts'
import { WATCHED_API } from './watched-api.ts'
import type { Watched } from './watched.ts'

const Left = z.object({ at: z.number(), withdrawal: WATCHED_API['POST /v1/watched/withdraw'].body })

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder).filter(n => n.endsWith('.json'))
  } catch (err) {
    if (errCode(err) === 'ENOENT') return []
    throw err
  }
}

export function takeWithdrawals(store: Pick<Watched, 'withdraw'>, log: Logger, folder = withdrawalsDir()): string[] {
  return namesIn(folder).flatMap(name => {
    const path = join(folder, name)
    const r = readJson(path)
    const left = Left.safeParse(r.found ? r.value : undefined)
    if (!left.success) {
      if (r.found || !r.missing) warnOnce(log, 'withdrawal unreadable', r.found ? left.error : r.err, { path })
      return []
    }
    const { at, withdrawal } = left.data
    const gone = store.withdraw(withdrawal, at)
    rmSync(path, { force: true })
    log.info('withdrawal taken in', { what: withdrawal.what, gone: gone.length })
    return gone
  })
}
