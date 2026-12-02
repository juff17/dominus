// Proposals: what agents ask you to approve. Approving, rejecting and
// dismissing run the Approvals panel's own effects (viewer/approvals), so an
// edited reply goes through a body file, "approve always" saves its setting,
// and the approval.py that wrote the proposal settles it, as from Alt+A.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Proposal, readApprovals } from '../agents/proposals.ts'
import { file } from '../core/contract.ts'
import { runSync } from '../core/proc.ts'
import { t } from '../core/text.ts'
import { go } from '../tray/navigate.ts'
import { type ApprovalsIo, world as approvalsWorld, approvalEffects } from '../viewer/approvals/effects.ts'
import { type Effect, alwaysSetting, canAlways, start } from '../viewer/approvals/state.ts'
import { parseNameStatus, parseNumstat } from '../viewer/diff/diff.ts'
import { type ActionResult, type Context, noteResult, summary } from './context.ts'
import { type Route, Problem, bool, conflict, none, notFound, objectBody, ok, route, str, strings } from './http.ts'

// A proposal as the API shows it whole: its summary, and the parts of the
// file the review needs.
export function fullProposal(p: Proposal, ctx: Context) {
  return {
    ...summary(p, ctx.agents()),
    pr: p.pr ?? null,
    body: p.body ?? null,
    briefing: p.briefing ?? null,
    thread: p.thread ?? null,
    comment: p.comment ?? null,
    alwaysSetting: alwaysSetting(p)?.[0] ?? null,
    push:
      p.kind === 'push'
        ? { local: p.local ?? '', branch: p.branch ?? '', worktree: p.worktree ?? '', lease: p.lease ?? '', head: p.head ?? '', commits: p.commits ?? [], removes: p.removes ?? [], checks: p.checks ?? [] }
        : null,
    job: p.job ?? null,
    onto: p.onto ?? null,
    images: p.images ?? [],
  }
}

// Every proposal file, whatever its status, for one that has just settled.
function readOne(id: string): Proposal | null {
  if (!/^[\w.-]+$/.test(id)) return null
  try {
    return JSON.parse(readFileSync(join(file('approvals'), `${id}.json`), 'utf8')) as Proposal
  } catch {
    return null
  }
}

function waiting(id: string): Proposal {
  const p = readApprovals().find(x => x.id === id)
  if (p) return p
  const settled = readOne(id)
  if (settled) throw conflict('already-settled', t('desktop.api.alreadySettled', { status: settled.status }))
  throw notFound(t('tray.act.approvalGone'))
}

// Runs one of the panel's effects with no screen, and gives its note as the
// result: the panel says how it went there.
async function runEffect(ctx: Context, p: Proposal, e: Effect): Promise<ActionResult> {
  const s = start(readApprovals(), p.id)
  const io: ApprovalsIo = {
    ...approvalsWorld(),
    proposals: () => readApprovals(),
    agents: () => ctx.agents(),
    go: a => go(a),
    draw: () => {},
    quit: () => {},
    emptied: () => {},
    outside: () => {
      throw new Error('no terminal')
    },
  }
  await approvalEffects(s, io).run(e)
  if (!s.note) return { isOk: false, message: t('approvals.notes.failed') }
  return noteResult(s.note)
}

const git = (cwd: string, args: string[]): string => {
  const r = runSync(['git', '-C', cwd, ...args], { maxBuffer: 1 << 26 })
  if (!r.ok) throw new Problem(422, 'git-failed', r.err.split('\n')[0] || 'git failed')
  return r.out
}

// The diff of a push, all of it or one commit (from=<sha>^ to=<sha>): its
// files with counts, and the unified text, cut at 1 MB.
export function pushDiff(p: Proposal, from: string, to: string) {
  const cwd = String(p.worktree ?? '')
  if (!cwd || !from || !to) throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
  const counts = parseNumstat(git(cwd, ['diff', '--numstat', '-M', '-z', from, to]))
  const files = parseNameStatus(git(cwd, ['diff', '--name-status', '-M', '-z', from, to])).map(f => ({ ...f, ...counts.get(f.path) }))
  const text = git(cwd, ['diff', '-M', '--no-color', '--no-ext-diff', from, to])
  const cut = text.length > 1 << 20
  return { from, to, files, diff: cut ? text.slice(0, 1 << 20) : text, isCut: cut }
}

export function proposalRoutes(ctx: Context): Route[] {
  return [
    route('GET', '/v1/proposals', () => ok({ proposals: ctx.snapshot().proposals })),

    route('GET', '/v1/proposals/{proposalId}', req => {
      const p = readApprovals().find(x => x.id === req.params.proposalId) ?? readOne(req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      return ok(fullProposal(p, ctx))
    }),

    route('GET', '/v1/proposals/{proposalId}/diff', req => {
      const p = readApprovals().find(x => x.id === req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      if (p.kind !== 'push') throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
      const sha = req.query.get('commit')
      return ok(sha ? pushDiff(p, `${sha}^`, sha) : pushDiff(p, p.lease ?? '', p.head ?? ''))
    }),

    route('POST', '/v1/proposals/{proposalId}/approve', async req => {
      const p = waiting(req.params.proposalId)
      const o = objectBody(await req.body())
      const body = str(o, 'body', { empty: true })
      const always = bool(o, 'always') ?? false
      if (always && !canAlways(p)) throw new Problem(422, 'invalid', t('desktop.api.noAlways'), '', [{ field: 'always', message: t('desktop.api.noAlways') }])
      const drop = strings(o, 'drop')
      return ctx.act(req, 'approve proposal', { id: p.id, kind: p.kind }, () =>
        runEffect(ctx, p, { do: 'approve', p, always, ...(body !== undefined ? { body } : {}), ...(drop?.length ? { drop } : {}) }),
      )
    }),

    route('POST', '/v1/proposals/{proposalId}/reject', async req => {
      const p = waiting(req.params.proposalId)
      if (p.status !== 'pending') throw conflict('already-settled', t('desktop.api.alreadySettled', { status: p.status }))
      return ok(await runEffect(ctx, p, { do: 'reject', p }))
    }),

    route('DELETE', '/v1/proposals/{proposalId}', async req => {
      const p = waiting(req.params.proposalId)
      const r = await runEffect(ctx, p, { do: 'dismiss', p })
      if (!r.isOk) throw conflict('running', r.message)
      return none()
    }),
  ]
}
