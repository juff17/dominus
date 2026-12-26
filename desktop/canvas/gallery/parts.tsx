import type { ComponentChildren } from 'preact'
export type Cell = { name: string; code: string; use?: string; show: ComponentChildren; isWide?: boolean }
export type Story = { title: string; from: string; use: string; width?: number; cells?: Cell[]; body?: () => ComponentChildren }
export const cell = (name: string, code: string, show: ComponentChildren, use = '', isWide = false): Cell => ({ name, code, show, use, isWide })
export function Sheet({ s }: { s: Story }) {
  return (
    <div class="gal" style={{ width: s.width ?? 1000, padding: 28, background: 'var(--bg)', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <header style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <h1>{s.title}</h1>
        <p style={{ margin: 0, maxWidth: 820, lineHeight: '19px', color: 'var(--soft)' }}>{s.use}</p>
        <span class="mono sub" style={{ fontSize: 'var(--text-xs)' }}>{s.from}</span>
      </header>
      {s.body?.()}
      {s.cells && (
        <div style={{ borderTop: '1px solid var(--raised)' }}>
          {s.cells.map((c, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: c.isWide ? 'minmax(0, 1fr)' : '330px minmax(0, 1fr)', gap: c.isWide ? 10 : 24, alignItems: 'center', padding: '14px 0', borderBottom: '1px solid var(--hairline)' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontWeight: 600 }}>{c.name}</span>
                <span class="mono" style={{ fontSize: 'var(--text-xs)', lineHeight: '16px', color: 'var(--accent)', overflowWrap: 'anywhere' }}>{c.code}</span>
                {c.use && <span class="sub" style={{ fontSize: 'var(--text-sm)', lineHeight: '17px' }}>{c.use}</span>}
              </div>
              <div style={{ minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>{c.show}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
