import { type Proposal, ProposalStatus } from '../../agents/proposals.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { Gate, type Rule, ruleName } from '../../settings/automations.ts'
import { load as loadSettings, set as setSetting } from '../../settings/settings.ts'
import type { Engine, Settled } from './engine.ts'
import { By } from './types.ts'
import { decide } from './policy.ts'
import { type Result, bad, ok } from '../../core/result.ts'

const log = logger('approvals')

const rulesNow = (): readonly Rule[] => loadSettings().automations

export function alwaysRules(p: Proposal, rules: readonly Rule[] = rulesNow()): readonly Rule[] {
  const said = decide(p, rules)
  const isBroad = p.reason === 'review' && !p.authors?.length && said.rules.filter(r => r.event === 'comment').length > 1
  return said.isFixed || isBroad ? [] : said.rules
}

export const alwaysPlaces = (p: Proposal): string[] => [...new Set(alwaysRules(p).map(ruleName))]

export const canAlways = (p: Proposal, rules?: readonly Rule[]): boolean => p.status === ProposalStatus.Pending && alwaysRules(p, rules).length > 0

export type ProposalWorld = {
  rules: () => readonly Rule[]
  saveRules: (rules: readonly Rule[]) => void
  engine: Engine
}

const proposalWorld = (engine: Engine): ProposalWorld => ({
  rules: rulesNow,
  saveRules: rules => void setSetting('automations', rules),
  engine,
})

type Approval = { body?: string; images?: readonly string[]; dropImages?: readonly string[]; always?: boolean; drop?: readonly string[]; skipImages?: boolean }

export type ProposalServices = {
  approve(p: Proposal, a?: Approval): Promise<Result>
  reject(p: Proposal): Promise<Result>
  dismiss(p: Proposal): Promise<Result>
}

export const openProposals = (engine: Engine): ProposalServices => proposalServices(proposalWorld(engine))

export function proposalServices(w: ProposalWorld): ProposalServices {
  function said(r: Settled, unsaved = ''): Result {
    const text = r.message || t(r.ok ? 'approvals.notes.done' : 'approvals.notes.failed')
    const message = unsaved ? `${text} · ${unsaved}` : text
    return r.ok && !unsaved ? ok(message) : { ...bad(message), isOk: r.ok }
  }

  function saveAlways(p: Proposal): string {
    const rules = w.rules()
    const ids = new Set(alwaysRules(p, rules).map(r => r.id))
    try {
      if (!ids.size) throw new Error(t('desktop.api.noAlways'))
      w.saveRules(rules.map(r => (ids.has(r.id) ? { ...r, gate: Gate.Auto } : r)))
      log.info('rules set to automatic', { id: p.id, rules: [...ids] })
      return ''
    } catch (err) {
      log.warn('rules not saved', { id: p.id, rules: [...ids], err: errorMessage(err) })
      return t('automations.notes.notSaved', { err: errorMessage(err) })
    }
  }

  async function approve(p: Proposal, a: Approval = {}): Promise<Result> {
    const unsaved = a.always ? saveAlways(p) : ''
    return said(await w.engine.approve(p.id, { ...(a.body !== undefined ? { body: a.body } : {}), ...(a.images?.length ? { images: a.images } : {}), ...(a.dropImages?.length ? { dropImages: a.dropImages } : {}), ...(a.skipImages !== undefined ? { skipImages: a.skipImages } : {}), drop: a.drop ?? [], by: By.User }), unsaved)
  }

  return {
    approve,
    reject: async p => said(await w.engine.reject(p.id)),
    dismiss: async p => said(await w.engine.dismiss(p.id)),
  }
}
