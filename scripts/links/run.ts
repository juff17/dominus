import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { brokenLinks } from './links.ts'

const root = join(import.meta.dirname, '..', '..')
const tracked = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: root, encoding: 'utf8', timeout: 60_000 }).split('\0').filter(Boolean)
const files = new Map(tracked.filter(f => existsSync(join(root, f))).map(f => [f, readFileSync(join(root, f), 'utf8')]))
const broken = brokenLinks(files, path => path === '' || existsSync(join(root, path)))
const annotate = process.env.GITHUB_ACTIONS === 'true'

for (const line of broken) console.error(annotate ? `::error::${line}` : line)
if (broken.length > 0) {
  console.error(`${broken.length} broken local links in Markdown. Fix the path, or link the file where it lives now.`)
  process.exit(1)
}
console.log(`links: ok, ${files.size} Markdown files`)
