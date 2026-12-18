import { useState } from 'preact/hooks'
import { ago } from '../api.ts'
import { type Check, type CheckGroup, checksHead, checkText, type EventRow, eventCount, foldChecks, type Mark, pageOf, tagColor, tagLabel } from './event-history.ts'

const FIRST = 8
const STEP = 10

const MARK_COLOR: Record<Mark, string> = { '✓': 'var(--patina)', '✗': 'var(--red)', '⊘': 'var(--subtext0)', '⏳': 'var(--yellow)', '⏸': 'var(--mauve)', '': 'var(--subtext0)' }

const ROW = { display: 'grid', gridTemplateColumns: '56px 84px minmax(0,1fr)', gap: 10, alignItems: 'baseline', padding: '3px 0', fontSize: 12.5 }

function Marks({ checks }: { checks: readonly Check[] }) {
  const passed = checks.filter(c => c.mark === '✓').length
  const waiting = checks.filter(c => c.mark === '').length
  const rest = checks.filter(c => c.mark !== '✓' && c.mark !== '')
  return (
    <span class="mono sub" style={{ display: 'flex', flexWrap: 'wrap', gap: '3px 10px', fontSize: 11, lineHeight: '16px' }}>
      {passed > 0 && (
        <span>
          <span style={{ color: MARK_COLOR['✓'] }}>✓</span> {passed} passed
        </span>
      )}
      {rest.map(c => (
        <span key={c.name}>
          <span style={{ color: MARK_COLOR[c.mark] }}>{c.mark}</span> {c.name}
        </span>
      ))}
      {waiting > 0 && <span>{waiting} not started</span>}
    </span>
  )
}

function Checks({ g, isOpen, onToggle }: { g: CheckGroup; isOpen: boolean; onToggle: () => void }) {
  return (
    <li style={{ display: 'flex', flexDirection: 'column' }}>
      <button type="button" class="link" aria-expanded={isOpen} onClick={onToggle} style={{ ...ROW, width: '100%', cursor: 'pointer' }}>
        <span class="sub">{ago(g.at)}</span>
        <span class="mono ellipsis" style={{ fontSize: 11, fontWeight: 600, color: tagColor('stage') }}>
          {tagLabel('stage')}
        </span>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <span style={{ overflowWrap: 'anywhere' }}>
            <span class="sub" aria-hidden="true">
              {isOpen ? '▾' : '▸'}
            </span>{' '}
            {checksHead(g.checks)}
            <span class="sub">
              {' '}
              · {g.events.length} updates{g.sha && ` for ${g.sha}`}
            </span>
          </span>
          {g.checks.length > 0 && <Marks checks={g.checks} />}
        </span>
      </button>
      {isOpen && (
        <ul style={{ listStyle: 'none', margin: '0 0 4px 66px', padding: '0 0 0 10px', borderLeft: '1px solid var(--surface0)' }}>
          {g.events.map(e => (
            <li key={e.key} style={{ display: 'grid', gridTemplateColumns: '46px minmax(0,1fr)', gap: 10, fontSize: 12, padding: '1px 0' }}>
              <span class="sub">{ago(e.at)}</span>
              <span style={{ overflowWrap: 'anywhere' }}>{checkText(e.text)}</span>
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
  const n = eventCount(rows)
  const { visible, left, total } = pageOf(foldChecks(rows), shown)
  const toggle = (key: string) =>
    setOpen(was => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  return (
    <section aria-label="Events" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <h3 style={{ fontSize: 13 }}>
        Events{n > 0 && <span class="sub" style={{ fontWeight: 400 }}> · {n}</span>}
      </h3>
      {n === 0 ? (
        <span class="sub">Nothing yet.</span>
      ) : (
        <ul style={{ display: 'flex', flexDirection: 'column', listStyle: 'none', margin: 0, padding: 0 }}>
          {visible.map(r =>
            r.kind === 'checks' ? (
              <Checks key={r.key} g={r} isOpen={open.has(r.key)} onToggle={() => toggle(r.key)} />
            ) : r.kind === 'run' ? (
              <li key={r.key} class="sub" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0 4px', fontSize: 11.5 }}>
                <span class="grow" style={{ height: 1, background: 'var(--surface0)' }} />
                <span>
                  Run {r.run} · {r.reason} {ago(r.at)} ago
                </span>
                <span class="grow" style={{ height: 1, background: 'var(--surface0)' }} />
              </li>
            ) : (
              <li key={r.key} style={ROW}>
                <span class="sub">{ago(r.at)}</span>
                <span class="mono ellipsis" style={{ fontSize: 11, fontWeight: 600, color: tagColor(r.tag) }}>
                  {tagLabel(r.tag)}
                </span>
                <span style={{ overflowWrap: 'anywhere' }}>{r.text}</span>
              </li>
            ),
          )}
        </ul>
      )}
      {left > 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingTop: 6 }}>
          <button type="button" class="b b-line" style={{ color: 'var(--patina)', fontWeight: 600 }} onClick={() => setShown(s => s + STEP)}>
            Show {Math.min(STEP, left)} more
          </button>
          <span class="sub" style={{ fontSize: 12 }}>
            {left} older
          </span>
          {left > STEP && (
            <button type="button" class="link sub" style={{ fontSize: 12, textDecoration: 'underline', cursor: 'pointer' }} onClick={() => setShown(total)}>
              Show all
            </button>
          )}
        </div>
      ) : (
        total > FIRST && (
          <button type="button" class="link sub" style={{ alignSelf: 'flex-start', fontSize: 12, padding: '4px 0', cursor: 'pointer' }} onClick={() => setShown(FIRST)}>
            Show fewer
          </button>
        )
      )}
    </section>
  )
}
