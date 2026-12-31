import { isAbsolute } from 'node:path'
import { errCode, errorMessage } from '../../core/log.ts'
import type { Context } from '../../server/context.ts'
import { conflict, invalid } from '../../server/http.ts'
import type { Module } from '../../server/module.ts'
import { serving } from '../../server/serve.ts'
import { DATA_API } from './api.ts'
import { FolderTaken } from './export.ts'
import type { Data, Say } from './session.ts'

const SWEEP_MS = 60_000
const CANT_WRITE: ReadonlySet<string> = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'EEXIST', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE'])
const LOOK_FOR_BACKUP_MS = 60 * 60_000
const serve = serving(DATA_API)

export function openDataModule(ctx: Context, data: Data, say: Say): Module {
  data.tell((title, message) => {
    try {
      say(title, message)
    } catch (err) {
      ctx.log.error('data note not written', { title, err })
    }
  })
  return {
    routes: [
      serve('GET /v1/data', ({ answer }) => answer(200, data.facts())),

      serve('POST /v1/data/check', ({ answer }) => answer(200, data.check())),

      serve('POST /v1/data/export', ({ body: { folder }, answer }) => {
        if (!isAbsolute(folder)) throw invalid('folder', 'folder is a path from the root')
        if (!data.facts().isInDatabase) throw conflict('in-files', 'Dominus still saves to files, so there is nothing to export')
        try {
          return answer(200, { files: data.exportTo(folder) })
        } catch (err) {
          if (err instanceof FolderTaken) throw conflict('folder-taken', `${folder} is not empty. Name a new folder`)
          if (CANT_WRITE.has(String(errCode(err)))) throw invalid('folder', `${folder} can’t be written: ${errorMessage(err)}`)
          throw err
        }
      }),

      serve('POST /v1/data/differences', ({ body: { keep }, answer }) => {
        const n = data.settle(keep)
        ctx.publish()
        return answer(200, { n })
      }),
    ],
    jobs: [
      { name: 'take in late files', everyMs: SWEEP_MS, firstMs: 1000, run: data.sweep },
      { name: 'back up data', everyMs: LOOK_FOR_BACKUP_MS, firstMs: 5 * 60_000, run: data.backUp },
    ],
    resources: [],
    on: [],
  }
}
