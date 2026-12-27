import contract from '../../../plugins/dominus/lib/contract.json' with { type: 'json' }
import { dir, file } from '../../../plugins/dominus/lib/ts/contract.ts'
import { logDir } from '../../../plugins/dominus/lib/ts/log.ts'
import { pick } from './pick.mjs'

console.log(JSON.stringify({ dirs: pick(contract.dirs, dir), files: pick(contract.files, file), users: { logs: logDir() } }))
