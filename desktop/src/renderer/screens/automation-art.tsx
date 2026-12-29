import { ICON, Icon } from '../icons.tsx'
import { Tone, colorOf } from '../states.ts'
import { type Answer, Picks, type Topic } from './automation-model.ts'

const FACE = {
  me: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.5 20c.8-3.8 3.8-5.5 7.5-5.5s6.7 1.7 7.5 5.5',
  all: 'M9 5a3.3 3.3 0 1 0 0 6.6A3.3 3.3 0 0 0 9 5zM3 19c.5-3.3 3-5 6-5s5.5 1.7 6 5M15.5 5.3a3.3 3.3 0 0 1 0 6M17.5 14.3c2 .6 3.2 2.2 3.5 4.7',
  bot: 'M5 9h14v10H5zM12 9V5M9.5 13v2M14.5 13v2M2.5 13v2M21.5 13v2',
}
const FIELD: Record<string, string> = {
  age: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
  how: 'M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17v3h3l5.5-5.5a4 4 0 0 0 5.2-5.2L15 12l-3-3z',
  may: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  env: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.6 2.6 2.6 14.4 0 17M12 3.5c-2.6 2.6-2.6 14.4 0 17',
}
const MARK: Record<Answer, string> = {
  off: 'M6 1.7a4.3 4.3 0 1 0 0 8.6a4.3 4.3 0 1 0 0-8.6z',
  ask: 'M6 1.8l4.6 8.2H1.4z',
  agent: 'M6 1.2l4.8 4.8L6 10.8 1.2 6z',
  on: 'M7 .8L2.2 6.9h3.2L4.8 11.2 9.8 5H6.5z',
  auto: 'M7 .8L2.2 6.9h3.2L4.8 11.2 9.8 5H6.5z',
}
const HUES = ['var(--violet)', 'var(--violet)', 'var(--sky)', 'var(--yellow)', 'var(--pink)']
const TOPS = [14, 10, 7, 11, 8, 13]

export const Mark = ({ answer }: { answer: Answer }) => (
  <svg class="auto-mark" data-answer={answer} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d={MARK[answer]} />
  </svg>
)

export const FieldIcon = ({ id, size = 14 }: { id: string; size?: number }) => (FIELD[id] ? <Icon d={FIELD[id]} size={size} /> : null)

const hueOf = (name: string): string => HUES[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % HUES.length]

function iconOf(o: Topic, which: string): string {
  if (o.pick === Picks.Repos) return ICON.folder
  if (which === o.first?.value) return FACE.me
  if (which === o.last?.value) return FACE.all
  return which.endsWith('[bot]') ? FACE.bot : ''
}

export function Face({ o, which, name, at, of }: { o: Topic; which: string; name: string; at: number; of: number }) {
  if (o.pick === Picks.Columns)
    return (
      <svg class="auto-spot" width="28" height="18" viewBox="0 0 28 18" aria-hidden="true">
        {Array.from({ length: of }, (_, i) => (
          <rect key={i} class={i === at ? 'here' : ''} x={(i * 28) / of} y="2" width={Math.min(5, 28 / of - 1.5)} height={TOPS[i % TOPS.length]} />
        ))}
      </svg>
    )
  const icon = iconOf(o, which)
  const hue = which === o.first?.value ? colorOf(Tone.Accent) : icon ? colorOf(Tone.Quiet) : hueOf(name)
  return (
    <span class="auto-face" aria-hidden="true" style={{ color: hue, background: `color-mix(in srgb, ${hue} 15%, transparent)` }}>
      {icon ? <Icon d={icon} size={16} /> : name.slice(0, 2).toUpperCase()}
    </span>
  )
}
