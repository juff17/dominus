import type { ComponentChildren } from 'preact'
import type { Tally } from '../../../../backend/clients/forge/tally.ts'
import { Chevron } from '../icons.tsx'
import type { Pipeline } from '../../../../backend/services/monitors/api.ts'
import type { Act } from './pipe-act-model.ts'
import { PipeAct, PipeText } from './pipe-status.tsx'
import { OpenIcon, Wheel } from './wheel.tsx'
import { Ago } from '../parts.tsx'

type Props = {
  name: string
  data: Record<`data-${string}`, string>
  sub: ComponentChildren
  tally: Tally
  pipes: readonly Pipeline[]
  at: number | undefined
  full?: string
  url?: string
  run?: string
  fold?: { isOpen: boolean; toggle: () => void }
  ask?: (a: Act) => boolean
  after?: () => void
  actions?: ComponentChildren
  end?: ComponentChildren
  children?: ComponentChildren
}

export function PipelineRow({ name, data, sub, tally, pipes, at, full = name, url, run, fold, ask, after, actions, end, children }: Props) {
  return (
    <article class="pipe-card" aria-label={name} {...data}>
      <div class={`pipe-row${fold ? ' folds' : ''}`}>
        {fold && (
          <button type="button" class="link sub pipe-toggle" aria-label={`Jobs of ${name}`} aria-expanded={fold.isOpen} onClick={fold.toggle}>
            <Chevron isShut={!fold.isOpen} />
          </button>
        )}
        <span>
          <Wheel tally={tally} />
        </span>
        <span class="pipe-name">
          <span class="pipe-title">
            <b class="ellipsis" title={full}>
              {name}
            </b>
            {url && <OpenIcon url={url} label={`Open the pipeline of ${name}`} />}
          </span>
          <span class="sub ellipsis">{sub}</span>
        </span>
        <span class="pipe-said">
          <PipeText tally={tally} pipes={pipes} />
          {actions}
          <PipeAct tally={tally} pipes={pipes} ask={ask} after={after} />
        </span>
        {run !== undefined && <span class="mono sub ellipsis pipe-run">{run}</span>}
        <span class="age"><Ago at={at} /></span>
        {end}
      </div>
      {children}
    </article>
  )
}
