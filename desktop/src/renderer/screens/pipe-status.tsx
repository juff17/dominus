import { useState } from 'preact/hooks'
import type { Tally } from '../../../../backend/clients/forge/tally.ts'
import { useOnce } from '../api.ts'
import { actOn } from '../endpoints.ts'
import { Tone } from '../states.ts'
import type { Pipeline } from '../../../../backend/services/monitors/api.ts'
import { Ink } from '../parts.tsx'
import { type Act, actOf, type PipeCall, callsOf, saidOf } from './pipe-act-model.ts'
import { Button } from '../button.tsx'

export const pipeCall = (c: PipeCall) => ('proposalId' in c ? actOn('POST /v1/proposals/{proposalId}/reject', { proposalId: c.proposalId }) : actOn('POST /v1/pipelines/{pipelineKey}/actions', { pipelineKey: c.pipelineKey }, c.body))

type Props = { tally: Tally; pipes: readonly Pipeline[] }
const NAME: Record<Act['kind'], string> = { retry: 'Retry', undo: 'Undo', run: 'Run' }

export function PipeText({ tally, pipes }: Props) {
  const { text, tone } = saidOf(tally, pipes)
  return (
    <Ink class="ellipsis" title={text} tone={tone}>
      {text}
    </Ink>
  )
}

export function AskProduction({ busy, title, isSmall, no, yes }: { busy: boolean; title?: string; isSmall?: boolean; no: () => void; yes: () => void }) {
  const size = isSmall ? 'small' : undefined
  return (
    <fieldset class="pipe-ask" aria-label="Run on production?">
      <span class="pipe-ask-text in-tone" data-tone={Tone.Warn}>
        Run on production?
      </span>
      <Button size={size} onClick={no}>
        No
      </Button>
      <Button kind="run" size={size} disabled={busy} title={title} onClick={yes}>
        Run it
      </Button>
    </fieldset>
  )
}

export function PipeAct({ tally, pipes, prUrl, ask, after }: Props & { prUrl?: string; ask?: (a: Act) => boolean; after?: () => void }) {
  const [asked, setAsked] = useState('')
  const [busy, once] = useOnce()
  const act = actOf(tally, pipes)
  if (!act) return null
  const what = saidOf(tally, pipes).text
  const calls = callsOf(act, prUrl)
  const key = JSON.stringify(calls)
  const go = () =>
    void once(async () => {
      setAsked('')
      for (const c of calls) await pipeCall(c)
      after?.()
    })
  const isProduction = act.kind !== 'undo' && act.isProduction
  if (asked === key && isProduction) return <AskProduction isSmall busy={busy} title={what} no={() => setAsked('')} yes={go} />
  return (
    <Button kind={act.kind === 'run' ? 'run' : undefined} size="small" disabled={busy} title={what} onClick={() => (isProduction ? ask?.(act) || setAsked(key) : go())}>
      {NAME[act.kind]}
    </Button>
  )
}
