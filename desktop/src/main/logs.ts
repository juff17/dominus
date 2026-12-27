import type { ApiEvent } from '../../../backend/core/api.ts'
import { follow } from './api.ts'
import { ownedBy } from './owned.ts'

const MOST = 6
const streams = ownedBy<() => void>(stop => stop())

export function open(owner: number, id: string, place: string, onEvent: (e: ApiEvent) => void): void {
  close(owner, id)
  if (streams.count() >= MOST || place.length > 1000) {
    onEvent({ type: 'connection', data: { isUp: false, status: 429, err: 'Too many logs are open at once. Close one first' } })
    return
  }
  streams.set(owner, id, follow(onEvent, `/v1/logs/stream?place=${encodeURIComponent(place.toWellFormed())}`))
}

export const { close, closeOwned, closeAll } = streams
