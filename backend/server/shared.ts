import * as z from 'zod'

export const Scope = z.enum(['both', 'review', 'test']).describe('What a reviewer does: review and test, review only, or test only. Left out, the Settings choice tickets.review.scope').meta({ id: 'Scope' })

export const prNamed = { forge: z.enum(['gh', 'gl']), host: z.string(), repo: z.string(), number: z.int(), url: z.string(), title: z.string() }
