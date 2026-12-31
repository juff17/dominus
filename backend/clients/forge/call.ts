import { CLI, type ForgeId, jsonCall } from '../../core/forge.ts'
import { run } from '../../core/proc.ts'

const CALL_MS = 30_000

export type ForgeCall = (forge: ForgeId, host: string, path: string) => Promise<unknown>

export function forgeCall(timeoutMs = CALL_MS): ForgeCall {
  const json = jsonCall(run, timeoutMs)
  return (forge, host, path) => json([CLI[forge], 'api', '--hostname', host, path])
}
