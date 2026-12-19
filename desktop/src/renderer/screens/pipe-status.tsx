import { useState } from 'preact/hooks'
import type { Tally } from '../../../../backend/services/monitors/tally.ts'
import { act as send, useOnce } from '../api.ts'
import type { Pipeline } from './monitors.tsx'
import { type Act, actOf, callsOf, saidOf } from './pipe-act-model.ts'

type Props = { tally: Tally; pipes: readonly Pipeline[] }
const NAME: Record<Act['kind'], string> = { retry: 'Retry', undo: 'Undo', run: 'Run' }

export function PipeText({ tally, pipes }: Props) {
  const { text, color } = saidOf(tally, pipes)
  return (
    <span class="ellipsis" title={text} style={{ color }}>
      {text}
    </span>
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
  if (asked === key && isProduction)
    return (
      <fieldset class="pipe-ask" aria-label="Run on production?">
        <span class="pipe-ask-text">Run on production?</span>
        <button type="button" class="b b-line pipe-b" onClick={() => setAsked('')}>
          No
        </button>
        <button type="button" class="b b-peach pipe-b" disabled={busy} title={what} onClick={go}>
          Run it
        </button>
      </fieldset>
    )
  return (
    <button type="button" class={`b pipe-b ${act.kind === 'run' ? 'b-peach' : 'b-line'}`} disabled={busy} title={what} onClick={() => (isProduction ? ask?.(act) || setAsked(key) : go())}>
      {NAME[act.kind]}
    </button>
  )
}
