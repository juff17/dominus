import { spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { ROOT } from '../files.ts'

const { values } = parseArgs({ options: { seed: { type: 'string' }, times: { type: 'string', default: '50' } } })
const seed = values.seed ?? String(randomInt(1, 2 ** 31))
const { times } = values
const env = { ...process.env, DOMINUS_PROPERTY_SEED: seed, DOMINUS_PROPERTY_TIMES: times }

console.log(`seed ${seed}, ${times} times the inputs of a normal run`)
const { status, error } = spawnSync(join(ROOT, 'test.sh'), ['property'], { env, stdio: 'inherit', timeout: 2 * 60 * 60_000 })
if (error) console.error(`test.sh did not run: ${error.message}`)
else if (status !== 0) console.error(`Repeat it with: npm run property -- --seed=${seed} --times=${times}`)
process.exit(status ?? 1)
