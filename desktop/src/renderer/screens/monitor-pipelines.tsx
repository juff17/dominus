import { sameUrl } from '../../../../backend/core/pr-label.ts'
import { useGotCurrent, useGotLast } from '../endpoints.ts'
import type { Pipe } from './monitor-pipelines-model.ts'
import { isHeadOf, pipesAt } from './pipe-act-model.ts'
import { PipelineRow } from './pipeline-row.tsx'
import { sumOf, tallyOfChecks, tallyOfPr } from './wheel-model.ts'

export function Pipelines({ pipes, url }: { pipes: Pipe[]; url: string }) {
  const listed = useGotCurrent('GET /v1/pipelines').data?.pipelines ?? []
  const prs = useGotLast('GET /v1/prs').data?.prs
  const pr = url ? prs?.find(p => sameUrl(p.url) === sameUrl(url)) : undefined
  return (
    <section class="pipe-rows" aria-label="Pipelines">
      <h3 class="sect">Pipelines</h3>
      {pipes.map(p => {
        const its = p.key.startsWith('pr:') ? pr : undefined
        const own = its ? tallyOfPr(its.pipeline) : null
        const found = pipesAt(listed, p.sha).filter(x => !its || isHeadOf(its, x))
        const known = found.flatMap(x => (x.tally ? [x.tally] : []))
        return <PipelineRow key={p.key} data={{ 'data-pipe': p.key }} name={p.name} sub={<span class="mono">{p.sha}</span>} at={p.at} pipes={found} tally={own ?? (known.length ? sumOf(known) : tallyOfChecks(p.checks))} />
      })}
    </section>
  )
}
