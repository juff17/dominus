import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import { pullUrl } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'notice-'))

const { engine, fileStore, realClock } = await import('./engine.ts')
const { notice } = await import('./notice.ts')
const { ProposeError } = await import('./types.ts')
type ProposeCx = import('./types.ts').ProposeCx

const who = { session: 's-1', pane: '', tmux: '' }
const PIPE = 'https://gitlab.com/acme/api/-/pipelines/700'
const cx: ProposeCx = {
  exec: async () => {
    throw new Error('a notice calls nothing')
  },
  fetch: async () => {
    throw new Error('a notice fetches nothing')
  },
  history: () => [],
  env: {},
}
const ask = { kind: 'notice', pipelineUrl: PIPE, category: 'setting', job: { name: 'deploy:prod', id: '91', url: 'https://gitlab.com/acme/api/-/jobs/91' }, cause: 'ERROR: AWS_ROLE_ARN is not set', fix: 'Set AWS_ROLE_ARN in Settings › CI/CD › Variables for main' }

const refused = (field: string, message: RegExp) => (e: unknown) => {
  assert.ok(e instanceof ProposeError)
  assert.equal(e.field, field)
  assert.match(e.message, message)
  return true
}

test('a notice holds its pipeline, job, cause and fix, and one about the same job replaces it', async () => {
  const p = await notice.build(ask, who, cx)
  assert.deepEqual(p, {
    kind: 'notice',
    title: 'deploy:prod needs a setting changed',
    key: 'notice:deploy:prod',
    pr: { key: 'gitlab.com/acme/api/pipelines/700', url: PIPE, host: 'gitlab.com', project: 'acme/api', number: 700, forge: 'gitlab', repo: 'api', ref: 'pipeline #700', isPipeline: true },
    category: 'setting',
    job: { name: 'deploy:prod', id: '91', url: 'https://gitlab.com/acme/api/-/jobs/91', stage: '' },
    cause: 'ERROR: AWS_ROLE_ARN is not set',
    fix: 'Set AWS_ROLE_ARN in Settings › CI/CD › Variables for main',
  })
  const released = await notice.build({ ...ask, category: 'released', prUrl: pullUrl(9), pipelineUrl: undefined }, who, cx)
  assert.equal(released.title, 'deploy:prod needs a fix in code already merged')
  assert.equal(released.pr.key, 'github.com/jd/gizmo#9')
})

test('a notice without its category, job, cause or fix, or with a cause too long, is refused', async () => {
  await assert.rejects(notice.build({ ...ask, category: 'flaky' }, who, cx), refused('category', /released, setting/))
  await assert.rejects(notice.build({ ...ask, job: {} }, who, cx), refused('job', /job.name/))
  await assert.rejects(notice.build({ ...ask, job: { name: 'x', url: 'javascript:alert(1)' } }, who, cx), refused('job', /http/))
  await assert.rejects(notice.build({ ...ask, cause: '' }, who, cx), refused('cause', /needs cause/))
  await assert.rejects(notice.build({ ...ask, fix: 'x'.repeat(2001) }, who, cx), refused('fix', /longer than 2000/))
  await assert.rejects(notice.build({ ...ask, pipelineUrl: undefined }, who, cx), refused('prUrl', /prUrl must be/))
})

test('a notice always asks, is never approved, and is dismissed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'approvals-'))
  try {
    const e = engine({
      store: fileStore(dir),
      kind: name => (name === 'notice' ? notice : undefined),
      exec: cx.exec,
      fetch: cx.fetch,
      rules: () => rulesWith(),
      mayRunManual: () => false,
      env: {},
      now: () => 1000,
      clock: s => realClock(s),
    })
    const made = await e.propose(ask, who)
    assert.deepEqual([made.policy, made.started], ['ask', null])
    assert.equal(e.mayAgentApprove(made.p), false)
    assert.deepEqual(await e.approve(made.p.id), { ok: false, message: 'Nothing to approve: dismiss it once you have read it', id: made.p.id })
    assert.equal((await e.dismiss(made.p.id)).ok, true)
    assert.equal(fileStore(dir).load(made.p.id), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
