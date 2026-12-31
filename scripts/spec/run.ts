import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from '../../backend/core/json.ts'
import { APIS } from '../../backend/services/apis.ts'
import { ROOT } from '../files.ts'
import { withApis } from './spec.ts'

const file = join(ROOT, 'docs/api/openapi.yaml')
const was = readFileSync(file, 'utf8')
const now = withApis(was, APIS)
if (was !== now && process.argv.includes('--check')) {
  console.error('docs/api/openapi.yaml doesn’t match the endpoints in backend/services. Run npm run spec and commit the file.')
  process.exitCode = 1
} else if (was !== now) writeAtomic(file, now, 0o644)
