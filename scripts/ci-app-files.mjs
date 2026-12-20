import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const ROOT = process.env.APP_ROOT ?? join(import.meta.dirname, '..')
const CODE = /\.(ts|tsx|mjs)$/
const TEST = /\.test\.[^.]+$/

const importsOf = file => [...readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)].map(m => resolve(dirname(file), m[1]))

const seen = new Set(
  readdirSync(join(ROOT, 'desktop/src'), { recursive: true, encoding: 'utf8' })
    .map(f => join(ROOT, 'desktop/src', f))
    .filter(f => CODE.test(f) && !TEST.test(f)),
)
for (const file of seen) {
  if (!CODE.test(file)) continue
  for (const target of importsOf(file)) if (existsSync(target) && statSync(target).isFile()) seen.add(target)
}

const outside = [...seen].map(f => relative(ROOT, f)).filter(f => !f.startsWith('desktop/'))
process.stdout.write(outside.sort().map(f => `${f}\n`).join(''))
