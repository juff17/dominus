import { useEffect, useRef } from 'preact/hooks'
import { send } from '../endpoints.ts'
import { useSync } from '../effects.ts'
import { isBoardDue } from './board-due.ts'

let askedAt = 0

export function useBoardRefresh(isShown: boolean, fetchedAt: number): void {
  const refresh = useRef(() => {})
  refresh.current = () => {
    const now = Date.now()
    if (!isShown || !isBoardDue(now, fetchedAt, askedAt)) return
    askedAt = now
    void send('POST /v1/tickets/refresh', { fresh: false })
  }
  useEffect(() => refresh.current(), [isShown])
  useSync(() => {
    const onFocus = () => refresh.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
}
