import type { Chrome } from '../../backend/services/browser/chrome.ts'

type Message = { id: number; method: string; params: Record<string, unknown>; sessionId?: string }

export function fakeChrome() {
  const got: Message[] = []
  let say: (message: string) => void = () => {}
  let exit: () => void = () => {}
  let sessions = 0
  const held = new Set<string>()
  const emit = (method: string, params: object, sessionId?: string) => say(JSON.stringify({ method, params, sessionId }))
  const page = (targetId: string, more: object = {}) => emit('Target.targetCreated', { targetInfo: { targetId, type: 'page', title: targetId, url: `https://example.com/${targetId}`, ...more } }, 'browser')
  const answer = (m: Message): object => {
    if (m.method === 'Target.attachToBrowserTarget') return { sessionId: 'browser' }
    if (m.method === 'Target.attachToTarget') return { sessionId: `view-${++sessions}` }
    if (m.method === 'Target.createTarget') return { targetId: 'made' }
    return {}
  }
  const chrome: Chrome = {
    send: text => {
      const m = JSON.parse(text) as Message
      got.push(m)
      if (held.has(m.method)) return
      queueMicrotask(() => {
        if (m.method === 'Target.attachToTarget') emit('Target.attachedToTarget', { sessionId: `view-${sessions + 1}`, targetInfo: { targetId: m.params.targetId, type: 'page' } }, 'browser')
        say(JSON.stringify({ id: m.id, result: answer(m), sessionId: m.sessionId }))
        if (m.method === 'Target.setDiscoverTargets') page('one')
      })
    },
    listen: (onMessage, onExit) => {
      say = onMessage
      exit = onExit
    },
    close: async () => {
      await null
      exit()
    },
  }
  return { chrome, got, emit, page, die: () => exit(), hold: (method: string) => held.add(method), sent: (method: string) => got.filter(m => m.method === method) }
}
