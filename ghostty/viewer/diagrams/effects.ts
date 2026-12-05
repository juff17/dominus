// What dv reads from and writes to the world. tmux comes in through `io`, so
// tests can hand it a fake. dv reads before it goes on, so its runs are
// synchronous.

import { existsSync } from 'node:fs'

import { errCode, errorMessage, logger } from '../../core/log.ts'
import type { SyncRunner } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import { failing } from '../logging.ts'
import { captureWindow } from '../../tui/backdrop.ts'
import { type PaneState, diagramKey, dropTab, jobFile, newestPane, paneFile, paneState, reread, tabTitle } from './diagram.ts'
import { askClose, closing, fromEarlierServer, idOf, takesCloses, withoutClosing } from '../../services/diagrams.ts'
import { type DiagramState, type Size, diagram, select } from './state.ts'
import { readJson, writeAtomic } from '../../core/json.ts'
import { CELL_ARGS, parseCell } from '../../core/tmux.ts'

const log = logger('diagrams')

export type DiagramsIo = { run: SyncRunner; schedule: () => void; say: (text: string) => void }

export type DiagramEffects = {
  readCell: () => void
  readState: () => void
  captureBackdrop: (size: Size) => void
  closeTab: (i: number) => void
}

// `server` is the followed tab server's start time, when tmux said.
type Source = { file: string; title: string; gone: boolean; server?: string }
const GONE: Source = { file: '', title: '', gone: true }

const noPanes = (): PaneState => ({ diagrams: [], current: 0 })

