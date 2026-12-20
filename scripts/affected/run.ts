import { changedFiles, trackedFiles } from '../files.ts'
import { affectedTests } from './affected.ts'

const SUITES = /^(backend|install|desktop\/src|scripts|plugins\/dominus)\//

const given = process.argv.slice(2)
const tests = affectedTests(trackedFiles(), given.length > 0 ? given : changedFiles()).filter(p => SUITES.test(p))
process.stdout.write(tests.map(p => `${p}\n`).join(''))
