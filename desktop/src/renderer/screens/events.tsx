import { ago } from '../api.ts'
import { type EventRow, eventCount, tagColor, tagLabel } from './event-history.ts'

export function Events({ rows }: { rows: EventRow[] }) {
  const n = eventCount(rows)
  return (
    <section aria-label="Events" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <h3 style={{ fontSize: 13 }}>
        Events{n > 0 && <span class="sub" style={{ fontWeight: 400 }}> · {n}</span>}
      </h3>
      {n === 0 ? (
        <span class="sub">Nothing yet.</span>
      ) : (
        <ul style={{ display: 'flex', flexDirection: 'column', listStyle: 'none', margin: 0, padding: 0 }}>
          {rows.map(r =>
            r.kind === 'run' ? (
              <li key={r.key} class="sub" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0 4px', fontSize: 11.5 }}>
                <span class="grow" style={{ height: 1, background: 'var(--surface0)' }} />
                <span>
                  Run {r.run} · {r.reason} {ago(r.at)} ago
                </span>
                <span class="grow" style={{ height: 1, background: 'var(--surface0)' }} />
              </li>
            ) : (
              <li key={r.key} style={{ display: 'grid', gridTemplateColumns: '56px 84px minmax(0,1fr)', gap: 10, alignItems: 'baseline', padding: '3px 0', fontSize: 12.5 }}>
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
    </section>
  )
}
