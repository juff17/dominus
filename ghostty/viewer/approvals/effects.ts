// What the approvals panel does to the world. approvalEffects() takes the
// world and what Monitors gives it as `io`, so tests can hand it fakes.

import { type SpawnSyncReturns, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { runSync } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import { set as setSetting } from '../../settings/settings.ts'
import { type ApprovalResult, type Proposal, runApproval } from '../../agents/proposals.ts'
import { sessionOf } from '../../tray/approvals.ts'
import type { Shown } from '../../tray/navigate.ts'
import { type DiffFile, parseDiff, parseNameStatus, parseNumstat } from '../diff/diff.ts'
import { editorCommand } from '../shared/editor.ts'
import { openLink } from '../shared/links.ts'
import { type AlwaysSetting, type Approve, type Effect, type State, alwaysSetting, current, edited, openDiff, reload } from './state.ts'

const log = logger('approvals')

// err is git's first line of complaint.
export type GitAnswer = { out: string } | { err: string; exit: number | null }

export type ApprovalsWorld = {
  git: (cwd: string, args: string[]) => GitAnswer
  runApproval: (p: Proposal, args: string[]) => Promise<ApprovalResult>
  setSetting: (key: AlwaysSetting[0], value: AlwaysSetting[1]) => void
  spawn: typeof spawn
}

// Monitors' part. emptied closes the panel once the last one shown was
// settled here; outside runs a program on the whole terminal.
export type ApprovalsIo = ApprovalsWorld & {
  proposals: () => Proposal[]
  agents: () => readonly Agent[]
  go: (a: Agent) => Promise<Shown>
  draw: () => void
  quit: () => void
  emptied: () => void
  outside: (cmd: string, args: string[]) => SpawnSyncReturns<Buffer>
}

export type ApprovalsEffects = {
  // Never rejects: what fails is logged and shown in the panel's note.
  run: (e: Effect) => Promise<void>
  refresh: (settled?: string) => void
  closeWhenDone: () => void
}

// A failure is handed back for the caller to log and show.
const git = (cwd: string, args: string[]): GitAnswer => {
  const r = runSync(['git', '-C', cwd, ...args], { maxBuffer: 1 << 26 })
  return r.ok ? { out: r.out } : { err: r.err.split('\n')[0], exit: r.exit }
}

export const world = (): ApprovalsWorld => ({
  git,
  runApproval: (p, args) => runApproval(p, args),
  setSetting: (key, value) => {
    setSetting(key, value)
  },
  spawn,
})

type Verb = 'approve' | 'reject' | 'dismiss'
const SETTLED: Record<Verb, string> = { approve: 'proposal approved', reject: 'proposal rejected', dismiss: 'proposal dismissed' }
const UNSETTLED: Record<Verb, string> = { approve: 'proposal approve failed', reject: 'proposal reject failed', dismiss: 'proposal dismiss failed' }
// The kinds with a busy text of their own.
const BUSY_KINDS = new Set(['reply', 'comment', 'jira', 'push', 'retry', 'manual'])

// closeAfter: a close key came while a proposal was settling, so Monitors
// closes once it's done.
type Ctx = { s: State; io: ApprovalsIo; closeAfter: boolean }

const refresh = ({ s, io }: Ctx, settled = ''): void => reload(s, io.proposals(), settled)

// The first close key while a proposal settles closes Monitors once it's
// done, a second closes it now, without waiting to hear how it went.
function closeWhenDone(c: Ctx): void {
  const id = current(c.s)?.id
  if (c.closeAfter) {
    log.warn('popup closed while settling', { id })
    c.io.quit()
    return
  }
  c.closeAfter = true
  log.info('popup close deferred', { id })
  // So the key doesn't look ignored. Going to a session has no busy text of
  // its own to add to.
  const closes = t('approvals.notes.closesWhenDone')
  c.s.busy = c.s.busy ? `${c.s.busy} · ${closes}` : closes
  c.io.draw()
}

// `unsaved` is why A's "always" wasn't saved, which the result's note
// carries so it isn't lost under it. approval.py failing to run at all
// reads as a failed result, so the panel never stays busy.
async function settle(c: Ctx, p: Proposal, verb: Verb, extra: string[], doing: string, unsaved = ''): Promise<void> {
  const { s, io } = c
  s.busy = doing
  io.draw()
  const started = performance.now()
  let r: ApprovalResult
  try {
    r = await io.runApproval(p, [verb, p.id, ...extra])
  } catch (err) {
    r = { ok: false, message: errorMessage(err) }
  } finally {
    s.busy = ''
  }
  const fields = { id: p.id, kind: p.kind, ok: r.ok, ms: Math.round(performance.now() - started), drop: extra.filter(a => a === '--drop').length || undefined }
  if (r.ok) log.info(SETTLED[verb], fields)
  else log.warn(UNSETTLED[verb], { ...fields, err: r.message })
  // run() closes it, once approve() has cleaned up after it.
  if (c.closeAfter) return
  const said = r.message || t(r.ok ? 'approvals.notes.done' : 'approvals.notes.failed')
  s.note = { text: unsaved ? `${said} · ${unsaved}` : said, tone: r.ok && !unsaved ? 'ok' : 'bad' }
  // Only one that went through went as expected: one that failed because
  // it had gone (re-proposed, or settled from the tray) was replaced.
  refresh(c, r.ok ? p.id : '')
  if (!s.list.length) io.emptied()
  io.draw()
}

// Returns why it wasn't saved, or ''. A kind Settings has no setting for
// fails as set() fails on a key it doesn't know.
function saveAlways({ io }: Ctx, p: Proposal): string {
  const setting = alwaysSetting(p)
  const [key, value] = setting ?? [`approvals.${p.kind}`, 'auto']
  try {
    if (!setting) throw new Error(`Not a value for ${key}: ${JSON.stringify(value)}`)
    io.setSetting(setting[0], setting[1])
    log.info('setting changed', { key, value, id: p.id })
    return ''
  } catch (err) {
    log.warn('setting change failed', { key, value, err: errorMessage(err) })
    return t('approvals.notes.settingNotSaved', { err: errorMessage(err) })
  }
}

// An edited reply goes to approval.py in a file of its own, removed however
// the approval went. A reply that can't be written isn't approved at all,
// since approval.py would post the unedited one.
async function approve(c: Ctx, e: Approve): Promise<void> {
  const p = e.p
  const extra: string[] = []
  let dir = ''
  try {
    if (e.body !== undefined) {
      try {
        dir = mkdtempSync(join(tmpdir(), 'approval-'))
        writeFileSync(join(dir, 'body.txt'), e.body)
      } catch (err) {
        log.error('reply not written', { id: p.id, path: dir, err: errorMessage(err) })
        c.s.note = { text: t('approvals.notes.notWritten', { err: errorMessage(err) }), tone: 'bad' }
        return
      }
      extra.push('--body-file', join(dir, 'body.txt'))
    }
    const unsaved = e.always ? saveAlways(c, p) : ''
    for (const sha of e.drop ?? []) extra.push('--drop', sha)
    const busyAs = p.kind === 'push' && e.drop ? 'handBack' : BUSY_KINDS.has(p.kind) ? p.kind : 'approve'
    await settle(c, p, 'approve', extra, t(`approvals.busy.${busyAs}`), unsaved)
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
}

async function goTo({ s, io }: Ctx, p: Proposal): Promise<boolean> {
  const a = sessionOf(p, io.agents())
  if (!a) {
    log.warn('session gone', { id: p.id })
    s.note = { text: t('approvals.notes.sessionGone'), tone: 'bad' }
    return false
  }
  const r = await io.go(a)
  if (r.ok) {
    log.info('went to session', { id: p.id, agent: a.id })
    io.quit()
    return true
  }
  log.warn('session not opened', { id: p.id, agent: a.id, err: r.message })
  s.note = { text: r.message, tone: 'bad' }
  return false
}

// Returns the approval when Settings say to post an edit at once. The file
// goes however the editor went.
function editInEditor(c: Ctx, p: Proposal, text: string): Approve | undefined {
  const { s, io } = c
  let dir = ''
  try {
    dir = mkdtempSync(join(tmpdir(), 'approval-'))
    const file = join(dir, 'reply.md')
    writeFileSync(file, `${text}\n`)
    const ed = editorCommand(file)
    const r = io.outside(ed.cmd, ed.args)
    if (r.status === 0) return edited(s, p, readFileSync(file, 'utf8').replace(/\n+$/, ''))
    log.warn('editor failed', { id: p.id, cmd: [ed.editor], exit: r.status, err: r.error?.message })
    s.note = { text: t('approvals.notes.editorFailed', { exit: String(r.status) }), tone: 'bad' }
  } catch (err) {
    log.error('reply not edited', { id: p.id, path: dir, err: errorMessage(err) })
    s.note = { text: t('approvals.notes.notWritten', { err: errorMessage(err) }), tone: 'bad' }
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
  return undefined
}

function open({ s, io }: Ctx, p: Proposal, url: string): void {
  openLink(
    {
      spawn: io.spawn,
      log,
      opened: () => {
        s.note = { text: t('approvals.notes.opened', { url }), tone: 'ok' }
      },
      failed: () => {
        s.note = { text: t('approvals.notes.noOpener', { url }), tone: 'bad' }
        io.draw()
      },
    },
    url,
    { id: p.id },
  )
}

// Throws, so a worktree that's gone never reads as no changes.
function gitOut({ io }: Ctx, p: Proposal, args: string[]): string {
  const cwd = String(p.worktree)
  const r = io.git(cwd, args)
  if ('out' in r) return r.out
  log.error('git failed', { id: p.id, cmd: ['git', '-C', cwd, ...args], exit: r.exit, err: r.err })
  throw new Error(r.err)
}

function diffFiles(c: Ctx, p: Proposal, from: string, to: string): { files: DiffFile[]; error?: string } {
  try {
    const counts = parseNumstat(gitOut(c, p, ['diff', '--numstat', '-M', '-z', from, to]))
    const files = parseNameStatus(gitOut(c, p, ['diff', '--name-status', '-M', '-z', from, to])).map(f => ({ ...f, ...counts.get(f.path) }))
    return { files }
  } catch (err) {
    return { files: [], error: errorMessage(err) }
  }
}

function readOpen(c: Ctx, p: Proposal | null): void {
  const d = c.s.diff
  const f = d?.files.find(x => x.path === d.open)
  if (!d || !f || !p) return
  try {
    d.rows = parseDiff(gitOut(c, p, ['diff', '-M', '--no-color', '--no-ext-diff', d.from, d.to, '--', f.path, ...(f.old ? [f.old] : [])]))
    d.error = ''
  } catch (err) {
    d.error = errorMessage(err)
  }
}

async function runOne(c: Ctx, e: Effect): Promise<void> {
  switch (e.do) {
    case 'approve':
      await approve(c, e)
      break
    case 'reject':
    case 'dismiss':
      await settle(c, e.p, e.do, [], t(`approvals.busy.${e.do}`))
      break
    case 'go':
      if (await goTo(c, e.p)) return
      break
    case 'editor': {
      const next = editInEditor(c, e.p, e.text)
      if (next) return runOne(c, next)
      break
    }
    case 'open':
      open(c, e.p, e.url)
      break
    case 'diff':
      openDiff(c.s, { title: e.title, from: e.from, to: e.to, ...diffFiles(c, e.p, e.from, e.to) })
      readOpen(c, e.p)
      break
    case 'diffFile':
      readOpen(c, current(c.s))
      break
  }
  if (c.closeAfter) {
    c.io.quit()
    return
  }
  c.io.draw()
}

// Monitors runs these without waiting (void), so nothing may escape as an
// unhandled rejection: what's left is logged and shown here.
async function run(c: Ctx, e: Effect): Promise<void> {
  try {
    await runOne(c, e)
  } catch (err) {
    log.error('approval effect failed', { do: e.do, id: 'p' in e ? e.p.id : undefined, err: errorMessage(err) })
    c.s.busy = ''
    c.s.note = { text: t('approvals.notes.notDone', { err: errorMessage(err) }), tone: 'bad' }
    c.io.draw()
  }
}

export function approvalEffects(s: State, io: ApprovalsIo): ApprovalsEffects {
  const c: Ctx = { s, io, closeAfter: false }
  return {
    run: e => run(c, e),
    refresh: settled => refresh(c, settled),
    closeWhenDone: () => closeWhenDone(c),
  }
}
