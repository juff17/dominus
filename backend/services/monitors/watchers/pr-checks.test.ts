import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROJECT } from '../../../../tests/fixtures/names.ts'
import { emitter } from '../../../agents/watching/shared.ts'
import { GH_SHA, box, capture } from './fixtures/box.ts'
import { reportChecks } from './pr-checks.ts'
import { LOG, PrGitHub } from './pr-forge.ts'

test('a canceled check that the workflow’s next run replaced is not counted, before a merge or after it', async t => {
  const b = box('pr-checks')
  const restore = b.apply()
  t.after(() => {
    restore()
    b.cleanup()
  })
  const at = `repos/jd/gizmo/commits/${GH_SHA}`
  const gh = new PrGitHub('github.com', PROJECT, LOG)
  const said = async (...runs: [number, string, string][]): Promise<string[]> => {
    b.routes({
      [`${at}/check-runs`]: { check_runs: runs.map(([id, name, conclusion]) => ({ id, name, status: 'completed', conclusion })) },
      [`${at}/status`]: { total_count: 0, statuses: [] },
      [`repos/jd/gizmo/actions/runs?head_sha=${GH_SHA}&per_page=100`]: { workflow_runs: [] },
    })
    const { checks } = await gh.mergeRun(GH_SHA)
    assert.deepEqual(await gh.checks(GH_SHA), checks)
    const told = capture()
    reportChecks({ sha: GH_SHA, checks, isFresh: true }, { events: new Set() }, 30, { emit: emitter(LOG, told.write), quiet: () => {} })
    return told.lines.map(l => l.split(' | ')[0])
  }
  const old: [number, string, string][] = [[1, 'unit', 'cancelled'], [2, 'e2e', 'cancelled']]
  assert.deepEqual(await said(...old, [3, 'unit', 'success'], [4, 'e2e', 'success']), ['[pipeline] passed for a1b2c3d4, 0 of 2 checks failed'])
  assert.deepEqual(await said([3, 'unit', 'cancelled'], [1, 'unit', 'success']), ['[pipeline] canceled for a1b2c3d4, 1 of 2 checks canceled: unit'])
  assert.deepEqual(await said(...old, [3, 'unit', 'success']), ['[pipeline] canceled for a1b2c3d4, 1 of 2 checks canceled: e2e'])
})
