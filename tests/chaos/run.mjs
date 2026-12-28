import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { REPO } from '../harness.mjs'
import { CASES, repeatOf } from './cases.mjs'

const [name = '', ...rest] = process.argv.slice(2)

function main() {
  if (rest.length || (name && !CASES.some(c => c.name === name))) {
    console.error(`Name one case, or none to run them all:\n${CASES.map(c => `  ${c.name}: ${c.says}`).join('\n')}`)
    return 2
  }
  const { status, error } = spawnSync(join(REPO, 'test.sh'), ['chaos'], { env: { ...process.env, DOMINUS_CHAOS_CASE: name }, stdio: 'inherit' })
  if (error) console.error(`test.sh did not run: ${error.message}`)
  else if (status !== 0) console.error(`Run one case again with: ${repeatOf(name || '<the name before the colon>')}`)
  return status ?? 1
}

process.exitCode = main()
