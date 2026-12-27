import assert from 'node:assert/strict'
import { test } from 'node:test'

import { failedJobs, failedTests, report } from './flakes.ts'

const at = (line: string): string => `2026-12-26T10:00:00.1234567Z ${line}`

test('the failing tests are read from the end of a job’s log, through its timestamps and colors', () => {
  const log = ['✖ not this one', 'FAILED: api', '  ✖ the board loads (tests/e2e/api.test.mjs)', '  ✖ \u001b[31mtodos: add\u001b[39m (tests/e2e/api.test.mjs)', '##[error]Process completed with exit code 1.', '  ✖ nor this one'].map(at).join('\n')
  assert.deepEqual(failedTests(log), ['the board loads (tests/e2e/api.test.mjs)', 'todos: add (tests/e2e/api.test.mjs)'])
  assert.deepEqual(failedTests(at('The runner was lost')), [])
})

test('ci-ok fails with every other job, so it is never a flake of its own', () => {
  const jobs = [{ id: 1, name: 'api (26)', conclusion: 'failure' }, { id: 2, name: 'unit (26)', conclusion: 'success' }, { id: 3, name: 'ci-ok', conclusion: 'failure' }, { id: 4, name: 'mods', conclusion: null }]
  assert.deepEqual(failedJobs(jobs).map(j => j.id), [1])
})

test('names from a log stay inside code, so none can ping someone or add a link', () => {
  const run = { html_url: 'https://github.com/o/r/actions/runs/1', head_sha: 'a'.repeat(40), head_branch: 'b`@you' }
  const said = report(run, [{ attempt: 1, job: 'api (26)', tests: ['x` @someone [a](https://b)'] }, { attempt: 2, job: 'mods', tests: [] }])
  assert.match(said, /^ {2}- `x {2}@someone \[a\]\(https:\/\/b\)`$/m)
  assert.match(said, /on `b @you`/)
  assert.match(said, /^- `mods`, attempt 2: its log names no test$/m)
})
