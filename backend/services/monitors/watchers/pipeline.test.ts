import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'

import { Usage } from '../../../agents/watching/args.ts'
import { type Box, box, capture } from './fixtures/box.ts'
import { localDesk } from './fixtures/desk.ts'
import { GitHub } from './forge.ts'
import { LOG, SetupError, basePath, isPipelineTarget, parseTarget, sessionState } from './pipeline.ts'
import { main } from './watch-cli.ts'
import { takeLock } from '../../../agents/watching/shared.ts'

const SHA = 'c0ffee0011223344556677889900aabbccddeeff'
const GH_URL = 'https://github.com/o/app/actions/runs/7001'
const GH_RUN = 'repos/o/app/actions/runs/7001'
const GH_JOB = 'https://github.com/o/app/actions/runs/7001/job'
const GL_URL = 'https://gitlab.com/grp/app/-/pipelines/900'
const GL = 'projects/grp%2Fapp'
const GL_JOB = 'https://gitlab.com/grp/app/-/jobs'

const ghJob = (id: number, name: string, status: string, conclusion: string | null = null, started: string | null = null, completed: string | null = null) => ({
  id,
  name,
  status,
  conclusion,
  html_url: `${GH_JOB}/${id}`,
  started_at: started,
  completed_at: completed,
})
function ghRoutes(status = 'in_progress', conclusion: string | null = null, jobs?: unknown[]): Record<string, unknown> {
  return {
    [GH_RUN]: { id: 7001, name: 'CI', html_url: GH_URL, head_branch: 'main', head_sha: SHA, status, conclusion },
    [`${GH_RUN}/jobs?filter=latest`]: {
      jobs: jobs ?? [
        ghJob(1, 'lint', 'completed', 'success', '2026-11-09T10:00:00Z', '2026-11-09T10:02:00Z'),
        ghJob(2, 'unit', 'completed', 'failure', '2026-11-09T10:00:00Z', '2026-11-09T10:06:00Z'),
        ghJob(3, 'e2e', 'in_progress', null, '2026-11-09T10:00:30Z'),
        ghJob(4, 'deploy-staging', 'waiting'),
      ],
    },
    'repos/o/app/actions/runs?branch=main&per_page=20': { workflow_runs: [{ id: 7001 }] },
  }
}
const glJob = (id: number, name: string, stage: string, status: string, started: string | null = null, finished: string | null = null, allowFailure = false) => ({
  id,
  name,
  stage,
  status,
  allow_failure: allowFailure,
  web_url: `${GL_JOB}/${id}`,
  started_at: started,
  finished_at: finished,
})
function glRoutes(status = 'running', jobs?: unknown[], latest: number | null = 900): Record<string, unknown> {
  return {
    [`${GL}/pipelines/900`]: { id: 900, status, ref: 'main', sha: SHA, web_url: GL_URL },
    [`${GL}/pipelines/900/jobs`]: jobs ?? [glJob(11, 'compile', 'build', 'success', '2026-11-09T10:00:00Z', '2026-11-09T10:04:00Z'), glJob(12, 'unit', 'test', 'running', '2026-11-09T10:04:10Z'), glJob(13, 'deploy:prod', 'deploy', 'created')],
    [`${GL}/pipelines/900/bridges`]: [],
    [`${GL}/pipelines?ref=main&order_by=id&sort=desc&per_page=1`]: [{ id: latest }],
    [`${GL}/merge_requests?state=opened&source_branch=main&per_page=2`]: [],
  }
}

let b: Box
let restore: () => void
beforeEach(() => {
  b = box('pipeline')
  restore = b.apply({ GITHUB_TOKEN: 'dummy', GITLAB_TOKEN: 'dummy', CLAUDE_CODE_SESSION_ID: 'claude-1', TMUX_PANE: '%3' })
})
afterEach(() => {
  restore()
  b.cleanup()
})

