import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { writeAtomic } from '../../backend/core/json.ts'
import { APIS } from '../../backend/daemon/apis.ts'
import { ROOT } from '../files.ts'
import { type Head, specOf, yamlOf } from './spec.ts'

const file = join(ROOT, 'docs/api/openapi.yaml')
const was = readFileSync(file, 'utf8')
const now = yamlOf(specOf(parse(readFileSync(join(ROOT, 'docs/api/head.yaml'), 'utf8')) as Head, APIS))
if (was !== now && process.argv.includes('--check')) {
  console.error('docs/api/openapi.yaml doesn’t match docs/api/head.yaml and the endpoints in backend. Run npm run spec and commit the file.')
  process.exitCode = 1
} else if (was !== now) writeAtomic(file, now, 0o644)
