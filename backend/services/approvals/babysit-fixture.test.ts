import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { type FakeForge, clock, execWith, fakeForge, gitRepo } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { BABYSIT_KINDS, notesPath } from './babysit.ts'
import { job } from './job.ts'
import { parsePrUrl } from '../../core/forge.ts'
import type { Exec, Fetch, HistoryEntry, Kind, ProposeCx, RunCx, Stored } from './types.ts'
import { ProposeError } from './types.ts'
import { mrUrl, pullUrl } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-babysit-'))

export const GH_SHA = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'
export const GL_SHA = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c'
export const GH_URL = pullUrl(91)
export const GL_URL = mrUrl(91)
export const GL_PROJ = 'projects/grp%2Fsub%2Fgizmo'
export const MRS = `${GL_PROJ}/merge_requests/91`
export const GH_KEY = 'github.com/jd/gizmo#91'
export const who = { session: 's1', pane: '%7', tmux: '' }

const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

export const kindOf = (name: string): Kind => {
  const k = [...BABYSIT_KINDS, job].find(x => x.kinds.includes(name))
  if (!k) throw new Error(`no kind ${name}`)
  return k
}

export const refused = (type: string, message: RegExp | string) => (e: unknown) => {
  assert.ok(e instanceof ProposeError, `not a ProposeError: ${e}`)
  assert.equal(e.type, type, e.message)
  if (typeof message === 'string') assert.equal(e.message, message)
  else assert.match(e.message, message)
  return true
}

export function box(t: TestContext, routes: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'babysit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const forge: FakeForge = fakeForge(routes)
  const exec = execWith(forge)
  const env = { HOME: root, XDG_CACHE_HOME: join(root, 'cache') }
  const history: HistoryEntry[] = []
  const cx: ProposeCx = { exec, fetch: noFetch, history: () => history, env }
  const propose = async (req: Record<string, unknown>, session = 's1'): Promise<Stored> => {
    const built = await kindOf(String(req.kind)).build(req, { ...who, session }, cx)
    return { ...built, id: 'p1', status: 'pending', at: 1, session } as Stored
  }
  const runCx = (left = 170, through: Exec = exec): RunCx => ({ exec: through, fetch: noFetch, clock: clock(left), env })
  const approve = (p: Stored, left = 170, through: Exec = exec) => kindOf(p.kind).run(p, runCx(left, through))
  const notes = (values: Record<string, string>, url = GH_URL, session = 's1') => {
    const parsed = parsePrUrl(url)!
    const path = notesPath(env, parsed.repo, parsed.number, session)
    mkdirSync(join(root, 'cache', 'pr-babysit'), { recursive: true })
    writeFileSync(path, JSON.stringify(values))
    return path
  }
  return { root, forge, exec, env, cx, history, propose, approve, notes, runCx }
}

export function pushable(b: ReturnType<typeof box>, local?: string) {
  const repo = gitRepo(b.root, local)
  b.notes({ lease_sha: repo.lease, worktree: repo.clone, branch: 'feat', remote: 'origin' })
  return repo
}

export const COMMENT_55 = {
  'repos/jd/gizmo/pulls/comments/55': {
    user: { login: 'alice' },
    path: 'src/auth.py',
    line: 42,
    body: 'This checks the cache first.',
    html_url: `${GH_URL}#discussion_r55`,
  },
}
