import { readFileSync, writeFileSync } from 'node:fs'

import { SHAPE, fold, problems } from './changelog.ts'
import { changeFiles, changelogPath } from './files.ts'

const [version, day] = process.argv.slice(2)
if (!version || !day) {
  console.error('usage: run.ts <version> <yyyy-mm-dd>')
  process.exit(2)
}

const changelog = readFileSync(changelogPath, 'utf8')
const files = changeFiles()
const wrong = problems(changelog, files)
if (files.size === 0) wrong.push('changelog.d/ is empty: say what this release changes')
if (wrong.length > 0) {
  for (const line of wrong) console.error(line)
  console.error(`\nEach file in changelog.d/: ${SHAPE}`)
  process.exit(1)
}
writeFileSync(changelogPath, fold(changelog, files, version, day))
