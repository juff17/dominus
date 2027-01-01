import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { CoderId } from '../../agents/coders/coder.ts'
import { ForgeId } from '../../core/forge.ts'
import { load } from '../../settings/settings.ts'
import { GITLAB_HOST, PROJECT, TEAM_PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import type { Pr } from '../../clients/forge/prs.ts'
import { monitors } from './model.ts'
import type { MonitorsWorld } from './monitors-world.ts'

for (const coder of ['claude', 'antigravity'] as const) {
  test(`a PR’s and a pipeline’s monitor start in ${coder} when Settings names it`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'monitor-coder-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const started: CoderId[] = []
    const w: Partial<MonitorsWorld> = {
      start: async plan => (started.push(plan.coder), { err: '', ran: true, out: '', name: plan.name, jobId: 'job1' }),
      settings: () => ({ ...load(join(dir, 'none.json')), 'general.coder': coder }),
      plugin: () => true,
      known: () => [],
      home: dir,
      now: Date.now,
      cacheFile: join(dir, 'cache.json'),
      attachedFile: join(dir, 'attached.json'),
      reviewAgentsFile: join(dir, 'review-agents.json'),
    }
    const m = monitors(w as MonitorsWorld, () => [], () => [])
    m.data.checkouts = new Map([[`github.com/${PROJECT}`, dir]])
    const pr = { forge: ForgeId.Gh, host: 'github.com', repo: PROJECT, number: 7, url: pullUrl(7) } as Pr
    assert.equal((await m.startPrs([pr], { watch: { pipeline: true, comments: true, rebase: true, ping: true }, until: 'merged', model: 'default', effort: 'default', brief: '' })).isOk, true)
    assert.equal((await m.watchPipe(`https://${GITLAB_HOST}/${TEAM_PROJECT}/-/pipelines/4512`)).isOk, true)
    assert.deepEqual(started, [coder, coder])
  })
}
