import * as z from 'zod'
import { How } from '../../agents/history.ts'
import type { Api } from '../../server/endpoint.ts'

const MOST_TYPED = 200

const FoundChat = z
  .object({
    id: z.string().describe('The agent’s id'),
    title: z.string(),
    repo: z.string(),
    at: z.number().describe('When its chat last changed'),
    how: z.enum(How).nullable().describe('How it ended, null while it is on the board'),
    said: z.string().describe('The part of the chat that matches, on one line'),
  })
  .meta({ id: 'FoundChat' })

export const SEARCH_API = {
  'GET /v1/search': {
    id: 'searchChats', scope: 'read', tag: 'History',
    dependsOn: ['search'],
    summary: 'Agents, running and past, by what you or they said, best match first',
    query: z.object({ q: z.string().max(MOST_TYPED).default('').describe('Words that must all be in the chat, in any order; each may be the start of a longer one. Empty finds nothing, and only brings the index up to date') }),
    replies: {
      200: {
        says: 'The 20 best matches',
        schema: z.object({ chats: z.array(FoundChat), isReading: z.boolean().describe('Chats are still being read, so more may match; this path’s version changes when it ends') }),
      },
    },
  },
} as const satisfies Api
