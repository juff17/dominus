import assert from 'node:assert/strict'
import { test } from 'node:test'

test('a pop-out never saves the Logs view, as every window shares one localStorage and it would overwrite the main window’s', async () => {
  const saved: string[] = []
  Object.assign(globalThis, { location: { hash: '#pop/page/logs' }, localStorage: { getItem: () => null, setItem: (key: string) => void saved.push(key) } })
  const { setLive } = await import('./state.ts')
  setLive({ isSplit: true })
  assert.deepEqual(saved, [])
})
