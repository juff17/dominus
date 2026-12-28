import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { changedFiles, ROOT, trackedPaths } from '../files.ts'
import { DOC, problems, rulesFor, rulesIn, show } from './constraints.ts'

const args = process.argv.slice(2)
const rules = rulesIn(readFileSync(join(ROOT, DOC), 'utf8'))

if (args.includes('--check')) {
  const bad = problems(rules, trackedPaths(), path => readFileSync(join(ROOT, path), 'utf8'))
  for (const line of bad) console.error(process.env.GITHUB_ACTIONS === 'true' ? `::error::${line}` : line)
  if (bad.length > 0) process.exit(1)
  console.log(`constraints: ok, ${rules.length} rules`)
} else {
  const paths = args.length > 0 ? args.map(p => p.replace(/^\.\//, '')) : changedFiles()
  const found = rulesFor(rules, paths)
  for (const line of show(found)) console.log(line)
  if (found.length === 0) console.log(`No rule in ${DOC} covers ${paths.length > 0 ? paths.join(', ') : 'this branch, which changes nothing yet'}.`)
}
