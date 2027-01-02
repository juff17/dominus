import type { DismissedStart, HeldStart, Holds } from '../../agents/holds.ts'
import { rec, records, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { tilde } from '../../core/paths.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'

const HELD_AGAIN_MS = 3 * 60_000

type LostWorld = {
  holds: Pick<Holds, 'starts' | 'dismissed' | 'restore' | 'giveUp' | 'onChange'>
  file: string
  note: (title: string, message: string) => void
  later: (run: () => void, ms: number) => void
  log: Pick<Logger, 'info' | 'warn' | 'error'>
}

const savedOf = (v: unknown): { starts: HeldStart[]; dismissed: DismissedStart[] } => ({
  starts: records(rec(v).starts).flatMap(s => (str(s.key) && str(s.title) ? [{ key: str(s.key), title: str(s.title), folder: str(s.folder) }] : [])),
  dismissed: records(rec(v).dismissed).flatMap(s => (str(s.key) && str(s.folder) ? [{ key: str(s.key), folder: str(s.folder) }] : [])),
})

export function noteLostStarts({ holds, file, note, later, log }: LostWorld): void {
  const save = (): void => {
    try {
      writeStateFile(file, { starts: holds.starts(), dismissed: holds.dismissed() })
    } catch (err) {
      log.error('held starts not written', { path: file, err: errorMessage(err) })
    }
  }
  const { starts: before, dismissed } = readStateFile({ file, parse: savedOf, log, unreadable: 'held starts unreadable' })
  holds.restore(before, dismissed)
  holds.onChange(save)
  if (!before.length) return
  later(() => {
    const lost = holds.giveUp()
    if (!lost.length) return
    log.warn('held starts lost in a restart', { n: lost.length, ids: lost.map(s => s.key) })
    try {
      for (const [folder, starts] of Map.groupBy(lost, s => s.folder)) note(t('agents.trust.lostTitle', { n: starts.length }), t('agents.trust.lost', { folder: tilde(folder), titles: starts.map(s => s.title).join(', ') }))
      save()
    } catch (err) {
      log.error('lost starts not noted', { n: lost.length, err: errorMessage(err) })
    }
  }, HELD_AGAIN_MS)
}
