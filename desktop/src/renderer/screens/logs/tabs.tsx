import { go } from '../../api.ts'
import { useWatching } from './reports.ts'

export function Tabs({ at }: { at: 'live' | 'watchers' }) {
  const { needs } = useWatching()
  return (
    <nav class="log-tabs" aria-label="Logs views">
      <button type="button" aria-current={at === 'live' ? 'page' : undefined} onClick={() => void go({ screen: 'logs', tab: 'live' })}>
        Logs
      </button>
      <button type="button" aria-current={at === 'watchers' ? 'page' : undefined} onClick={() => void go({ screen: 'logs', tab: 'watchers' })}>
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
