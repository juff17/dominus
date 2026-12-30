import type { ApiEvent } from '../../../backend/core/api.ts'
import { follow } from './api.ts'
import { ownedBy } from './owned.ts'

const streams = ownedBy<() => void>(stop => stop())

export function open(owner: number, agentId: string, onEvent: (e: ApiEvent) => void): void {
  close(owner, agentId)
  streams.set(owner, agentId, follow(onEvent, `/v1/agents/${encodeURIComponent(agentId.toWellFormed())}/browser/stream`))
}

export const { close, closeOwned, closeAll } = streams
