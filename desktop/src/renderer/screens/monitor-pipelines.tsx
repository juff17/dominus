import { sameUrl } from '../../../../backend/core/pr-label.ts'
import type { Tally } from '../../../../backend/services/monitors/tally.ts'
import { ago, useApi } from '../api.ts'
import type { Pipe } from './monitor-pipelines-model.ts'
import type { PipeList, Pipeline, PrList } from './monitors.tsx'
import { pipesAt } from './pipe-act-model.ts'
import { PipeAct, PipeText } from './pipe-status.tsx'
import { sumOf, tallyOfChecks, tallyOfPr } from './wheel-model.ts'
import { Wheel } from './wheel.tsx'

function Row({ p, tally, pipes }: { p: Pipe; tally: Tally; pipes: readonly Pipeline[] }) {
  return (
    <article class="pipe-row" aria-label={p.name} data-pipe={p.key}>
      <Wheel tally={tally} />
      <span class="pipe-name">
        <b class="ellipsis" title={p.name}>
          {p.name}
        </b>
        <span class="mono sub ellipsis">{p.sha}</span>
      </span>
      <span class="pipe-said">
        <PipeText tally={tally} pipes={pipes} />
        <PipeAct tally={tally} pipes={pipes} />
      </span>
      <span class="sub pipe-age">{ago(p.at)}</span>
    </article>
  )
}

export function Pipelines({ pipes, url }: { pipes: Pipe[]; url: string }) {
  const listed = useApi<PipeList>('/v1/pipelines').data?.pipelines ?? []
  const prs = useApi<PrList>('/v1/prs').data?.prs
  const pr = url ? prs?.find(p => sameUrl(p.url) === sameUrl(url)) : undefined
  return (
    <section class="pipe-rows" aria-label="Pipelines">
      <h3>Pipelines</h3>
      {pipes.map(p => {
        const found = pipesAt(listed, p.sha)
        const own = p.key.startsWith('pr:') && pr ? tallyOfPr(pr.pipeline) : null
        const known = found.flatMap(x => (x.tally ? [x.tally] : []))
        return <Row key={p.key} p={p} pipes={found} tally={own ?? (known.length ? sumOf(known) : tallyOfChecks(p.checks))} />
      })}
    </section>
  )
}
