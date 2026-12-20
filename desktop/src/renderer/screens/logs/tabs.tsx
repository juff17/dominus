import { Screen, go } from '../../api.ts'
import { Pill } from '../../parts.tsx'
import { Tone, needsYou } from '../../states.ts'
import { useWatching } from './reports.ts'

export const LogsTab = { Live: 'live', Watchers: 'watchers' } as const
export type LogsTab = (typeof LogsTab)[keyof typeof LogsTab]
export function Tabs({ at }: { at: LogsTab }) {
  const { needs } = useWatching()
  return (
    <nav class="tabs log-tabs" aria-label="Logs views">
      <button type="button" class="tab" aria-current={at === LogsTab.Live ? 'page' : undefined} onClick={() => void go({ screen: Screen.Logs, tab: 'live' })}>
        Logs
      </button>
      <button type="button" class="tab" aria-current={at === LogsTab.Watchers ? 'page' : undefined} title={needs > 0 ? needsYou(needs) : undefined} onClick={() => void go({ screen: Screen.Logs, tab: 'watchers' })}>
        Watchers
        {needs > 0 && <Pill tone={Tone.Warn}>{needs}</Pill>}
      </button>
    </nav>
  )
}
