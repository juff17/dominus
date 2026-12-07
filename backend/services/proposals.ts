// What can be done to a proposal, for every client: approve it (with an
// edited reply, commits handed back, or "approve always"), reject it,
// dismiss it. The approvals panel, the tray's buttons and dominusd's routes
// all call these. dominusd settles each itself (proposals/engine.ts).

import type { Proposal } from '../agents/proposals.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { set as setSetting } from '../settings/settings.ts'
import type { Engine, Settled } from './proposals/engine.ts'
import { sharedEngine } from './proposals/kinds.ts'
import { type Result, bad, ok } from './result.ts'

const log = logger('approvals')

// The Settings key and value "approve always" turns on for each kind.
export type AlwaysSetting = readonly ['approvals.reply', 'post'] | readonly ['approvals.push' | 'approvals.open' | 'approvals.retry' | 'approvals.manual' | 'approvals.move', 'auto']
const ALWAYS: Record<string, AlwaysSetting> = {
  reply: ['approvals.reply', 'post'],
  push: ['approvals.push', 'auto'],
  open: ['approvals.open', 'auto'],
  retry: ['approvals.retry', 'auto'],
  manual: ['approvals.manual', 'auto'],
  move: ['approvals.move', 'auto'],
}
export const alwaysSetting = (p: Proposal): AlwaysSetting | null => (Object.hasOwn(ALWAYS, p.kind) ? ALWAYS[p.kind] : null)

// Only a kind with a setting to turn on can be told to stop asking:
// deploys, comments and Jira changes always ask, and so does any kind
// added before it has a row in ALWAYS, rather than offering a button that
// then fails to save.
export const canAlways = (p: Proposal): boolean => p.status === 'pending' && alwaysSetting(p) !== null

export type ProposalWorld = {
  setSetting: (key: AlwaysSetting[0], value: AlwaysSetting[1]) => void
  // What settles a proposal: dominusd's one engine, whose lock keeps two
  // approvals of one proposal apart.
  engine: Engine
}

export const proposalWorld = (): ProposalWorld => ({
  setSetting: (key, value) => {
    setSetting(key, value)
  },
  engine: sharedEngine(),
})

// `body` is an edited reply; `drop` the commits a push hands back.
export type Approval = { body?: string; always?: boolean; drop?: readonly string[] }

export type ProposalServices = {
  approve(p: Proposal, a?: Approval): Promise<Result>
  reject(p: Proposal): Promise<Result>
  dismiss(p: Proposal): Promise<Result>
}

export function proposalServices(w: ProposalWorld = proposalWorld()): ProposalServices {
  // `unsaved` is why "always" wasn't saved, which the result carries so it
  // isn't lost under it.
  function said(r: Settled, unsaved = ''): Result {
    const text = r.message || t(r.ok ? 'approvals.notes.done' : 'approvals.notes.failed')
    const message = unsaved ? `${text} · ${unsaved}` : text
    return r.ok && !unsaved ? ok(message) : { ...bad(message), isOk: r.ok }
  }

  // Returns why it wasn't saved, or ''. A kind Settings has no setting for
  // fails as set() fails on a key it doesn't know.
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
