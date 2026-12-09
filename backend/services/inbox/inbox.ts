// The inbox the tray widget and the desktop app's tray route show: the
// rows (an agent that needs you, a monitor's alert, a proposal, a note),
// marking them seen, and a row's buttons. dominusd serves them; the tray
// command (tray/tray.ts) prints them as JSON for the widget.

import { markReviewed } from '../../agents/client.ts'
import type { Agent } from '../../agents/classify.ts'
import type { AgentdState } from '../../agents/tick.ts'
import { logger } from '../../core/log.ts'
import { expandHome } from '../../core/paths.ts'
import { t } from '../../core/text.ts'
import { load as settings } from '../../settings/settings.ts'
import { type Settings, row as settingRow } from '../../settings/catalog.ts'
import { readApprovals, readProposals } from '../../agents/proposals.ts'
import type { Result } from '../result.ts'
import { APPROVE_ACTIONS } from './approvals.ts'
import { type TrayItem, type TrayItems, dropNote, notified, readNotes, readSet, seenIds, trayItems, updateSet } from './items.ts'
import type { Row } from './rows.ts'

// Loaded only when an action runs, so a snapshot never loads them.
type Navigate = typeof import('../navigate.ts')
const go = async (...args: Parameters<Navigate['go']>) => (await import('../navigate.ts')).go(...args)

const log = logger('tray')

// How a row's Allow or Deny answers: dominusd passes the agent services its
// API answers with, so one prompt has one set of double-press guards
// whichever client pressed. On its own (tests) it makes one set, once.
export type Answer = (a: Agent, allow: boolean) => Promise<Result>

let here: Promise<Answer> | null = null
function answerHere(): Promise<Answer> {
  here ??= (async () => {
    const [{ agentServices }, { tmuxOf }, { run }, { processes }, { markStopped }, { spawn }, paths] = await Promise.all([
      import('../agents.ts'),
      import('../../core/tmux.ts'),
      import('../../core/proc.ts'),
      import('../../core/procfs.ts'),
      import('../../agents/client.ts'),
      import('node:child_process'),
      import('../../core/paths.ts'),
    ])
    const { tabs } = tmuxOf({ log })
    return agentServices({ run, tabs, spawn: (cmd, args, opts) => spawn(cmd, args, opts), claude: paths.claudeBin(), claudeDir: paths.CLAUDE_DIR, agents: () => [], now: Date.now, log, processes, kill: (pid, signal) => process.kill(pid, signal), markStopped }).answer
  })()
  return here
}

// Read by main.qml's setting().
export type WidgetSettings = {
  count: Settings['tray.count']
  ring: boolean
  desktop: boolean
  soundYou: boolean
  soundBroke: boolean
  sound: Settings['tray.sound']
  soundFile: string
  quiet: boolean
  flashMs: number
  foldDone: boolean
  messageMs: number
  pollMs: number
  inboxWidth: number
  inboxHeight: number
}

// Read by the widget's reply.js and main.qml. `stale` is why the rows may be
// out of date, which the widget says while it still shows them.
export type Snapshot = { at: number } & TrayItems & { stale?: string; settings: WidgetSettings }

export type ActResult = { ok: boolean; message: string; raise?: boolean; layout?: string }

// The widget has no settings of its own; it takes the tray's from here.
export function widgetSettings(): WidgetSettings {
  const s = settings()
  return {
    count: s['tray.count'],
    ring: s['tray.ring'],
    desktop: s['tray.desktop'],
    soundYou: s['tray.soundYou'],
    soundBroke: s['tray.soundBroke'],
    // A custom sound with no file set plays the default one.
    ...(s['tray.sound'] === 'custom'
      ? { sound: settingRow('tray.sound').default, soundFile: s['tray.soundFile'] && expandHome(s['tray.soundFile']) }
      : { sound: s['tray.sound'], soundFile: '' }),
    quiet: s['tray.quiet'],
    flashMs: s['tray.flash'] * 1000,
    foldDone: s['tray.foldDone'],
    messageMs: s['tray.messageSecs'] * 1000,
    pollMs: s['tray.pollSecs'] * 1000,
    inboxWidth: s['tray.inboxWidth'],
    inboxHeight: s['tray.inboxHeight'],
  }
}

