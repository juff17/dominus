import type { Proposal } from '../agents/proposals.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { set as setSetting } from '../settings/settings.ts'
import type { Engine, Settled } from './proposals/engine.ts'
import { REBASE_SETTING } from './proposals/babysit.ts'
import { sharedEngine } from './proposals/kinds.ts'
import { type Result, bad, ok } from './result.ts'

const log = logger('approvals')

export type AlwaysSetting =
  | readonly ['approvals.reply', 'post']
  | readonly ['approvals.push' | 'approvals.rebase' | 'approvals.rebaseConflict' | 'approvals.open' | 'approvals.retry' | 'approvals.manual' | 'approvals.move' | 'approvals.worktree', 'auto']
const ALWAYS: Record<string, AlwaysSetting> = {
  reply: ['approvals.reply', 'post'],
  push: ['approvals.push', 'auto'],
  open: ['approvals.open', 'auto'],
  retry: ['approvals.retry', 'auto'],
  manual: ['approvals.manual', 'auto'],
  move: ['approvals.move', 'auto'],
  worktree: ['approvals.worktree', 'auto'],
}
export function alwaysSetting(p: Proposal): AlwaysSetting | null {
  if (p.kind === 'push' && (p.rebase === 'clean' || p.rebase === 'conflict') && !p.fresh) return [REBASE_SETTING[p.rebase], 'auto']
  return Object.hasOwn(ALWAYS, p.kind) ? ALWAYS[p.kind] : null
}

export const canAlways = (p: Proposal): boolean => p.status === 'pending' && alwaysSetting(p) !== null

export type ProposalWorld = {
  setSetting: (key: AlwaysSetting[0], value: AlwaysSetting[1]) => void
  engine: Engine
}

export const proposalWorld = (): ProposalWorld => ({
  setSetting: (key, value) => {
    setSetting(key, value)
  },
  engine: sharedEngine(),
})

export type Approval = { body?: string; always?: boolean; drop?: readonly string[] }

export type ProposalServices = {
  approve(p: Proposal, a?: Approval): Promise<Result>
  reject(p: Proposal): Promise<Result>
  dismiss(p: Proposal): Promise<Result>
}

export function proposalServices(w: ProposalWorld = proposalWorld()): ProposalServices {
  function said(r: Settled, unsaved = ''): Result {
    const text = r.message || t(r.ok ? 'approvals.notes.done' : 'approvals.notes.failed')
    const message = unsaved ? `${text} · ${unsaved}` : text
    return r.ok && !unsaved ? ok(message) : { ...bad(message), isOk: r.ok }
  }

  function saveAlways(p: Proposal): string {
    const setting = alwaysSetting(p)
    const [key, value] = setting ?? [`approvals.${p.kind}`, 'auto']
    try {
      if (!setting) throw new Error(`Not a value for ${key}: ${JSON.stringify(value)}`)
      w.setSetting(setting[0], setting[1])
      log.info('setting changed', { key, value, id: p.id })
      return ''
    } catch (err) {
      log.warn('setting change failed', { key, value, err: errorMessage(err) })
      return t('approvals.notes.settingNotSaved', { err: errorMessage(err) })
    }
  }

  async function approve(p: Proposal, a: Approval = {}): Promise<Result> {
    const unsaved = a.always ? saveAlways(p) : ''
    return said(await w.engine.approve(p.id, { ...(a.body !== undefined ? { body: a.body } : {}), drop: a.drop ?? [], by: 'user' }), unsaved)
  }

  return {
    approve,
    reject: async p => said(await w.engine.reject(p.id)),
    dismiss: async p => said(await w.engine.dismiss(p.id)),
  }
}