describe('the target', () => {
  const parsed = (text: string, kind?: 'github' | 'gitlab') => {
    const [forge, pid, ref] = parseTarget(text, kind)
    return [forge instanceof GitHub ? 'GitHub' : 'GitLab', forge.host, forge.project, pid, ref]
  }
  test('pipeline URLs and host/project@ref', () => {
    assert.deepEqual(parsed(GH_URL), ['GitHub', 'github.com', 'o/app', 7001, null])
    assert.deepEqual(parsed(`${GH_URL}/attempts/2`), ['GitHub', 'github.com', 'o/app', 7001, null])
    assert.deepEqual(parsed('https://gitlab.internal:8443/a/b/c/-/pipelines/12/builds'), ['GitLab', 'gitlab.internal:8443', 'a/b/c', 12, null])
    assert.deepEqual(parsed('gitlab.com/grp/sub/app@main'), ['GitLab', 'gitlab.com', 'grp/sub/app', null, 'main'])
    assert.deepEqual(parsed('github.com/o/app@feature/x'), ['GitHub', 'github.com', 'o/app', null, 'feature/x'])
    assert.deepEqual(parsed('https://gitlab.com/grp/app@v1.2.0'), ['GitLab', 'gitlab.com', 'grp/app', null, 'v1.2.0'])
    assert.equal(parsed('git.acme.io/team/app@main', 'gitlab')[0], 'GitLab')
  })
  test('the one watcher takes a PR link as a babysit and anything else as a pipeline', () => {
    for (const argv of [[GH_URL], ['--session', 's1', 'gitlab.com/grp/app@main'], ['-C', '/p', '--until', 'fails', GL_URL]]) assert.equal(isPipelineTarget(argv), true, String(argv))
    for (const argv of [['https://github.com/o/app/pull/4', '-C', '/p'], ['--session', 's1', 'https://gitlab.com/grp/app/-/merge_requests/9'], ['--once']]) assert.equal(isPipelineTarget(argv), false, String(argv))
  })
  test('what it can’t read is a setup error', () => {
    assert.throws(() => parseTarget('git.acme.io/team/app@main'), /can't tell whether git\.acme\.io is GitHub or GitLab/)
    for (const text of ['', 'main', 'https://github.com/o/app', 'github.com/app@main', 'gitlab.com/grp/app@', 'https://gitlab.com/grp/app/-/jobs/5', 'github.com/o/app@main extra words', 'https://github.com/o/app/pull/4']) {
      assert.throws(() => parseTarget(text), (e: unknown) => e instanceof SetupError, text)
    }
  })
})

async function once(...argv: string[]): Promise<[number, string[]]> {
  const c = capture()
  const code = await main([...argv, '--once'], { write: c.write, sleep: async () => {}, desk: localDesk() })
  return [code, c.lines]
}

describe('--once against a fake gh and glab', () => {
  test('a GitHub run with a failure and a deployment waiting, in two calls and no notes', async () => {
    b.routes(ghRoutes())
    const tail = '| lint ✓ · unit ✗ · e2e ⏳ · deploy-staging ⏸'
    assert.deepEqual(await once(GH_URL), [
      0,
      [
        `[watch] attached ${GH_URL} "CI" on main at c0ffee00, in progress, until it finishes, polling every 30s ${tail}`,
        `[failed] unit id=2 ${GH_JOB}/2 ${tail}`,
        `[manual] deploy-staging is waiting for a deployment approval id=4 ${GH_JOB}/4 ${tail}`,
      ],
    ])
    assert.deepEqual(b.paths(), [
      ['gh', 'GET', GH_RUN],
      ['gh', 'GET', `${GH_RUN}/jobs?filter=latest&per_page=100&page=1`],
    ])
    assert.equal(existsSync(join(b.root, 'state', 'dominus', 'notes')), false)
  })

  test('a GitLab pipeline by ref with a manual job, and a finished one', async () => {
    b.routes(glRoutes('manual', [glJob(11, 'compile', 'build', 'success', '2026-11-09T10:00:00Z', '2026-11-09T10:04:00Z'), glJob(13, 'deploy:prod', 'deploy', 'manual'), glJob(14, 'stop:review', 'cleanup', 'manual', null, null, true)]))
    const tail = '| build ✓ · deploy ⏸ · cleanup ⏸'
    assert.deepEqual(await once('gitlab.com/grp/app@main'), [
      0,
      [
        `[watch] attached ${GL_URL} "pipeline 900" on main at c0ffee00, manual, until it finishes, polling every 30s ${tail}`,
        `[manual] deploy:prod (stage deploy) is waiting for someone to run it id=13 ${GL_JOB}/13 ${tail}`,
        `[manual] stop:review (stage cleanup) (optional) is waiting for someone to run it id=14 ${GL_JOB}/14 ${tail}`,
      ],
    ])
    b.routes(
      glRoutes('failed', [
        glJob(11, 'compile', 'build', 'success', '2026-11-09T10:00:00Z', '2026-11-09T10:04:00Z'),
        glJob(12, 'unit', 'test', 'failed', '2026-11-09T10:04:10Z', '2026-11-09T10:21:00Z'),
        glJob(15, 'lint', 'test', 'failed', '2026-11-09T10:04:10Z', '2026-11-09T10:05:00Z', true),
      ]),
    )
    const [code, lines] = await once(GL_URL)
    const done = '| build ✓ · test ✗'
    assert.equal(code, 0)
    assert.deepEqual(lines.slice(1), [
      `[failed] unit (stage test) id=12 ${GL_JOB}/12 ${done}`,
      `[failed] lint (stage test) (allowed to fail) id=15 ${GL_JOB}/15 ${done}`,
      `[pipeline] failed "pipeline 900" on main at c0ffee00 in 21m, 1 of 2 jobs failed: unit (stage test) ${GL_URL} ${done}`,
    ])
  })

  test('setup problems and a refused token end with one line and exit 2', async () => {
    b.routes({ ...glRoutes('running', undefined, null), [`${GL}/pipelines?ref=gone&order_by=id&sort=desc&per_page=1`]: [] })
    for (const [target, want] of [
      ['github.com/o/app', '[setup] not a PR or pipeline URL, or host/project@ref: github.com/o/app'],
      ['gitlab.com/grp/app@gone', '[setup] no pipeline on gone in gitlab.com/grp/app'],
      ['https://gitlab.com/grp/app/-/pipelines/404', '[setup] cannot read the pipeline on gitlab.com through glab: HTTP 404'],
    ]) {
      const [code, lines] = await once(target)
      assert.equal(code, 2)
      assert.equal(lines.length, 1, String(lines))
      assert.ok(lines[0].startsWith(want), lines[0])
    }
    b.routes({ [GH_RUN]: { _exit: 1, _stderr: 'HTTP 401: Bad credentials (https://api.github.com/...)' } })
    assert.deepEqual(await once(GH_URL), [
      2,
      [
        "[auth] gh isn’t logged in to github.com, or its token lacks a permission this needs. Run `gh auth login --hostname github.com` in a terminal or press Log in in Settings › GitHub (the README’s Tokens section lists the permissions), then try again (HTTP 401: Bad credentials (https://api.github.com/...))",
      ],
    ])
  })

  test('the session is required unless --once, outside a Claude session', async () => {
    const r = b.apply({ CLAUDE_CODE_SESSION_ID: undefined })
    try {
      await assert.rejects(main([GH_URL], { write: () => {} }), (e: unknown) => e instanceof Usage && e.text.includes('--session is required unless --once'))
    } finally {
      r()
    }
    await assert.rejects(main([GH_URL, '--interval', '2'], { write: () => {} }), (e: unknown) => e instanceof Usage && e.text.includes('--interval must be at least 5 seconds'))
  })
})

class Stop extends Error {}

type Poll = Record<string, unknown> | (() => Record<string, unknown>)
const routesOf = (p: Poll): Record<string, unknown> => (typeof p === 'function' ? p() : p)

async function watch(target: string, polls: readonly Poll[], argv: string[] = []): Promise<[number | 'killed', string[]]> {
  const left = [...polls]
  b.routes(routesOf(left.shift() ?? {}))
  const c = capture()
  const sleep = async () => {
    const next = left.shift()
    if (!next) throw new Stop()
    b.routes(routesOf(next))
  }
  try {
    return [await main([target, '--session', 's1', ...argv], { write: c.write, sleep, desk: localDesk() }), c.lines]
  } catch (err) {
    if (err instanceof Stop) return ['killed', c.lines]
    throw err
  }
}

const times = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x)

