// What can be done to a proposal, for every client: approve it (with an
// edited reply, commits handed back, or "approve always"), reject it,
// dismiss it. The approvals panel, the tray's buttons and dominusd's routes
// all call these. The approval.py that wrote the proposal settles it.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeFile } from '../agents/orphans.ts'
import { type ApprovalResult, type Proposal, runApproval, trustedScript } from '../agents/proposals.ts'
import { file } from '../core/contract.ts'
import { errCode, errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { set as setSetting } from '../settings/settings.ts'
import type { DiffFile } from './diff.ts'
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

// `remove` takes a proposal's file away without its approval.py, for one
// whose script is gone (its worktree removed): nothing could hear a reject
// then, and nothing else would ever take the row away.
export type ProposalWorld = {
  runApproval: (p: Proposal, args: string[]) => Promise<ApprovalResult>
  // Whether runApproval would run that script (agents/proposals.ts).
  trusted: (script: string) => boolean
  remove: (p: Proposal) => Promise<ApprovalResult>
  setSetting: (key: AlwaysSetting[0], value: AlwaysSetting[1]) => void
}

export const proposalWorld = (): ProposalWorld => ({
  runApproval: (p, args) => runApproval(p, args),
  trusted: script => trustedScript(script),
  remove: p => removeFile(file('approvals'))(p),
  setSetting: (key, value) => {
    setSetting(key, value)
  },
})

// `body` is an edited reply; `drop` the commits a push hands back.
export type Approval = { body?: string; always?: boolean; drop?: readonly string[] }

type Verb = 'approve' | 'reject' | 'dismiss'
const SETTLED: Record<Verb, string> = { approve: 'proposal approved', reject: 'proposal rejected', dismiss: 'proposal dismissed' }
const UNSETTLED: Record<Verb, string> = { approve: 'proposal approve failed', reject: 'proposal reject failed', dismiss: 'proposal dismiss failed' }

export type ProposalServices = {
  approve(p: Proposal, a?: Approval): Promise<Result>
  reject(p: Proposal): Promise<Result>
  dismiss(p: Proposal): Promise<Result>
}

export function proposalServices(w: ProposalWorld = proposalWorld()): ProposalServices {
  // `unsaved` is why "always" wasn't saved, which the result carries so it
  // isn't lost under it. approval.py failing to run at all reads as a
  // failed result, so no client stays busy.
  async function settle(p: Proposal, verb: Verb, extra: string[], unsaved = ''): Promise<Result> {
    const started = performance.now()
    let r: ApprovalResult
    try {
      r = await w.runApproval(p, [verb, p.id, ...extra])
    } catch (err) {
      r = { ok: false, message: errorMessage(err) }
    }
    const fields = { id: p.id, kind: p.kind, ok: r.ok, ms: Math.round(performance.now() - started), drop: extra.filter(a => a === '--drop').length || undefined }
    if (r.ok) log.info(SETTLED[verb], fields)
    else log.warn(UNSETTLED[verb], { ...fields, err: r.message })
    const said = r.message || t(r.ok ? 'approvals.notes.done' : 'approvals.notes.failed')
    const message = unsaved ? `${said} · ${unsaved}` : said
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

  // An edited reply goes to approval.py in a file of its own, removed
  // however the approval went. A reply that can't be written isn't
  // approved at all, since approval.py would post the unedited one.
  async function approve(p: Proposal, a: Approval = {}): Promise<Result> {
    const extra: string[] = []
    let dir = ''
    try {
      if (a.body !== undefined) {
        try {
          dir = mkdtempSync(join(tmpdir(), 'approval-'))
          writeFileSync(join(dir, 'body.txt'), a.body)
        } catch (err) {
          log.error('reply not written', { id: p.id, path: dir, err: errorMessage(err) })
          return bad(t('approvals.notes.notWritten', { err: errorMessage(err) }))
        }
        extra.push('--body-file', join(dir, 'body.txt'))
      }
      const unsaved = a.always ? saveAlways(p) : ''
      for (const sha of a.drop ?? []) extra.push('--drop', sha)
      return await settle(p, 'approve', extra, unsaved)
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  }

  // Turning down or dismissing one whose approval.py may not run (gone, or
  // not the plugin's) takes its file away instead: its session can't be
  // told either now, and nothing else would ever take its row away.
  async function unsettled(p: Proposal, verb: Verb): Promise<Result> {
    if (p.script && w.trusted(p.script)) return settle(p, verb, [])
    let r: ApprovalResult
    try {
      r = await w.remove(p)
    } catch (err) {
      // Gone meanwhile (the sweep, another client): as removed as asked.
      r = errCode(err) === 'ENOENT' ? { ok: true, message: '' } : { ok: false, message: errorMessage(err) }
    }
    if (r.ok) log.info(SETTLED[verb], { id: p.id, kind: p.kind, ok: true, reason: 'script not run' })
    else log.warn(UNSETTLED[verb], { id: p.id, kind: p.kind, reason: 'script not run', err: r.message })
    return r.ok ? ok(t('approvals.notes.removed')) : bad(r.message)
  }

  return { approve, reject: p => unsettled(p, 'reject'), dismiss: p => unsettled(p, 'dismiss') }
}

// The same actions through dominusd, for a client of its API. Approving
// waits for approval.py, as the panel stays busy until it ends. A dismiss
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
