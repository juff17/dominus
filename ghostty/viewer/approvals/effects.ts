// What the approvals panel does to the world. approvalEffects() takes the
// world and what Monitors gives it as `io`, so tests can hand it fakes. It
// settles proposals and reads their diffs through dominusd's API.

import { type SpawnSyncReturns, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import type { Proposal } from '../../agents/proposals.ts'
import { type ProposalServices, changeOverApi, proposalsOverApi } from '../../services/proposals.ts'
import { type Caller, apiCaller } from '../../services/remote.ts'
import type { Result } from '../../services/result.ts'
import { noteOf } from '../shared/note.ts'
import { sessionOf } from '../../services/inbox/approvals.ts'
import type { Shown } from '../../services/navigate.ts'
import { parseDiff } from '../diff/diff.ts'
import { editorCommand } from '../../core/editor.ts'
import { openLink } from '../../core/links.ts'
import { type Approve, type Effect, type State, current, edited, openDiff, reload } from './state.ts'

const log = logger('approvals')

export type ApprovalsWorld = {
  api: Caller
  spawn: typeof spawn
}

// Monitors' part. emptied closes the panel once the last one shown was
// settled here; outside runs a program on the whole terminal.
export type ApprovalsIo = ApprovalsWorld & {
  proposals: () => Proposal[]
  // Reads them again now, from dominusd, before `proposals` is asked.
  fetch: () => Promise<void>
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

export const world = (): ApprovalsWorld => ({ api: apiCaller(), spawn })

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

// services/proposals.ts settles it; the panel says it's busy meanwhile,
// then shows how it went.
async function settle(c: Ctx, p: Proposal, doing: string, act: (svc: ProposalServices) => Promise<Result>): Promise<void> {
  const { s, io } = c
  s.busy = doing
  io.draw()
  let r: Result
  // Busy until the list is read again too: a key meanwhile would act on the
  // one just settled, and a reload by the timer would call it replaced.
  try {
    r = await act(proposalsOverApi(io.api))
    if (!c.closeAfter) await io.fetch()
  } finally {
    s.busy = ''
  }
  // run() closes it.
  if (c.closeAfter) return
  s.note = noteOf(r)
  // Only one that went through went as expected: one that failed because
  // it had gone (re-proposed, or settled from the tray) was replaced.
  refresh(c, r.isOk ? p.id : '')
  if (!s.list.length) io.emptied()
  io.draw()
}

async function approve(c: Ctx, e: Approve): Promise<void> {
  const p = e.p
  const busyAs = p.kind === 'push' && e.drop ? 'handBack' : BUSY_KINDS.has(p.kind) ? p.kind : 'approve'
  await settle(c, p, t(`approvals.busy.${busyAs}`), svc => svc.approve(p, { ...(e.body !== undefined ? { body: e.body } : {}), always: e.always, ...(e.drop ? { drop: e.drop } : {}) }))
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
    if (r.status === 0) {
      // The file as written is the body untouched, a newline at its end or
      // not: only words changed count as an edit.
      const back = readFileSync(file, 'utf8')
      return edited(s, p, back === `${text}\n` ? text : back.replace(/\n+$/, ''))
    }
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

// The files come with the first one's text, which shows open; another's is
// asked for as it's opened. git's complaint (a worktree that's gone) is the
// error, so it never reads as no changes.
async function openChange(c: Ctx, p: Proposal, commit: string, title: string): Promise<void> {
  const r = await changeOverApi(c.io.api, p, commit, '')
  const files = r.data?.files ?? []
  openDiff(c.s, { title, commit, files, ...(r.isOk ? {} : { error: r.message }) })
  if (files.length) await readOpen(c, p)
}

async function readOpen(c: Ctx, p: Proposal | null): Promise<void> {
  const d = c.s.diff
  if (!d?.open || !p) return
  const path = d.open
  const r = await changeOverApi(c.io.api, p, d.commit, path)
  // Another file was opened meanwhile.
  if (c.s.diff !== d || d.open !== path) return
  if (r.isOk) {
    d.rows = parseDiff(r.data?.diff ?? '')
    d.error = ''
  } else {
    log.warn('diff not read', { id: p.id, path, err: r.message })
    d.error = r.message
  }
}

async function runOne(c: Ctx, e: Effect): Promise<void> {
  switch (e.do) {
    case 'approve':
      await approve(c, e)
      break
    case 'reject':
      await settle(c, e.p, t('approvals.busy.reject'), svc => svc.reject(e.p))
      break
    case 'dismiss':
      await settle(c, e.p, t('approvals.busy.dismiss'), svc => svc.dismiss(e.p))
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
      await openChange(c, e.p, e.commit, e.title)
      break
    case 'diffFile':
      await readOpen(c, current(c.s))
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
