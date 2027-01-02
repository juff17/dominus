import { spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { REPO } from '../harness.mjs'

const { values } = parseArgs({ options: { seed: { type: 'string' }, times: { type: 'string', default: '1' } } })
const seed = values.seed ?? String(randomInt(1, 2 ** 31))
const { times } = values

console.log(`seed ${seed}`)
const { status, error } = spawnSync(join(REPO, 'test.sh'), ['model'], { env: { ...process.env, DOMINUS_PROPERTY_SEED: seed, DOMINUS_PROPERTY_TIMES: times }, stdio: 'inherit' })
if (error) console.error(`test.sh did not run: ${error.message}`)
else if (status !== 0) console.error(`Repeat it with: npm run model -- --seed=${seed} --times=${times}`)
process.exitCode = status ?? 1
