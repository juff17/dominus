import { Screen, go } from '../../api.ts'
import { useWatching } from './reports.ts'

export const LogsTab = { Live: 'live', Watchers: 'watchers' } as const
export type LogsTab = (typeof LogsTab)[keyof typeof LogsTab]
export function Tabs({ at }: { at: LogsTab }) {
  const { needs } = useWatching()
  return (
    <nav class="log-tabs" aria-label="Logs views">
      <button type="button" aria-current={at === LogsTab.Live ? 'page' : undefined} onClick={() => void go({ screen: Screen.Logs, tab: 'live' })}>
        Logs
      </button>
      <button type="button" aria-current={at === LogsTab.Watchers ? 'page' : undefined} onClick={() => void go({ screen: Screen.Logs, tab: 'watchers' })}>
        Watchers
        {needs > 0 && (
          <span class="log-count" title={`${needs} ${needs === 1 ? 'needs' : 'need'} you`}>
            {needs}
          </span>
        )}
      </button>
    </nav>
  )
}