// How long since the watch's last step before the rows count as stale: a
// few ticks, so one slow tick (a tmux call that hung a while) doesn't.
const BEHIND_MS = 10_000

// Why the watch isn't keeping the rows current, or ''.
export function staleness(steppedAt: number, now = Date.now()): string {
  const behind = now - steppedAt
  return behind > BEHIND_MS ? t('tray.stale.behind', { secs: Math.round(behind / 1000) }) : ''
}

// `notify` claims each new row for this caller (items.ts notified): a
// cache that hands one snapshot to several widgets claims for each itself.
export function snapshot(state: AgentdState | null, steppedAt: number, notify = true): Snapshot {
  const { items, ...rest } = trayItems(state?.agents ?? [], readSet('seen'), readSet('dismissed'), readNotes(), readProposals())
  const stale = staleness(steppedAt)
  return { at: state?.at ?? 0, ...rest, items: notify ? notified(items) : items, ...(stale ? { stale } : {}), settings: widgetSettings() }
}

// ------------------------------------------------------------ actions

export const fail = (message: string): ActResult => ({ ok: false, message })
const unknownAction = (action: string): ActResult => fail(t('tray.act.unknownAction', { action }))
const dismissedOk = (): ActResult => ({ ok: true, message: t('tray.act.dismissed') })
const offers = (it: Row, action: string): boolean => it.actions.some(x => x === action)
const isNote = (it: Row): boolean => it.id.startsWith('n:')

async function actOnApproval(action: string, it: Row, approval: string): Promise<ActResult> {
  const p = readApprovals().find(x => x.id === approval)
  if (!p) return fail(t('tray.act.approvalGone'))
  // The desktop app's Approvals shows the proposal whole, to read or edit.
  if (action === 'edit' || action === 'review') return (await import('../navigate.ts')).openDesktop()
  // x on a waiting proposal turns it down, so its session hears of it.
  const svc = (await import('../proposals.ts')).proposalServices()
  const said = (r: Result): ActResult => ({ ok: r.isOk, message: r.message })
  // A notice is only read, never rejected: dismissing it takes it away.
  if (action === 'skip' || (action === 'dismiss' && p.status === 'pending' && p.kind !== 'notice')) return said(await svc.reject(p))
  if (action === 'dismiss') return said(await svc.dismiss(p))
  if (!APPROVE_ACTIONS.has(action)) return unknownAction(action)
  // Only the row's own approve button approves it: the row leaves one out
  // when the tray can't show the proposal whole, and that must hold however
  // the action was asked for.
  if (!offers(it, action)) return fail(t('tray.act.noButton', { action }))
  return said(await svc.approve(p))
}

async function answer(it: Row, a: Agent, allow: boolean, answering?: Answer): Promise<ActResult> {
  if (!offers(it, allow ? 'allow' : 'deny')) return fail(t('tray.act.notPermission'))
  const r = await (answering ?? (await answerHere()))(a, allow)
  return { ok: r.isOk, message: r.message }
}

// A monitor's alert row; its Watch row is mw:.
const isAlert = (it: Row): boolean => it.id.startsWith('m:')

// The review mark is one per session, and the watch reads it for the Done row
// and for every one of the session's monitor alerts, so only the last thing
// to see there writes it: a Done row, or the session's only alert still
// listed. Any other row is only hidden.
const reviews = (it: TrayItem, items: readonly TrayItem[]): boolean =>
  it.section === 'done' || (isAlert(it) && !items.some(x => x.id !== it.id && x.agent === it.agent && isAlert(x)))

