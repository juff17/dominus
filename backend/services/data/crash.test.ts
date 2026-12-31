import type { Kind } from './kinds.ts'
import type { Places } from './places.ts'

export type Work = 'import' | 'write back' | 'restore' | 'start'
type Asked = { do: Work; at: Places; kinds: Kind[]; dieAt?: number }

if (process.env.DATA_CRASH) {
  const { importFiles } = await import('./import.ts')
  const { restoreBackup, writeBackToFiles } = await import('./moving.ts')
  const { openData } = await import('./open.ts')
  const { quiet } = await import('./old-state.test.ts')
  const asked = JSON.parse(process.env.DATA_CRASH) as Asked
  let n = 0
  const step = (name: string): void => {
    process.stdout.write(`${name}\n`)
    if (++n === asked.dieAt) process.kill(process.pid, 'SIGKILL')
  }
  const { log } = quiet()
  if (asked.do === 'import') importFiles({ at: asked.at, kinds: asked.kinds, log, step })
  else if (asked.do === 'restore') await restoreBackup(undefined, { at: asked.at, kinds: asked.kinds, log, step })
  else if (asked.do === 'start') await openData({ at: asked.at, kinds: asked.kinds, log, step })
  else writeBackToFiles({ at: asked.at, kinds: asked.kinds, log, step })
}
