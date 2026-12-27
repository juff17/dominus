import { useState } from 'preact/hooks'
import type { Tally } from '../../../../backend/services/monitors/tally.ts'
import { act as send, useOnce } from '../api.ts'
import { Tone } from '../states.ts'
import type { Pipeline } from './monitors.tsx'
import { Ink } from '../parts.tsx'
import { type Act, actOf, callsOf, saidOf } from './pipe-act-model.ts'

type Props = { tally: Tally; pipes: readonly Pipeline[] }
const NAME: Record<Act['kind'], string> = { retry: 'Retry', undo: 'Undo', run: 'Run' }

export function PipeText({ tally, pipes }: Props) {
  const { text, color } = saidOf(tally, pipes)
  return (
    <Ink class="ellipsis" title={text} color={color}>
      {text}
    </Ink>
  )
}

export function AskProduction({ busy, title, isSmall, no, yes }: { busy: boolean; title?: string; isSmall?: boolean; no: () => void; yes: () => void }) {
  const size = isSmall ? ' b-small' : ''
  return (
    <fieldset class="pipe-ask" aria-label="Run on production?">
      <span class="pipe-ask-text in-tone" data-tone={Tone.Warn}>
        Run on production?
      </span>
      <button type="button" class={`b b-line${size}`} onClick={no}>
        No
      </button>
      <button type="button" class={`b b-warn${size}`} disabled={busy} title={title} onClick={yes}>
        Run it
      </button>
    </fieldset>
  )
}

export function PipeAct({ tally, pipes, ask, after }: Props & { ask?: (a: Act) => boolean; after?: () => void }) {
  const [asked, setAsked] = useState('')
  const [busy, once] = useOnce()
  const act = actOf(tally, pipes)
  if (!act) return null
  const what = saidOf(tally, pipes).text
  const calls = callsOf(act)
  const key = calls.join(' ')
  const go = () =>
    void once(async () => {
      setAsked('')
      for (const path of calls) await send('POST', path)
      after?.()
    })
  const isProduction = act.kind !== 'undo' && act.isProduction
  if (asked === key && isProduction) return <AskProduction isSmall busy={busy} title={what} no={() => setAsked('')} yes={go} />
  return (
    <button type="button" class={`b b-small ${act.kind === 'run' ? 'b-warn' : 'b-line'}`} disabled={busy} title={what} onClick={() => (isProduction ? ask?.(act) || setAsked(key) : go())}>
      {NAME[act.kind]}
    </button>
  )
}