type Acting = { it: TrayItem; a: Agent; agents: readonly Agent[]; items: readonly TrayItem[]; answer?: Answer }
const ACTS: Record<string, (x: Acting) => Promise<ActResult> | ActResult> = {
  dismiss: ({ it, a, agents, items }) => {
    // Every id here is an agent's row, <kind>:<session id>:…, kept while its
    // session lives: a row only hidden for now (a monitor behind a prompt)
    // must stay dismissed when it's back, and the file still stays small.
    const sessions = new Set(agents.map(x => x.id))
    updateSet('dismissed', ids => [...[...ids].filter(x => sessions.has(x.split(':')[1] ?? '')), it.id])
    if (reviews(it, items)) markReviewed(a.id)
    return dismissedOk()
  },
  allow: ({ it, a, answer: by }) => answer(it, a, true, by),
  deny: ({ it, a, answer: by }) => answer(it, a, false, by),
  go: async ({ it, a }) => {
    // Reviewed only once you're there: a Go that went nowhere leaves it as it was.
    const r = await go(a)
    if (r.ok && isNote(it)) dropNote(it)
    if (r.ok && it.section !== 'work') markReviewed(a.id)
    return r
  },
}

// Whether `action` on row `id` answers a prompt or settles a proposal: what
// a token needs the approve scope for. Going to it, or opening a proposal to
// read, doesn't.
export function approves(action: string, id: string, agents: readonly Agent[]): boolean {
  if (action === 'allow' || action === 'deny') return true
  if (action === 'go' || action === 'edit' || action === 'review') return false
  const it = trayItems(agents, new Set(), new Set(), readNotes(), readProposals()).items.find(i => i.id === id)
  return Boolean(it?.approval)
}

export async function act(action: string, id: string, agents: readonly Agent[], answering?: Answer): Promise<ActResult> {
  const started = performance.now()
  try {
    const r = await actOn(action, id, agents, answering)
    log.info('action ran', { action, id, ok: r.ok, message: r.message, ms: Math.round(performance.now() - started) })
    return r
  } catch (err) {
    log.error('action failed', { action, id, ms: Math.round(performance.now() - started), err })
    throw err
  }
}

async function actOn(action: string, id: string, agents: readonly Agent[], answering?: Answer): Promise<ActResult> {
  const dismissed = readSet('dismissed')
  const items = trayItems(agents, new Set(), dismissed, readNotes(), readProposals()).items
  const it = items.find(i => i.id === id)
  if (!it) return fail(dismissed.has(id) ? t('tray.act.itemGone') : gone(id, items, agents))
  if (it.approval && action !== 'go') return actOnApproval(action, it, it.approval)
  if (isNote(it) && action === 'dismiss') {
    dropNote(it)
    return dismissedOk()
  }
  const a = agents.find(x => x.id === it.agent)
  // Nothing to record it against: it goes with its session, so say that
  // rather than "Dismissed" with the row still there.
  if (!a) return fail(t('tray.act.sessionGone'))
  return Object.hasOwn(ACTS, action) ? ACTS[action]({ it, a, agents, items, answer: answering }) : unknownAction(action)
}

// Most ids end in the time their row's state began, so a click that lands
// after the agent moved on misses its row: say that, rather than that it's
// gone.
function gone(id: string, items: readonly TrayItem[], agents: readonly Agent[]): string {
  const stem = id.replace(/:\d+$/, '')
  if (stem === id) return t('tray.act.itemGone')
  if (items.some(i => i.id.replace(/:\d+$/, '') === stem)) return t('tray.act.changed')
  const a = agents.find(x => x.id === stem.split(':')[1])
  return a ? t('tray.act.movedOn', { title: a.title }) : t('tray.act.itemGone')
}

// Marks the rows listed now as seen: those named in `shown`, or every one.
// Worked out under the lock, so another widget's seen written meanwhile
// isn't lost.
export function markSeen(shown: readonly string[], agents: readonly Agent[]): number {
  const listed = trayItems(agents, new Set(), readSet('dismissed'), readNotes(), readProposals()).items.map(it => it.id)
  let count = 0
  updateSet('seen', before => {
    const ids = seenIds(listed, before, shown.length ? new Set(shown) : undefined)
    count = ids.length
    return ids
  })
  log.info('items seen', { count, shown: shown.length || undefined })
  return count
}
