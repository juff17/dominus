import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const LOOK_MS = 25

export async function stays(what: string, holds: () => unknown, ms: number): Promise<void> {
  const end = performance.now() + ms
  let isLast = false
  while (true) {
    assert.ok(await holds(), `it did not stay so: ${what}`)
    if (isLast) return
    await sleep(Math.max(0, Math.min(LOOK_MS, end - performance.now())))
    isLast = performance.now() >= end
  }
}
