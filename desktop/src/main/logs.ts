import type { ApiEvent } from '../../../backend/core/api.ts'
import { follow } from './api.ts'

const MOST = 6
const streams = new Map<string, () => void>()

export function open(id: string, place: string, onEvent: (e: ApiEvent) => void): void {
  close(id)
  if (streams.size >= MOST || place.length > 1000) {
    onEvent({ type: 'connection', data: { isUp: false, status: 429, err: 'Too many logs are open at once. Close one first' } })
    return
  }
  streams.set(id, follow(onEvent, `/v1/logs/stream?place=${encodeURIComponent(place)}`))
}

export function close(id: string): void {
  streams.get(id)?.()
  streams.delete(id)
}

export function closeAll(): void {
  for (const id of [...streams.keys()]) close(id)
}
