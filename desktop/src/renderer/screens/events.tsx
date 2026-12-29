import { useState } from 'preact/hooks'
import { ago } from '../api.ts'
import { STATE, type Tone, colorOf } from '../states.ts'
import { Ink } from '../parts.tsx'
import { Chevron, Glyph, Marked } from '../icons.tsx'
import type { Mark } from '../marks.ts'
import { Empty } from '../ui.tsx'
import { type Check, type CheckGroup, checksHead, checkText, type EventRow, eventCount, foldChecks, type Mark as CheckMark, pageOf, tagColor, tagLabel } from './event-history.ts'

const FIRST = 8
const STEP = 10

const MARK: Record<CheckMark, { glyph?: Mark; tone: Tone }> = {
  '✓': STATE.done,
  '✗': STATE.failed,
  '⊘': { glyph: '⊘', tone: 'quiet' },
  '⏳': STATE.working,
  '⏸': { glyph: '⏸', tone: 'warn' },
  '': { tone: 'quiet' },
}

const MarkOf = ({ mark }: { mark: CheckMark }) => {
  const { glyph, tone } = MARK[mark]
  return <Ink color={colorOf(tone)}>{glyph && <Glyph mark={glyph} size={12} />}</Ink>
}

const EventTag = ({ tag, text }: { tag: string; text?: string }) => (
  <Ink class="mono ellipsis event-tag" color={tagColor(tag, text)}>
    {tagLabel(tag)}
  </Ink>
)

function Marks({ checks }: { checks: readonly Check[] }) {
  const passed = checks.filter(c => c.mark === '✓').length
  const waiting = checks.filter(c => c.mark === '').length
  const rest = checks.filter(c => c.mark !== '✓' && c.mark !== '')
  return (
    <span class="mono sub event-marks">
      {passed > 0 && (
        <span>
          <MarkOf mark="✓" /> {passed} passed
        </span>
      )}
      {rest.map(c => (
        <span key={c.name}>
          <MarkOf mark={c.mark} /> {c.name}
        </span>
      ))}
      {waiting > 0 && <span>{waiting} not started</span>}
    </span>
  )
}

function Checks({ g, isOpen, onToggle }: { g: CheckGroup; isOpen: boolean; onToggle: () => void }) {
  return (
    <li data-row>
      <button type="button" class="link event" aria-expanded={isOpen} onClick={onToggle}>
        <span class="age">{ago(g.at)}</span>
        <EventTag tag="stage" />
        <span class="event-checks">
          <span class="event-head">
            <Chevron isShut={!isOpen} size={12} />
            <span>
              {checksHead(g.checks)}
              <span class="sub">
                {' '}
                · {g.events.length} updates{g.sha && ` for ${g.sha}`}
              </span>
            </span>
          </span>
          {g.checks.length > 0 && <Marks checks={g.checks} />}
        </span>
      </button>
      {isOpen && (
        <ul class="event-updates">
          {g.events.map(e => (
            <li key={e.key}>
              <span class="age">{ago(e.at)}</span>
              <span>{checkText(e.text)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

export function Events({ rows }: { rows: EventRow[] }) {
  const [shown, setShown] = useState(FIRST)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const { visible, left, total } = pageOf(foldChecks(rows), shown)
  const toggle = (key: string) =>
    setOpen(was => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  if (!eventCount(rows))
    return (
      <div class="events">
        <Empty isSmall>Nothing yet.</Empty>
      </div>
    )
  return (
    <div class="events">
      <ul>
        {visible.map(r =>
          r.kind === 'checks' ? (
            <Checks key={r.key} g={r} isOpen={open.has(r.key)} onToggle={() => toggle(r.key)} />
          ) : r.kind === 'run' ? (
            <li key={r.key} data-row class="sub event-run">
              Run {r.run} · {r.reason} {ago(r.at)} ago
            </li>
          ) : (
            <li key={r.key} data-row class="event">
              <span class="age">{ago(r.at)}</span>
              <EventTag tag={r.tag} text={r.text} />
              <span>
                <Marked>{r.text.replaceAll('⏳', STATE.working.glyph)}</Marked>
              </span>
            </li>
          ),
        )}
      </ul>
      {left > 0 ? (
        <div data-row class="events-more">
          <button type="button" class="link more-btn" onClick={() => setShown(s => s + STEP)}>
            Show {Math.min(STEP, left)} more
          </button>
          {left > STEP && (
            <button type="button" class="link more-btn" onClick={() => setShown(total)}>
              Show all {total}
            </button>
          )}
        </div>
      ) : (
        total > FIRST && (
          <div class="events-more">
            <button type="button" class="link more-btn" onClick={() => setShown(FIRST)}>
              Show fewer
            </button>
          </div>
        )
      )}
    </div>
  )
}
