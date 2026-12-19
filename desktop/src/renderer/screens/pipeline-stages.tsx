import type { Pipeline } from './monitors.tsx'

const HOLLOW = 'var(--surface2)'
const SQUARE: Record<string, readonly [fill: string, edge: string]> = {
  passed: ['var(--green)', 'var(--green)'],
  failed: ['var(--red)', 'var(--red)'],
  running: ['transparent', 'var(--blue)'],
  manual: ['var(--peach)', 'var(--peach)'],
}

export const Stages = ({ p }: { p: Pipeline }) => (
  <span class="pl-sq" role="img" aria-label={`Stages: ${p.stages.map(s => `${s.name} ${s.state}`).join(', ')}`}>
    {p.stages.map(s => {
      const [background, borderColor] = SQUARE[s.state] ?? ['transparent', HOLLOW]
      return <span key={s.name} title={`${s.name}: ${s.state}`} style={{ background, borderColor }} />
    })}
  </span>
)
