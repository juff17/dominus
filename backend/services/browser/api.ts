import * as z from 'zod'
import type { Api } from '../../server/endpoint.ts'

const MOST_INPUTS = 200
const KINDS = ['mouse', 'key', 'text', 'navigate', 'back', 'forward', 'reload', 'tab', 'dialog', 'size'] as const

const tag = 'Agents'
const params = { agentId: 'The agent’s session id' }

export const BROWSER_API = {
  'GET /v1/agents/{agentId}/browser/stream': {
    id: 'streamAgentBrowser', scope: 'local', tag, params,
    dependsOn: [],
    summary: 'Server-sent events of the agent’s own browser',
    description: 'A `text/event-stream` of an agent whose hasBrowser is true. `state` comes first and again on every change: `{isRunning, problem, tabs, tab, dialog}`, where tabs are `{id, title, url}`, tab is the one shown, dialog is `{kind, message}` or null and problem is `no-chrome`, `failed` or null. `frame` is the page as it now looks: `{data, width, height}`, a JPEG in base64 and the page’s size in CSS pixels. Watching doesn’t start the browser: the agent does, or a `navigate` input. An open stream keeps dominusd up.',
    replies: { 200: { says: 'The stream', types: ['text/event-stream'] } },
    refuses: [404],
  },
  'POST /v1/agents/{agentId}/browser/input': {
    id: 'sendAgentBrowserInput', scope: 'local', tag, params,
    summary: 'Clicks, keys and addresses for the agent’s own browser',
    description: 'Events apply in order. `size` sets the page’s size in CSS pixels (width, height) and the frames’ size in screen pixels (pixelWidth, pixelHeight). `navigate` takes an http or https address, or a host, and starts the browser if it isn’t running.',
    body: z.object({ events: z.array(z.looseObject({ type: z.enum(KINDS) })).max(MOST_INPUTS) }),
    replies: { 204: { says: 'Done' } },
    refuses: [404, 422, 503],
  },
} as const satisfies Api
