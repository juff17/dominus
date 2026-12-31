import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Asked, callOlder } from './calls.ts'
import { followOlder, isFromOlder } from './state.ts'

async function turned(asked: Asked, replies: { status: number; body: unknown }[] = [{ status: 200, body: {} }]) {
  const calls: Asked[] = []
  const reply = await callOlder(asked, async a => {
    calls.push(a)
    return replies[calls.length - 1] ?? { status: 500, body: {} }
  })
  return { calls, reply }
}
const became = async (method: string, path: string, body?: unknown): Promise<unknown[]> => {
  const { calls } = await turned({ method, path, ...(body === undefined ? {} : { body }) })
  return calls.map(c => [c.method, c.path, ...(c.body === undefined ? [] : [c.body])])
}

test('an address an older backend doesn’t have becomes the ones it has', async () => {
  const cases: [Asked, unknown[]][] = [
    [{ method: 'POST', path: '/v1/agents?wait=true', body: { isBlank: true } }, ['POST', '/v1/sessions?wait=true', {}]],
    [{ method: 'PUT', path: '/v1/agents/a/marks', body: { isSeen: true } }, ['POST', '/v1/agents/a/seen']],
    [{ method: 'PUT', path: '/v1/agents/a/marks', body: { viewed: { paths: ['x'], isOn: false, base: 'work' } } }, ['PUT', '/v1/agents/a/changes/viewed', { paths: ['x'], viewed: false, base: 'work' }]],
    [{ method: 'PUT', path: '/v1/proposals/p/marks', body: { viewed: { paths: ['x'] } } }, ['PUT', '/v1/proposals/p/viewed', { paths: ['x'], viewed: true }]],
    [{ method: 'PUT', path: '/v1/proposals/p/marks', body: { reviewed: { flagId: 'f' } } }, ['PUT', '/v1/proposals/p/flags/reviewed', { id: 'f', reviewed: true }]],
    [{ method: 'GET', path: '/v1/agents/a/terminal?kind=shell' }, ['GET', '/v1/agents/a/shell']],
    [{ method: 'POST', path: '/v1/monitors?wait=true', body: { target: 'x@main' } }, ['POST', '/v1/monitors/pipeline?wait=true', { target: 'x@main' }]],
    [{ method: 'POST', path: '/v1/monitors', body: { prUrls: ['u'] } }, ['POST', '/v1/monitors/pr', { prUrls: ['u'] }]],
    [{ method: 'POST', path: '/v1/pipelines/k%2F1/actions?wait=true', body: { action: 'retry', jobId: '9' } }, ['POST', '/v1/pipelines/k%2F1/jobs/9/retry?wait=true']],
    [{ method: 'POST', path: '/v1/pipelines/k/actions', body: { action: 'cancel' } }, ['POST', '/v1/pipelines/k/cancel']],
    [{ method: 'POST', path: '/v1/pipelines/k/actions', body: { action: 'run', gateKey: 'g:1/2' } }, ['POST', '/v1/pipelines/k/gates/g%3A1%2F2/run']],
    [{ method: 'PUT', path: '/v1/pipelines/k/marks', body: { isDismissed: false } }, ['DELETE', '/v1/pipelines/k/dismiss']],
    [{ method: 'PUT', path: '/v1/jira', body: { store: 'keyring' } }, ['POST', '/v1/jira/keyring']],
    [{ method: 'PUT', path: '/v1/tickets/drafts/d/marks', body: { isSeen: true } }, ['POST', '/v1/tickets/drafts/d/seen']],
    [{ method: 'DELETE', path: '/v1/untrusted/r' }, ['POST', '/v1/untrusted/r/dismiss', {}]],
  ]
  const got = await Promise.all(cases.map(([c]) => became(c.method, c.path, c.body)))
  assert.deepEqual(got, cases.map(([, want]) => [want]))
})

test('what both have goes out as it is', async () => {
  assert.deepEqual(await became('POST', '/v1/agents', { folder: '~', prompt: 'x' }), [['POST', '/v1/agents', { folder: '~', prompt: 'x' }]])
  assert.deepEqual(await became('GET', '/v1/agents/a/terminal?kind=session'), [['GET', '/v1/agents/a/terminal?kind=session']])
  assert.deepEqual(await became('PUT', '/v1/jira', { token: 'x' }), [['PUT', '/v1/jira', { token: 'x' }]])
})

test('a past agent’s transcript, one session’s diagrams and a log’s places come back in the new shape', async () => {
  const past = await turned({ method: 'GET', path: '/v1/agents/a/transcript?limit=5' }, [{ status: 404, body: {} }, { status: 200, body: { turns: [] } }])
  assert.deepEqual([past.calls.map(c => c.path), past.reply.status], [['/v1/agents/a/transcript?limit=5', '/v1/history/a/transcript?limit=5'], 200])
  const drawn = await turned({ method: 'GET', path: '/v1/diagrams?agentId=a' }, [{ status: 200, body: { diagrams: [{ id: 'd' }] } }])
  assert.deepEqual([drawn.calls[0].path, drawn.reply.body], ['/v1/agents/a/diagrams', { sessions: [{ diagrams: [{ id: 'd' }] }] }])
  const places = await turned({ method: 'GET', path: '/v1/logs/status?place=local&inside=true' }, [{ status: 200, body: { path: 'local' } }])
  assert.deepEqual([places.calls[0].path, places.reply.body], ['/v1/logs/places?path=local', { inside: { path: 'local' }, details: null, reach: null }])
})

test('an older backend’s whole states make the reads under a changed version be read again, but not on the first', () => {
  const again: boolean[][] = []
  const paths = ['/v1/tickets/drafts', '/v1/todos?done=false', '/v1/agents/a/diagrams']
  const older = followOlder<{ revs?: Record<string, string> }>({ show: () => {}, readAgain: isStale => void again.push(paths.map(isStale)) })
  const revs = { '/v1/tickets': '1', '/v1/todos': '1', '/v1/agents/*/diagrams': '1' }
  older.snapshot({ revs })
  older.snapshot({ revs })
  older.snapshot({ revs: { ...revs, '/v1/tickets': '2' } })
  older.snapshot({ revs: { ...revs, '/v1/tickets': '2', '/v1/agents/*/diagrams': '2' } })
  assert.deepEqual(again, [[true, false, false], [false, false, true]])
  assert.deepEqual([isFromOlder({ revs }), isFromOlder({ seq: 1 })], [true, false])
})
