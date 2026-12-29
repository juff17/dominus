import { Screen, go } from '../../api.ts'
import { Tabs } from '../../parts.tsx'
import { Tone, needsYou } from '../../states.ts'
import { useWatching } from './reports.ts'

export const LogsTab = { Live: 'live', Watchers: 'watchers' } as const
export type LogsTab = (typeof LogsTab)[keyof typeof LogsTab]
export function LogsTabs({ at }: { at: LogsTab }) {
  const { needs } = useWatching()
  return (
    <Tabs
      label="Logs views"
      class="log-tabs"
      at={at}
      tabs={[
        { id: LogsTab.Live, name: 'Logs' },
        { id: LogsTab.Watchers, name: 'Watchers', count: needs || undefined, tone: Tone.Warn, title: needs > 0 ? needsYou(needs) : undefined },
      ]}
      onPick={id => void go({ screen: Screen.Logs, tab: id })}
    />
  )
}
