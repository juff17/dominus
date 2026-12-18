import { useNav } from '../../api.ts'
import { Live } from './live.tsx'
import { Watchers } from './watchers.tsx'

export function Logs() {
  const { route } = useNav()
  return (
    <main class="log-screen" aria-label="Logs">
      {route.tab === 'watchers' ? <Watchers at={route.id ?? ''} /> : <Live />}
    </main>
  )
}
