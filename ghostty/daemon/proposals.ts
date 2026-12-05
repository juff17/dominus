// Proposals: what agents ask you to approve. Approving, rejecting and
// dismissing are services/proposals.ts, as from Alt+A and the tray: an
// edited reply goes through a body file, "approve always" saves its
// setting, and the approval.py that wrote the proposal settles it.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Proposal, readApprovals, readProposals, runningNow } from '../agents/proposals.ts'
import { file } from '../core/contract.ts'
import { filesVersion } from '../core/versions.ts'
import { t } from '../core/text.ts'
import { alwaysSetting, canAlways, proposalServices } from '../services/proposals.ts'
import { changeOf, gitAsync } from '../services/diff.ts'
import { errorMessage } from '../core/log.ts'
import { summary } from '../services/snapshot.ts'
import { type Context, actionBody as body } from './context.ts'
import { type Route, Problem, bool, conflict, invalid, none, notFound, objectBody, ok, route, str, strings } from './http.ts'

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
        ? {
            local: p.local ?? '',
            branch: p.branch ?? '',
            remote: p.remote ?? '',
            command: p.command ?? '',
            worktree: p.worktree ?? '',
            lease: p.lease ?? '',
            head: p.head ?? '',
            commits: p.commits ?? [],
            removes: p.removes ?? [],
            checks: p.checks ?? [],
          }
        : null,
    job: p.job ?? null,
    onto: p.onto ?? null,
    images: p.images ?? [],
  }
}

// A proposal as its approval.py stored it, every field, and whether an
// approval of it runs now: what Alt+A reviews (viewer/monitors/world.ts),
// which needs the whole record rather than the summary.
export const proposalRecord = (p: Proposal & { running?: unknown }) => ({ ...p, isRunning: runningNow(p.running) })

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


// The diff of a push, all of it or one commit. git's complaint is a 422.
export async function pushDiff(p: Proposal, from: string, to: string, path = '') {
  const cwd = String(p.worktree ?? '')
  if (!cwd || !from || !to) throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
  try {
    return await changeOf(gitAsync, cwd, from, to, path)
  } catch (err) {
    throw new Problem(422, 'git-failed', errorMessage(err))
  }
}

export function proposalRoutes(ctx: Context): Route[] {
  const svc = proposalServices()
  const isProposalFile = (name: string) => name.endsWith('.json')
  // A proposal whole, as the approval scripts change it: settled, edited,
  // running, failed.
  ctx.resource('/v1/proposals', () => filesVersion(file('approvals'), isProposalFile))
  return [
    route('GET', '/v1/proposals', 'read', () => {
      const { proposals, handed } = ctx.snapshot({ revs: false })
      return ok({ proposals, handed })
    }),

    // Every field of each, for a client that reviews them whole (Alt+A).
    route('GET', '/v1/proposal-records', 'read', () => ok({ proposals: readProposals().map(proposalRecord) })),

    route('GET', '/v1/proposals/{proposalId}', 'read', req => {
      const p = readProposals().find(x => x.id === req.params.proposalId) ?? readOne(req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      return ok(fullProposal(p, ctx))
    }),

    route('GET', '/v1/proposals/{proposalId}/diff', 'read', async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      if (p.kind !== 'push') throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
      const sha = req.query.get('commit')
      // A commit's id, nothing git could read as an option or a range.
      if (sha !== null && !/^[0-9a-f]{4,64}$/i.test(sha)) throw invalid('commit', t('desktop.api.notCommit'))
      const path = req.query.get('path') ?? ''
      return ok(await (sha ? pushDiff(p, `${sha}^`, sha, path) : pushDiff(p, p.lease ?? '', p.head ?? '', path)))
    }),

    route('POST', '/v1/proposals/{proposalId}/approve', 'approve', async req => {
      const p = waiting(req.params.proposalId)
      const o = objectBody(await req.body())
      const reply = str(o, 'body', { empty: true })
      const always = bool(o, 'always') ?? false
      if (always && !canAlways(p)) throw new Problem(422, 'invalid', t('desktop.api.noAlways'), '', [{ field: 'always', message: t('desktop.api.noAlways') }])
      const drop = strings(o, 'drop')
      return ctx.act(req, 'approve proposal', { id: p.id, kind: p.kind }, () =>
        svc.approve(p, { always, ...(reply !== undefined ? { body: reply } : {}), ...(drop?.length ? { drop } : {}) }).then(body),
      )
    }),

    route('POST', '/v1/proposals/{proposalId}/reject', 'approve', async req => {
      const p = waiting(req.params.proposalId)
      if (p.status !== 'pending') throw conflict('already-settled', t('desktop.api.alreadySettled', { status: p.status }))
      return ok(body(await svc.reject(p)))
    }),

    // A hand-back can be dismissed too: its session then never hears of it.
    route('DELETE', '/v1/proposals/{proposalId}', 'approve', async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId) ?? waiting(req.params.proposalId)
      const r = await svc.dismiss(p)
      if (!r.isOk) throw conflict('running', r.message)
      return none()
    }),
  ]
}
