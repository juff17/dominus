import { byId, idsOf } from '../../agents/owner.ts'
import type { Context } from '../../server/context.ts'
import { Problem } from '../../server/http.ts'
import type { Part } from '../../server/module.ts'
import { serving } from '../../server/serve.ts'
import type { Engine } from './engine.ts'
import { ProposeError } from './types.ts'
import { takeWithdrawals } from './left-withdrawals.ts'
import { WATCHED_API } from './watched-api.ts'
import { watched } from './watched.ts'

const LEFT_MS = 60_000
const serve = serving(WATCHED_API)

export function watchedRoutes(ctx: Context, engine: Pick<Engine, 'propose'>): Part {
  const store = watched()
  const sameAgent = (session: string): string[] => idsOf(byId(ctx.agents(), session) ?? { id: session })
  return {
    jobs: [
      {
        name: 'withdraw what watchers left',
        everyMs: LEFT_MS,
        firstMs: 0,
        run: () => {
          if (takeWithdrawals(store, ctx.log).length) ctx.publish()
        },
      },
    ],
    routes: [
      serve('GET /v1/watched/outcomes', ({ query: { pr, session }, answer }) => answer(200, { outcomes: store.outcomes(pr, sameAgent(session)), isRetryScheduled: store.isRetryScheduled(pr) })),

      serve('POST /v1/watched/outcomes/told', ({ body: { id, seen }, answer }) => answer(200, { isTold: store.told(id, seen) })),

      serve('POST /v1/watched/withdraw', ({ body, answer }) => {
        const gone = store.withdraw(body)
        if (gone.length) ctx.publish()
        return answer(200, { gone })
      }),

      serve('POST /v1/watched/follow', async ({ body: { session, pane, tmux, ...asked }, answer }) => {
        try {
          const { p } = await engine.propose({ kind: 'follow', ...asked }, { session, ids: sameAgent(session), pane, tmux })
          ctx.publish()
          return answer(201, { id: p.id })
        } catch (err) {
          throw err instanceof ProposeError ? new Problem(err.status, err.type, err.message) : err
        }
      }),
    ],
  }
}
