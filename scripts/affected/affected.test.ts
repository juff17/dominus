import assert from 'node:assert/strict'
import { test } from 'node:test'

import { affectedTests, importsOf } from './affected.ts'

const files = new Map([
  ['backend/core/a.ts', "export const a = 1\n"],
  ['backend/core/text.json', '{}'],
  ['backend/core/a.test.ts', "import { a } from './a.ts'\n"],
  ['backend/services/b.ts', "import { a } from '../core/a.ts'\n"],
  ['backend/services/b.test.ts', "import { b } from './b.ts'\nconst lib = await import('./lazy.ts')\n"],
  ['backend/services/lazy.ts', "import { x } from 'node:fs'\n"],
  ['backend/services/alone.test.ts', "import { test } from 'node:test'\n"],
  ['plugins/dominus/hooks/guard.ts', "import { g } from '../lib/guard-lib.ts'\n"],
  ['plugins/dominus/lib/guard-lib.ts', "export const g = 'text.json'\n"],
  ['plugins/dominus/tests/helper.ts', "export const HOOK = join(ROOT, 'hooks/guard.ts')\n"],
  ['plugins/dominus/tests/guard.test.ts', "import { HOOK } from './helper.ts'\n"],
])

test('imports are read from static and dynamic forms, and packages are left out', () => {
  assert.deepEqual(importsOf('backend/services/b.test.ts', files.get('backend/services/b.test.ts')!), ['backend/services/b.ts', 'backend/services/lazy.ts'])
  assert.deepEqual(importsOf('backend/services/lazy.ts', files.get('backend/services/lazy.ts')!), [])
})

test('a change picks every test that reaches it through imports', () => {
  assert.deepEqual(affectedTests(files, ['backend/core/a.ts']), ['backend/core/a.test.ts', 'backend/services/b.test.ts'])
  assert.deepEqual(affectedTests(files, ['backend/services/lazy.ts']), ['backend/services/b.test.ts'])
})

test('a test that runs a file by its path is picked through a helper', () => {
  assert.deepEqual(affectedTests(files, ['plugins/dominus/lib/guard-lib.ts']), ['plugins/dominus/tests/guard.test.ts'])
})

test('a file name in code that is not a test links nothing', () => {
  assert.deepEqual(affectedTests(files, ['backend/core/text.json']), [])
})

test('a changed test is picked itself, and a deleted one is not', () => {
  assert.deepEqual(affectedTests(files, ['backend/services/alone.test.ts', 'backend/gone.test.ts']), ['backend/services/alone.test.ts'])
})
