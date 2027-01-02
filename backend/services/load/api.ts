import * as z from 'zod'
import { type Api, filled } from '../../server/endpoint.ts'

export const LOAD_API = {
  'POST /v1/load/turns': {
    id: 'askTurn', scope: 'local', tag: 'Agents',
    summary: 'Ask whether an agent’s command may start, while Limit agents’ load is on',
    description: 'The turn hook asks again until the answer is yes. A turn nobody asks for again within 3 seconds is dropped, and after 5 minutes the answer is always yes.',
    body: z.object({ id: filled.describe('The same for every ask about one command'), command: z.string(), cwd: z.string() }),
    replies: { 200: { says: 'Whether it may start now', schema: z.object({ mayStart: z.boolean() }) } },
  },
} as const satisfies Api