export function diagramEffects(s: DiagramState, io: DiagramsIo): DiagramEffects {
  const { config: c } = s
  // The followed tab is read on every change event: its failure is logged as it starts.
  const reads = failing(log)
  const tmux = (args: string[]) => io.run(['tmux', ...args])

  // tmux may not answer the cell size query, but it knows the size itself.
  function readCell(): void {
    if (!process.env.TMUX) return
    const r = tmux(CELL_ARGS)
    // An older tmux without the formats; the size query or the default stands.
    if (!r.ok) {
      log.warn('cell size unread', { exit: r.exit, err: r.err })
      return
    }
    s.cell = parseCell(r) ?? s.cell
  }

  function source(): Source {
    if (!c.follows) return { file: newestPane(c.panes), title: '', gone: false }
    if (c.job) return { file: jobFile(c.panes, c.job), title: c.jobTitle, gone: false }
    const [socket, target] = c.pinPane ? [c.pinSocket, c.pinPane] : [c.tabsSocket, `${c.tabsSession}:`]
    const r = tmux(['-L', socket, 'display', '-p', '-t', target, '#{pane_id}\t#{b:pane_current_path}\t#{window_index}\t#{window_name}\t#{start_time}'])
    if (!r.ok) {
      reads.failed('tab', 'followed tab unreadable', { cmd: ['tmux', '-L', socket, 'display', '-t', target], exit: r.exit, err: r.err })
      return GONE
    }
    reads.ok('tab')
    const [pane = '', dir = '', tab = '', name = '', server = ''] = r.out.replace(/\n$/, '').split('\t')
    if (!pane) return GONE
    return { file: paneFile(c.panes, socket, pane), title: tabTitle(dir, tab, name), gone: false, server }
  }

  function readPaneFile(path: string): PaneState | undefined {
    const r = readJson(path)
    if (!r.found) {
      // Read while Claude Code was still writing it, which is expected and
      // passes: the next change event reads it whole.
      log.debug('pane file unreadable', { path, err: errorMessage(r.err) })
      return undefined
    }
    const list = paneState(r.value)
    if (!list) log.warn('pane file unreadable', { path, err: 'not a pane file' })
    return list
  }

  function readState(): void {
    const from = source()
    s.paneFile = from.file
    s.tabTitle = from.title
    s.gone = from.gone
    // A file an earlier tab server's session left (its pane number reused)
    // isn't this tab's.
    if (!s.paneFile || !existsSync(s.paneFile) || fromEarlierServer(s.paneFile, from.server ?? '')) {
      const had = s.list.diagrams.length > 0
      s.list = noPanes()
      s.stateFile = ''
      if (had) select(s, 0)
      io.schedule()
      return
    }
    const read = readPaneFile(s.paneFile)
    const next = read && withoutClosing(read, waitingCloses(s.paneFile))
    if (!next) {
      // The list read last is another tab's: shown under this tab's title, a
      // close would write it into this tab's file. None shows until this
      // file reads whole, and that read still counts as the switch.
      if (s.paneFile !== s.stateFile) {
        s.list = noPanes()
        s.stateFile = ''
        select(s, 0)
      }
      io.schedule()
      return
    }
    const to = reread(s.list, next, s.index, s.paneFile !== s.stateFile)
    s.list = next
    s.stateFile = s.paneFile
    if (to !== undefined) select(s, to)
    io.schedule()
  }

  // When tmux can't say, as when the window closed meanwhile, the frame sits
  // on a blank screen.
  function captureBackdrop(size: Size): void {
    if (!c.frame) return
    s.backdrop = captureWindow(c.under, size.cols, size.rows, io.run, why => log.warn('backdrop not captured', { id: c.under, ...why }))
  }

  function waitingCloses(file: string): Set<string> {
    try {
      return closing(file)
    } catch (err) {
      log.warn('closes unreadable', { path: file, err: errorMessage(err) })
      return new Set()
    }
  }

  // A diagram with an id is closed by asking the mod (services/diagrams.ts
  // askClose), which takes it on its next change; meanwhile dv and dominusd
  // leave it out. A file the mod removed as its session ended asks nothing.
  function closeTab(i: number): void {
    const shut = s.list.diagrams[i]
    if (!s.paneFile || !shut || s.stateFile !== s.paneFile) return
    const id = idOf(shut)
    if (!id || !takesCloses(s.list)) {
      rewriteClose(i)
      return
    }
    const { title } = shut
    if (!existsSync(s.paneFile)) {
      log.warn('diagram not closed', { path: s.paneFile, index: i, title, err: 'pane file gone' })
      return
    }
    try {
      askClose(s.paneFile, id)
    } catch (err) {
      log.error('close not asked', { path: s.paneFile, index: i, err: errorMessage(err), stack: err instanceof Error ? err.stack : undefined })
      const code = errCode(err)
      io.say(t('diagrams.notClosed', { title, err: typeof code === 'string' ? code : errorMessage(err) }))
      return
    }
    // The list as the next read will give it (the mod's current kept), and
    // dv's own selection apart from it, so that read doesn't jump.
    const keep = dropTab(s.list, i, s.index).current
    s.list = withoutClosing(s.list, new Set([id]))
    log.info('diagram closed', { path: s.paneFile, index: i, title })
    select(s, keep)
    io.schedule()
  }

  // An older mod takes no close requests: the pane file is rewritten, read
  // again first and the diagram dropped by its key, as the mod may have
  // added one since dv's last read.
  function rewriteClose(i: number): void {
    const closing = s.list.diagrams[i]
    if (!closing) return
    const { title } = closing
    const fresh = readPaneFile(s.paneFile)
    const at = fresh ? fresh.diagrams.findIndex(d => diagramKey(d) === diagramKey(closing)) : -1
    if (!fresh || at < 0) {
      log.warn('diagram not closed', { path: s.paneFile, index: i, title, err: fresh ? 'gone from the pane file' : 'pane file unreadable' })
      return
    }
    const showing = diagram(s)
    const index = showing ? fresh.diagrams.findIndex(d => diagramKey(d) === diagramKey(showing)) : -1
    const next = dropTab(fresh, at, index < 0 ? at : index)
    try {
      writeAtomic(s.paneFile, JSON.stringify(next))
    } catch (err) {
      log.error('pane file not written', { path: s.paneFile, index: i, err: errorMessage(err), stack: err instanceof Error ? err.stack : undefined })
      const code = errCode(err)
      io.say(t('diagrams.notClosed', { title, err: typeof code === 'string' ? code : errorMessage(err) }))
      return
    }
    s.list = next
    log.info('diagram closed', { path: s.paneFile, index: i, title })
    select(s, next.current)
    io.schedule()
  }

  return { readCell, readState, captureBackdrop, closeTab }
}
