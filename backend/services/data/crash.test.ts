import type { Kind } from './kinds.ts'
import type { Places } from './places.ts'

type Asked = { do: 'import' | 'write back'; at: Places; kinds: Kind[]; dieAt?: number }

if (process.env.DATA_CRASH) {
  const { importFiles } = await import('./import.ts')
  const { writeBackToFiles } = await import('./moving.ts')
  const { quiet } = await import('./old-state.test.ts')
  const asked = JSON.parse(process.env.DATA_CRASH) as Asked
  let n = 0
  const step = (name: string): void => {
    process.stdout.write(`${name}\n`)
    if (++n === asked.dieAt) process.kill(process.pid, 'SIGKILL')
  }
  const { log } = quiet()
  if (asked.do === 'import') importFiles({ at: asked.at, kinds: asked.kinds, log, step })
  else writeBackToFiles({ at: asked.at, kinds: asked.kinds, log, step })
}
