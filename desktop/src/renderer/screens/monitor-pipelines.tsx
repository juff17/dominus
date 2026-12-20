import { sameUrl } from '../../../../backend/core/pr-label.ts'
import { useApi } from '../api.ts'
import type { Pipe } from './monitor-pipelines-model.ts'
import type { PipeList, PrList } from './monitors.tsx'
import { pipesAt } from './pipe-act-model.ts'
import { PipelineRow } from './pipeline-row.tsx'
import { sumOf, tallyOfChecks, tallyOfPr } from './wheel-model.ts'

export function Pipelines({ pipes, url }: { pipes: Pipe[]; url: string }) {
  const listed = useApi<PipeList>('/v1/pipelines').data?.pipelines ?? []
  const prs = useApi<PrList>('/v1/prs').data?.prs
  const pr = url ? prs?.find(p => sameUrl(p.url) === sameUrl(url)) : undefined
  return (
    <section class="pipe-rows" aria-label="Pipelines">
      <h3 class="sect">Pipelines</h3>
      {pipes.map(p => {
        const found = pipesAt(listed, p.sha)
        const own = p.key.startsWith('pr:') && pr ? tallyOfPr(pr.pipeline) : null
        const known = found.flatMap(x => (x.tally ? [x.tally] : []))
        return <PipelineRow key={p.key} data={{ 'data-pipe': p.key }} name={p.name} sub={<span class="mono">{p.sha}</span>} at={p.at} pipes={found} tally={own ?? (known.length ? sumOf(known) : tallyOfChecks(p.checks))} />
      })}
    </section>
  )
}