function notes(): Record<string, unknown>[] {
  const dir = join(b.root, 'state', 'dominus', 'notes')
  return existsSync(dir)
    ? readdirSync(dir)
        .filter(f => f.endsWith('.json'))
        .sort()
        .map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>)
    : []
}

describe('a watch over several polls', () => {
  const gl = (status: string, ...jobs: unknown[]) => glRoutes(status, jobs)

  test('a GitLab pipeline from start to finish, and a re-arm repeats nothing', async () => {
    const buildRun = glJob(11, 'compile', 'build', 'running', '2026-11-09T10:00:00Z')
    const buildOk = glJob(11, 'compile', 'build', 'success', '2026-11-09T10:00:00Z', '2026-11-09T10:04:00Z')
    const testWait = glJob(12, 'unit', 'test', 'created')
    const testRun = glJob(12, 'unit', 'test', 'running', '2026-11-09T10:04:10Z')
    const testOk = glJob(12, 'unit', 'test', 'success', '2026-11-09T10:04:10Z', '2026-11-09T10:10:00Z')
    const deployWait = glJob(13, 'deploy:prod', 'deploy', 'created')
    const deployManual = glJob(13, 'deploy:prod', 'deploy', 'manual')
    const deployOk = glJob(13, 'deploy:prod', 'deploy', 'success', '2026-11-09T10:30:00Z', '2026-11-09T10:33:00Z')

    let [code, lines] = await watch(GL_URL, [gl('running', buildRun, testWait, deployWait), gl('running', buildOk, testRun, deployWait), gl('manual', buildOk, testOk, deployManual)])
    assert.equal(code, 'killed')
    assert.deepEqual(
      lines.map(l => l.split(' | ')[0]),
      [
        `[watch] attached ${GL_URL} "pipeline 900" on main at c0ffee00, running, until it finishes, polling every 30s`,
        '[stage] build passed',
        '[stage] test started',
        '[stage] test passed',
        `[manual] deploy:prod (stage deploy) is waiting for someone to run it id=13 ${GL_JOB}/13`,
      ],
    )
    assert.equal(lines[1], '[stage] build passed | build ✓ (compile) · test ⏳ · deploy')
    assert.deepEqual(notes().map(n => [n.title, n.message, n.session, n.pane]), [['app main', 'deploy:prod is waiting for someone to run it', 'claude-1', '%3']])
    ;[code, lines] = await watch(GL_URL, [gl('manual', buildOk, testOk, deployManual), gl('success', buildOk, testOk, deployOk)])
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map(l => l.split(' | ')[0]),
      [`[watch] resumed ${GL_URL} "pipeline 900" on main at c0ffee00, manual, until it finishes, polling every 30s`, `[pipeline] passed "pipeline 900" on main at c0ffee00 in 33m ${GL_URL}`],
    )
    assert.deepEqual(notes().map(n => n.message), ['deploy:prod is waiting for someone to run it', 'Pipeline passed'])
    ;[code, lines] = await watch(GL_URL, [gl('success', buildOk, testOk, deployOk)])
    assert.deepEqual([code, lines.map(l => l.split(' ').slice(0, 2))], [0, [['[watch]', 'resumed']]])
  })

  test('a GitHub run with a job failing mid watch', async () => {
    const start = ghRoutes('in_progress', null, [ghJob(1, 'Build / compile', 'in_progress', null, '2026-11-09T10:00:00Z'), ghJob(2, 'Test / unit', 'queued')])
    const jobs = [ghJob(1, 'Build / compile', 'completed', 'success', '2026-11-09T10:00:00Z', '2026-11-09T10:03:00Z'), ghJob(2, 'Test / unit', 'completed', 'failure', '2026-11-09T10:03:00Z', '2026-11-09T10:08:00Z')]
    const [code, lines] = await watch(GH_URL, [start, ghRoutes('in_progress', null, jobs), ghRoutes('completed', 'failure', jobs)])
    assert.equal(code, 0)
    assert.deepEqual(lines.slice(1), [
      '[stage] Build passed | Build ✓ (compile) · Test ✗',
      '[stage] Test started | Build ✓ · Test ✗ (unit)',
      '[stage] Test failed | Build ✓ · Test ✗ (unit)',
      `[failed] Test / unit id=2 ${GH_JOB}/2 | Build ✓ · Test ✗`,
      `[pipeline] failed "CI" on main at c0ffee00 in 8m, 1 of 2 jobs failed: Test / unit ${GH_URL} | Build ✓ · Test ✗`,
    ])
    assert.deepEqual(
      notes().map(n => [n.message, n.detail, n.url]),
      [['Pipeline failed', 'failed "CI" on main at c0ffee00 in 8m, 1 of 2 jobs failed: Test / unit', GH_URL]],
    )
  })

  test('a GitHub job still queued is not started, even with started_at set, because GitHub sets started_at on queued jobs', async () => {
    const queued = ghRoutes('queued', null, [ghJob(1, 'unit', 'queued')])
    const stamped = ghRoutes('queued', null, [ghJob(1, 'unit', 'queued', null, '2026-11-09T10:00:00Z')])
    const [code, lines] = await watch(GH_URL, [queued, stamped, stamped])
    assert.equal(code, 'killed')
    assert.deepEqual(lines.filter(l => l.startsWith('[stage]')), [], 'A queued GitHub job with started_at set was counted as started. GitHub sets started_at on queued jobs, so go by the job’s status.')
  })

  test('--until fails stops at the first blocking failure and stays stopped', async () => {
    const flaky = glJob(15, 'lint', 'test', 'failed', '2026-11-09T10:00:00Z', '2026-11-09T10:01:00Z', true)
    const unitRun = glJob(12, 'unit', 'test', 'running', '2026-11-09T10:00:00Z')
    const unitBad = glJob(12, 'unit', 'test', 'failed', '2026-11-09T10:00:00Z', '2026-11-09T10:05:00Z')
    const e2e = glJob(16, 'e2e', 'test', 'running', '2026-11-09T10:00:00Z')
    let [code, lines] = await watch(GL_URL, [gl('running', flaky, unitRun, e2e), gl('running', flaky, unitBad, e2e), gl('running', flaky, unitBad, e2e)], ['--until', 'fails'])
    assert.equal(code, 0)
    assert.ok(lines[0].includes('until it fails'))
    assert.deepEqual(
      lines.slice(1).map(l => l.split(' | ')[0]),
      [`[failed] lint (stage test) (allowed to fail) id=15 ${GL_JOB}/15`, `[failed] unit (stage test) id=12 ${GL_JOB}/12`, `[stopped] unit (stage test) failed, so the watch ends as asked (until it fails) id=12 ${GL_JOB}/12`],
    )
    assert.deepEqual(notes().map(n => n.message), ['Pipeline failing: unit failed'])
    ;[code, lines] = await watch(GL_URL, [gl('running', flaky, unitBad, e2e)], ['--until', 'fails'])
    assert.deepEqual([code, lines.length], [0, 1])
  })

  test('a pipeline that fails, runs again and fails again is told both times, with or without --until fails', async () => {
    const unit = (id: number, status: string) => glJob(id, 'unit', 'test', status, '2026-11-09T10:00:00Z', status === 'failed' ? '2026-11-09T10:05:00Z' : null)
    const tags = (lines: string[]) => lines.map(l => l.split(' ')[0])
    let [code, lines] = await watch(GL_URL, [gl('running', unit(12, 'running')), gl('failed', unit(12, 'failed'))])
    assert.deepEqual([code, tags(lines).at(-1)], [0, '[pipeline]'])
    ;[code, lines] = await watch(GL_URL, [gl('running', unit(21, 'running')), gl('failed', unit(21, 'failed'))])
    assert.deepEqual([code, tags(lines)], [0, ['[watch]', '[failed]', '[pipeline]']])
    assert.deepEqual(notes().map(n => n.message), ['Pipeline failed', 'Pipeline failed'])
    const e2e = glJob(16, 'e2e', 'test', 'running', '2026-11-09T10:00:00Z')
    const untilFails = (id: number) => watch(GL_URL, [gl('running', unit(id, 'running'), e2e), gl('running', unit(id, 'failed'), e2e)], ['--until', 'fails'])
    ;[code, lines] = await untilFails(31)
    assert.deepEqual([code, tags(lines)], [0, ['[watch]', '[failed]', '[stopped]']])
    ;[code, lines] = await untilFails(41)
    assert.deepEqual([code, tags(lines)], [0, ['[watch]', '[failed]', '[stopped]']])
  })

  const gh = (status: string, conclusion: string | null, ...jobs: unknown[]) => ghRoutes(status, conclusion, jobs)
  const KEY = 'github.com/o/app/pipelines/7001'
  const approvals = () => join(b.root, 'state', 'dominus', 'approvals')
  const retry = (id: string, status: string, more: Record<string, unknown> = {}) => {
    mkdirSync(approvals(), { recursive: true })
    writeFileSync(join(approvals(), `${id}.json`), JSON.stringify({ id, kind: 'retry', status, session: 's1', title: 'Retry job: unit', pr: { key: KEY, isPipeline: true }, job: { id: '2', name: 'unit' }, ...more }))
  }
  const unitBad = ghJob(2, 'unit', 'completed', 'failure', '2026-11-09T10:00:00Z', '2026-11-09T10:06:00Z')
  const unitAgain = (status: string, conclusion: string | null = null) => ghJob(22, 'unit', status, conclusion, '2026-11-09T10:10:00Z', conclusion && '2026-11-09T10:12:00Z')
  const tagsOf = (lines: string[]) => lines.map(l => l.split(' ')[0])

  test('a run that ends while its retry is scheduled is watched on, and the retry’s result is the one told', async () => {
    retry('r1', 'scheduled', { reported: true })
    const [code, lines] = await watch(GH_URL, [
      gh('in_progress', null, unitBad, ghJob(3, 'e2e', 'in_progress')),
      gh('completed', 'failure', unitBad),
      () => {
        retry('r1', 'done', { result: { message: 'Retried unit' } })
        return gh('in_progress', null, unitAgain('in_progress'))
      },
      gh('completed', 'success', unitAgain('completed', 'success')),
    ])
    assert.deepEqual([code, tagsOf(lines)], [0, ['[watch]', '[failed]', '[approval]', '[pipeline]']])
    assert.match(lines.at(-1) ?? '', /^\[pipeline\] passed /)
    assert.deepEqual(notes().map(n => n.message), ['Pipeline passed'])
  })

  for (const [how, settle, told] of [
    ['failed', () => retry('r2', 'failed', { result: { message: 'HTTP 502' } }), ['[approval] retry r2 (Retry job: unit) failed: HTTP 502. Work out why, fix what you can, and propose it again']],
    ['was canceled', () => retry('r2', 'rejected'), ['[approval] retry r2 (Retry job: unit) rejected by the user; keep it for the briefing']],
    ['is gone', () => rmSync(join(approvals(), 'r2.json')), []],
  ] as const)
    test(`the watch ends on the failed run once its scheduled retry ${how}`, async () => {
      const ended = gh('completed', 'failure', unitBad)
      retry('r2', 'scheduled', { reported: true })
      const [code, lines] = await watch(GH_URL, [
        ended,
        ended,
        () => {
          settle()
          return ended
        },
      ])
      assert.deepEqual([code, tagsOf(lines).filter(x => x !== '[approval]')], [0, ['[watch]', '[failed]', '[pipeline]']])
      assert.match(lines.at(-1) ?? '', /^\[pipeline\] failed /)
      assert.deepEqual(lines.filter(l => l.startsWith('[approval]')), told)
    })

  test('what became of a proposal about the pipeline is told once, and another session’s or another pipeline’s is not', async () => {
    const live = gh('in_progress', null, ghJob(3, 'e2e', 'in_progress'))
    retry('r3', 'rejected')
    retry('r4', 'rejected', { session: 's9' })
    retry('r5', 'rejected', { pr: { key: `${KEY}1`, isPipeline: true } })
    const [, lines] = await watch(GH_URL, [live, live, live])
    assert.deepEqual(lines.slice(1), ['[approval] retry r3 (Retry job: unit) rejected by the user; keep it for the briefing'])
  })

  test('a ref watch keeps its pipeline when a newer one starts', async () => {
    assert.equal((await watch('gitlab.com/grp/app@main', [glRoutes()]))[0], 'killed')
    const [code, lines] = await watch('gitlab.com/grp/app@main', [glRoutes('running', undefined, 901)])
    assert.equal(code, 'killed')
    assert.ok(lines[0].includes(`resumed ${GL_URL}`))
    assert.ok(!b.paths().some(p => p[2] === `${GL}/pipelines/901`))
  })

  describe('a ref watched again after its pipeline ended', () => {
    const REF = 'gitlab.com/grp/app@main'
    const unit = (id: number, status: string) => glJob(id, 'unit', 'test', status, '2026-11-09T10:00:00Z', status === 'running' ? null : '2026-11-09T10:05:00Z')
    const both = (latest: number, old: string, oldJob: number, jobStatus = old) => ({
      ...glRoutes(old, [unit(oldJob, jobStatus)], latest),
      [`${GL}/pipelines/901`]: { id: 901, status: 'success', ref: 'main', sha: SHA, web_url: GL_URL.replace('900', '901') },
      [`${GL}/pipelines/901/jobs`]: [unit(21, 'success')],
      [`${GL}/pipelines/901/bridges`]: [],
    })
    const said = (lines: string[]) => lines.map(l => l.split(' ').slice(0, 2).join(' '))

    test('takes the newest pipeline, and tells how it ends', async () => {
      assert.equal((await watch(REF, [both(900, 'success', 12)]))[0], 0)
      const [code, lines] = await watch(REF, [both(901, 'success', 12)])
      assert.deepEqual([code, said(lines)], [0, ['[watch] attached', '[pipeline] passed']])
      assert.ok(lines.every(l => l.includes('/pipelines/901')))
    })

    test('until it fails, leaves the one that failed for the newest', async () => {
      assert.equal((await watch(REF, [both(900, 'running', 12, 'failed')], ['--until', 'fails']))[0], 0)
      const [, lines] = await watch(REF, [both(901, 'running', 12, 'failed')], ['--until', 'fails'])
      assert.ok(lines.at(-1)?.startsWith('[pipeline] passed "pipeline 901"'))
    })

    test('stays with the same pipeline while nothing newer ran, and when that one runs again', async () => {
      assert.equal((await watch(REF, [both(900, 'failed', 12)]))[0], 0)
      assert.deepEqual(said((await watch(REF, [both(900, 'failed', 12)]))[1]), ['[watch] resumed'])
      const [code, lines] = await watch(REF, [both(901, 'running', 13), both(901, 'success', 13)])
      assert.deepEqual([code, said(lines)], [0, ['[watch] resumed', '[pipeline] passed']])
      assert.ok(lines.every(l => l.includes('/pipelines/900')))
    })
  })

  test('a newer push to the PR ends the watch of its old pipeline and withdraws only that pipeline’s waiting approvals', async () => {
    const mrPipe = (latest: number, sha: string) => ({
      ...glRoutes('manual', [glJob(13, 'deploy:prod', 'deploy', 'manual')]),
      [`${GL}/pipelines/900`]: { id: 900, status: 'manual', ref: 'feat', sha: SHA, web_url: GL_URL },
      [`${GL}/merge_requests?state=opened&source_branch=feat&per_page=2`]: [{ iid: 12 }],
      [`${GL}/merge_requests/12/pipelines?per_page=1`]: [{ id: latest, sha }],
    })
    const dir = join(b.root, 'state', 'dominus', 'approvals')
    mkdirSync(dir, { recursive: true })
    const propose = (id: string, key: string, status = 'pending') =>
      writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, kind: 'manual', status, session: 's1', title: 'Run job', pr: { key, isPipeline: true }, job: { id: '13', name: 'deploy:prod' } }))
    propose('old', 'gitlab.com/grp/app/pipelines/900')
    propose('new', 'gitlab.com/grp/app/pipelines/905')
    const [code, lines] = await watch(GL_URL, [mrPipe(900, SHA), ...times(10, mrPipe(905, 'd00dfeed'.repeat(5)))])
    assert.equal(code, 0)
    assert.deepEqual(
      lines.slice(1).map(l => l.split(' | ')[0]),
      [
        `[manual] deploy:prod (stage deploy) is waiting for someone to run it id=13 ${GL_JOB}/13`,
        `[superseded] a newer push replaced this pipeline (!12 has pipeline 905 at d00dfeed now), so the watch ends and its waiting approvals are withdrawn ${GL_URL}`,
      ],
    )
    assert.deepEqual(readdirSync(dir), ['new.json'])
  })

  test('another pipeline of the same commit is no newer push, so the watch goes on and its approvals stay', async () => {
    const dir = join(b.root, 'state', 'dominus', 'approvals')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'old.json'), JSON.stringify({ id: 'old', kind: 'manual', status: 'pending', session: 's1', title: 'Run job', pr: { key: 'gitlab.com/grp/app/pipelines/900', isPipeline: true }, job: { id: '13', name: 'deploy:prod' } }))
    const pipe = (ref: string, latest: { id: number; sha: string }, head?: string) => ({
      ...glRoutes('manual', [glJob(13, 'deploy:prod', 'deploy', 'manual')]),
      [`${GL}/pipelines/900`]: { id: 900, status: 'manual', ref, sha: SHA, web_url: GL_URL },
      [`${GL}/merge_requests?state=opened&source_branch=feat&per_page=2`]: [{ iid: 12, ...(head ? { sha: head } : {}) }],
      [`${GL}/merge_requests/12/pipelines?per_page=1`]: [latest],
    })
    const again = { id: 905, sha: SHA }
    const ofTheMergeResult = { id: 905, sha: 'd00dfeed'.repeat(5) }
    const goesOn = async (routes: Record<string, unknown>) => {
      const [code, lines] = await watch(GL_URL, times(11, routes))
      assert.equal(code, 'killed')
      assert.ok(!lines.some(l => l.startsWith('[superseded]')))
      assert.deepEqual(readdirSync(dir), ['old.json'])
    }
    await goesOn(pipe('feat', again))
    await goesOn(pipe('refs/merge-requests/12/head', again))
    await goesOn(pipe('feat', ofTheMergeResult, SHA))
  })

  test('a GitHub PR run is superseded once the PR head moves, a merged PR’s run is not, and a finished run asks nothing', async () => {
    const prRun = (head: string, state = 'open', status = 'waiting', conclusion: string | null = null) => ({
      ...ghRoutes(status, conclusion, [ghJob(4, 'deploy-preview', 'waiting')]),
      [GH_RUN]: { id: 7001, name: 'CI', html_url: GH_URL, head_branch: 'feat', head_sha: SHA, status, conclusion, pull_requests: [{ number: 4 }] },
      'repos/o/app/pulls/4': { state, head: { sha: head } },
    })
    let [code, lines] = await watch(GH_URL, [prRun(SHA), ...times(10, prRun(SHA, 'closed')), ...times(10, prRun('feedface'.repeat(5)))])
    assert.equal(code, 0)
    assert.equal(lines.at(-1)?.split(' | ')[0], `[superseded] a newer push replaced this pipeline (#4 is at feedface now), so the watch ends and its waiting approvals are withdrawn ${GH_URL}`)
    b.resetCalls()
    b.routes(prRun('feedface'.repeat(5), 'open', 'completed', 'success'))
    ;[code, lines] = await once(GH_URL)
    assert.equal(code, 0)
    assert.ok(lines.at(-1)?.startsWith('[pipeline] passed'))
    assert.ok(!b.paths().some(p => p[2] === 'repos/o/app/pulls/4'))
  })

  describe('how often the PR is asked for', () => {
    const MOVED = 'feedface'.repeat(5)
    const prRun = (head: string, jobs: unknown[], status = 'in_progress', conclusion: string | null = null) => ({
      ...ghRoutes(status, conclusion, jobs),
      [GH_RUN]: { id: 7001, name: 'CI', html_url: GH_URL, head_branch: 'feat', head_sha: SHA, status, conclusion, pull_requests: [{ number: 4 }] },
      'repos/o/app/pulls/4': { state: 'open', head: { sha: head } },
    })
    const going = [ghJob(1, 'unit', 'in_progress')]
    const failing = [ghJob(1, 'unit', 'completed', 'failure')]
    const passed = [ghJob(1, 'unit', 'completed', 'success')]
    const run = async (polls: Record<string, unknown>[]) => {
      b.resetCalls()
      const [code, lines] = await watch(GH_URL, polls)
      const paths = b.paths().map(p => p[2])
      return { code, tags: lines.map(l => l.split(' ')[0]), calls: paths.length, pr: paths.filter(p => p === 'repos/o/app/pulls/4').length }
    }

    test('on the first look, each tenth after it and the last: 64 calls for 30 looks, where every look makes 89', async () => {
      const r = await run([...times(29, prRun(SHA, going)), prRun(SHA, passed, 'completed', 'success')])
      assert.deepEqual(r, { code: 0, tags: ['[watch]', '[pipeline]'], calls: 64, pr: 4 })
    })

    test('a short pipeline never costs more calls than before', async () => {
      const ends = prRun(SHA, passed, 'completed', 'success')
      assert.deepEqual([(await run([ends])).calls, (await run([prRun(SHA, going), ends])).calls, (await run([prRun(SHA, going), prRun(SHA, going), ends])).calls], [2, 5, 8])
    })

    for (const [what, jobs] of [['fails', failing], ['waits for someone', [ghJob(4, 'deploy', 'waiting')]]] as const)
      test(`at once when a job ${what}, so nobody acts on a pipeline a newer push replaced`, async () => {
        assert.deepEqual((await run([prRun(SHA, going), prRun(SHA, going), prRun(MOVED, [...jobs])])).tags, ['[watch]', '[superseded]'])
      })

    test('a pipeline that ends after a newer push replaced it is told as replaced, as it was before', async () => {
      const r = await run([...times(3, prRun(SHA, going)), prRun(MOVED, going), prRun(MOVED, [ghJob(1, 'unit', 'completed', 'cancelled')], 'completed', 'cancelled')])
      assert.deepEqual([r.code, r.tags], [0, ['[watch]', '[superseded]']])
    })

    test('a PR that could not be read is asked for again on the next look', async () => {
      const down = { ...prRun(SHA, going), 'repos/o/app/pulls/4': { _exit: 1, _stderr: 'HTTP 502: Bad Gateway' } }
      const r = await run([...times(10, prRun(SHA, going)), down, prRun(MOVED, going)])
      assert.deepEqual([r.code, r.tags], [0, ['[watch]', '[superseded]']])
    })
  })

  test('a first-time contributor’s run waits for approval', async () => {
    const [code, lines] = await watch(GH_URL, [ghRoutes('completed', 'action_required', [])])
    assert.equal(code, 'killed')
    assert.equal(lines[1], `[manual] workflow run "CI" needs a maintainer's approval to run id=run:7001 ${GH_URL}`)
    assert.deepEqual(notes().map(n => n.message), ['Workflow run needs approval to run'])
  })

  test('failed polls are retried and told once, after the Settings count', async () => {
    const down = { [GH_RUN]: { _exit: 1, _stderr: 'HTTP 502: Bad Gateway' } }
    let [code, lines] = await watch(GH_URL, [ghRoutes(), ...Array.from({ length: 7 }, () => down)])
    assert.equal(code, 'killed')
    assert.deepEqual(lines.filter(l => l.startsWith('[error]')), ['[error] API calls failed 5 polls in a row, still retrying: HTTP 502: Bad Gateway'])
    writeFileSync(b.settings, JSON.stringify({ 'prBabysit.errorAfter': 2 }))
    ;[, lines] = await watch(GH_URL, [ghRoutes(), down, down, down])
    assert.deepEqual(lines.filter(l => l.startsWith('[error]')), ['[error] API calls failed 2 polls in a row, still retrying: HTTP 502: Bad Gateway'])
  })

  test('a watch that can’t start leaves a tray note', async () => {
    const [code, lines] = await watch('gitlab.com/grp/app@gone', [{ ...glRoutes(), [`${GL}/pipelines?ref=gone&order_by=id&sort=desc&per_page=1`]: [] }])
    assert.deepEqual([code, lines], [2, ['[setup] no pipeline on gone in gitlab.com/grp/app']])
    assert.deepEqual(notes().map(n => [n.title, n.message]), [['pr-babysit gitlab.com/grp/app@gone', 'Watch stopped: no pipeline on gone in gitlab.com/grp/app']])
  })

  test('a new session clears old state but not a live session’s, and a busy one says so', async () => {
    const base = basePath(new GitHub('github.com', 'o/app', LOG), 7001, null)
    mkdirSync(dirname(base), { recursive: true })
    for (const s of ['live', 'gone']) writeFileSync(`${base}.${s}.json`, '{"events": [], "pipeline": 7001}')
    const held = takeLock(`${base}.live.lock`)
    assert.ok(held)
    writeFileSync(`${base}.gone.lock`, '')
    try {
      assert.equal(sessionState(base, 's1'), `${base}.s1.json`)
      assert.deepEqual(readdirSync(dirname(base)).sort(), [`${basename(base)}.gone.lock`, `${basename(base)}.live.json`, `${basename(base)}.live.lock`])
      const s1 = takeLock(`${base}.s1.lock`)
      assert.ok(s1)
      try {
        assert.deepEqual(await watch(GH_URL, [ghRoutes()]), [2, [`[busy] ${GH_URL} is already being watched by session s1`]])
      } finally {
        s1.release()
      }
    } finally {
      held.release()
    }
  })

  test('a watcher removes its own lock file as it ends', async () => {
    const base = basePath(new GitHub('github.com', 'o/app', LOG), 7001, null)
    assert.equal((await watch(GH_URL, [ghRoutes('completed', 'success')]))[0], 0)
    assert.equal(existsSync(`${base}.s1.lock`), false)
    assert.equal((await watch(GH_URL, [ghRoutes()]))[0], 'killed')
    assert.equal(existsSync(`${base}.s1.lock`), false)
  })
})

test('a target whose project leads elsewhere in the forge’s API is refused', () => {
  for (const target of ['https://github.com/a/b%2F..%2F..%2Fuser/actions/runs/1', 'gitlab.com/a/b%2F..%2Fc@main', 'https://gitlab.com/a/b%3Fx/-/pipelines/1']) assert.throws(() => parseTarget(target), SetupError, target)
})

test('a target whose number is too big to hold exactly is refused', () => {
  for (const n of ['9007199254740993', '9'.repeat(400)]) for (const url of [`https://github.com/jd/gizmo/actions/runs/${n}`, `https://gitlab.example.com/platform/api/-/pipelines/${n}`]) assert.throws(() => parseTarget(url), SetupError, url)
})
