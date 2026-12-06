// What can be done to a proposal, for every client: approve it (with an
// edited reply, commits handed back, or "approve always"), reject it,
// dismiss it. The approvals panel, the tray's buttons and dominusd's routes
// all call these. dominusd settles each itself (proposals/engine.ts).

import type { Proposal } from '../agents/proposals.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { set as setSetting } from '../settings/settings.ts'
import type { DiffFile } from './diff.ts'
import type { Engine, Settled } from './proposals/engine.ts'
import { sharedEngine } from './proposals/kinds.ts'
import { type Caller, apiCaller, request } from './remote.ts'
import { type Result, bad, ok } from './result.ts'

const log = logger('approvals')

// The Settings key and value "approve always" turns on for each kind.
export type AlwaysSetting = readonly ['approvals.reply', 'post'] | readonly ['approvals.push' | 'approvals.retry' | 'approvals.manual' | 'approvals.move', 'auto']
const ALWAYS: Record<string, AlwaysSetting> = {
  reply: ['approvals.reply', 'post'],
  push: ['approvals.push', 'auto'],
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

// The same actions through dominusd, for a client of its API. Approving
// waits for the approval, as the panel stays busy until it ends. A dismiss
// answers with nothing to say, so it says it's done.
export function proposalsOverApi(c: Caller = apiCaller()): ProposalServices {
  const at = (p: Proposal, verb = '') => `/v1/proposals/${encodeURIComponent(p.id)}${verb}`
  const said = (r: Result): Result => (r.isOk && !r.message ? { ...r, message: t('approvals.notes.done') } : r)
  return {
    approve: async (p, a = {}) =>
      said(await request(c, 'POST', `${at(p, '/approve')}?wait=true`, { always: a.always ?? false, ...(a.body !== undefined ? { body: a.body } : {}), ...(a.drop?.length ? { drop: a.drop } : {}) })),
    reject: async p => said(await request(c, 'POST', at(p, '/reject'))),
    dismiss: async p => said(await request(c, 'DELETE', at(p))),
  }
}

// Proposals whole, as dominusd reads them (GET /v1/proposal-records),
// for a popup that reviews them (Alt+A): `list` gives the last answer at once,
// none before the first, and asks again whenever `rev` (the snapshot's
// version of /v1/proposals) has moved since, so the popup reads the list
// every client does rather than the files. `fetch` asks now, as after the
// popup settled one; `first` waits for the first answer, or `ms`.
// `error` is why there's no list yet ('' once one came). A dominusd from
// before the records route (it answers 404 until it restarts on new code)
// is read around through `older`, the files themselves.
export type ProposalRecords = { list: () => Proposal[]; fetch: () => Promise<void>; first: (ms?: number) => Promise<void>; error: () => string }

export function proposalRecords(c: Caller, rev: () => string | undefined, older?: () => Proposal[]): ProposalRecords {
  let list: Proposal[] = []
  let failed = ''
  // The version the last answer was asked at; null before one came.
  let had: string | undefined | null = null
  let asking: Promise<void> | null = null
  let firstDone: Promise<void> | null = null
  const ask = (): Promise<void> => {
    const at = rev()
    const p = request<{ proposals: Proposal[] }>(c, 'GET', '/v1/proposal-records')
      .then(r => {
        if (!r.isOk && r.code === 'not-found' && older) {
          log.debug('proposal records read from files', { err: r.message })
          list = older()
          had = at
          failed = ''
          return
        }
        if (!r.isOk) {
          if (had === null) failed = r.message
          return
        }
        if (!Array.isArray(r.data?.proposals)) {
          log.warn('proposals unreadable', { err: 'no list' })
          return
        }
        list = r.data.proposals
        had = at
        failed = ''
      })
      .finally(() => {
        if (asking === p) asking = null
      })
    asking = p
    return p
  }
  // One asked before a change landed may answer with the old list, so a
  // fetch made meanwhile asks again after it.
  const fetch = (): Promise<void> => (asking ? asking.then(ask) : ask())
  return {
    list: () => {
      if (!asking && (had === null || rev() !== had)) void ask()
      return list
    },
    fetch,
    first: (ms = 3000) => {
      firstDone ??= had === null ? (asking ?? ask()) : Promise.resolve()
      return Promise.race([firstDone, new Promise<void>(r => setTimeout(r, ms).unref())])
    },
    error: () => failed,
  }
}

// A push's diff through dominusd: every file, and `path`'s text alone, of
// one commit or ('') the whole push.
export type Change = { files: DiffFile[]; diff: string; isCut: boolean }
export const changeOverApi = (c: Caller, p: Proposal, commit: string, path: string): Promise<Result<Change>> => {
  const q = new URLSearchParams({ ...(commit ? { commit } : {}), ...(path ? { path } : {}) }).toString()
  return request<Change>(c, 'GET', `/v1/proposals/${encodeURIComponent(p.id)}/diff${q ? `?${q}` : ''}`)
}
