import { useState } from 'preact/hooks'
import { D, ago, opened } from '../api.ts'
import { stageOf } from '../stage-look.ts'
import { type Pipe, checkState, statusOf } from './monitor-pipelines-model.ts'

const SECTION_KEY = 'dominus.monitors.pipelines'
const CHECKS_KEY = 'dominus.monitors.checks'

function useFold(key: string): [boolean, () => void] {
  const [isOpen, setOpen] = useState(() => localStorage.getItem(key) !== 'closed')
  const toggle = () => {
    localStorage.setItem(key, isOpen ? 'closed' : 'open')
    setOpen(!isOpen)
  }
  return [isOpen, toggle]
}

const caret = (isOpen: boolean) => (
  <span class="sub" aria-hidden="true">
    {isOpen ? '▾' : '▸'}
  </span>
)

function Card({ p, isOpen, onToggle }: { p: Pipe; isOpen: boolean; onToggle: () => void }) {
  const status = statusOf(p.checks)
  return (
    <article class="pipe-card" aria-label={p.name} data-pipe={p.key}>
      <button type="button" class="link pipe-head" aria-expanded={isOpen} onClick={onToggle}>
        {caret(isOpen)}
        <span class="pipe-name">
          <b class="ellipsis" title={p.name}>
            {p.name}
          </b>
          <span class="sub mono" style={{ fontSize: 11.5 }}>
            {p.sha}
          </span>
        </span>
        <span class="pipe-chips" aria-hidden="true">
          {p.checks.map(c => {
            const [glyph, color, wash] = stageOf(checkState(c))
            return (
              <span key={c.name} class="pipe-chip" title={`${c.name}: ${checkState(c)}`} style={{ background: wash, color }}>
                {glyph}
              </span>
            )
          })}
        </span>
        <span class="pipe-text" style={{ color: stageOf(status.state)[1] }}>
          {status.text}
        </span>
        <span class="sub" style={{ fontSize: 12 }}>
          {ago(p.at)}
        </span>
      </button>
      {isOpen && p.checks.length > 0 && (
        <ul class="pipe-checks">
          {p.checks.map(c => {
            const state = checkState(c)
            const [glyph, color] = stageOf(state)
            return (
              <li key={c.name}>
                <span aria-hidden="true" style={{ color, fontWeight: 700 }}>
                  {glyph}
                </span>
                <span class="mono ellipsis" title={c.name}>
                  {c.name}
                </span>
                {c.url && (
                  <button type="button" class="link sub" onClick={() => void D().open.url(c.url).then(opened)}>
                    Job ↗
                  </button>
                )}
                <span style={{ color: state === 'failed' || state === 'manual' ? color : 'var(--subtext0)' }}>{state === 'pending' ? 'not started' : state === 'manual' ? 'waits for you' : state}</span>
              </li>
            )
          })}
        </ul>
      )}
    </article>
  )
}

export function Pipelines({ pipes }: { pipes: Pipe[] }) {
  const [isOpen, toggle] = useFold(SECTION_KEY)
  const [isFirstOpen, toggleFirst] = useFold(CHECKS_KEY)
  const [others, setOthers] = useState<ReadonlySet<string>>(new Set())
  const toggleOther = (key: string) =>
    setOthers(was => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const [first] = pipes
  const status = statusOf(first.checks)
  return (
    <section aria-label="Pipelines" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h3 style={{ fontSize: 13 }}>
        <button type="button" class="link pipe-fold" aria-expanded={isOpen} onClick={toggle}>
          {caret(isOpen)} Pipelines
          {!isOpen && (
            <span class="ellipsis" style={{ fontWeight: 400, fontSize: 12.5 }}>
              <span class="sub">{first.name} · </span>
              <span style={{ color: stageOf(status.state)[1] }}>{status.text}</span>
            </span>
          )}
        </button>
      </h3>
      {isOpen && pipes.map((p, i) => <Card key={p.key} p={p} isOpen={i ? others.has(p.key) : isFirstOpen} onToggle={i ? () => toggleOther(p.key) : toggleFirst} />)}
    </section>
  )
}
