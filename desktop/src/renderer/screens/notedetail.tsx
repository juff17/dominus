import { type ComponentChildren, Fragment } from 'preact'
import { useState } from 'preact/hooks'
import { D, type Note, act, ago, currentNav, enc, go, openAgent, opened, useLive } from '../api.ts'
import { ICON, Icon, NOTE } from '../ui.tsx'

export const NOTE_ID = 'note:'

const linkLabel = (url: string): string => {
  if (url.includes('/merge_requests/')) return 'MR ↗'
  if (/\/pull\/\d/.test(url)) return 'PR ↗'
  if (/\/jobs?\/\d/.test(url)) return 'Job ↗'
  if (/\/(actions\/runs|pipelines)\/\d/.test(url)) return 'Pipeline ↗'
  return 'Link ↗'
}

export function NoteDetail({ note, notes }: { note: Note; notes: Note[] }) {
  const { snapshot } = useLive()
  const agent = snapshot?.agents.find(a => a.id === note.agentId)
  const [busy, setBusy] = useState(false)
  const i = notes.findIndex(n => n.file === note.file)
  const drop = () => act('DELETE', `/v1/notes/${enc(note.file)}`)
  const dismiss = async () => {
    setBusy(true)
    try {
      if (!(await drop()).isOk) return
      if (currentNav().route.screen !== 'approvals') return
      const after = notes[i + 1] ?? notes[i - 1]
      void go({ screen: 'approvals', id: after && after.file !== note.file ? `${NOTE_ID}${after.file}` : undefined })
    } finally {
      setBusy(false)
    }
  }
  const goTo = () => {
    if (!agent) return
    void openAgent(agent).then(isOpen => {
      if (isOpen) void drop()
    })
  }
  const visit = (url: string) => void D().open.url(url).then(opened)
  const step = (to: Note | undefined) => go({ screen: 'approvals', id: to ? `${NOTE_ID}${to.file}` : undefined })
  const link = note.url ? (
    <button type="button" class="link" style={{ color: 'var(--sky)', textAlign: 'left', overflowWrap: 'anywhere' }} onClick={() => visit(note.url as string)}>
      {note.url}
    </button>
  ) : null
  const rows: { label: string; value: ComponentChildren; isMono?: boolean }[] = [
    { label: 'From', value: agent?.title ?? 'Its session has ended' },
    { label: 'About', value: note.title },
    { label: 'Session', value: note.session, isMono: true },
    { label: 'Detail', value: note.detail, isMono: true },
    { label: 'Link', value: link },
  ].filter(r => r.value)
  return (
    <section aria-label="Note" data-testid="note-detail" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <header class="head" style={{ gap: 10, padding: '18px 22px 12px', borderBottom: '1px solid #1d2120' }}>
        <span class="glyph-box" style={{ width: 30, height: 30, borderRadius: 8, background: NOTE.wash, color: NOTE.color }}>
          <Icon d={ICON.note} size={16} width={2.2} />
        </span>
        <span class="grow" style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <h2 class="clamp2" style={{ fontSize: 17, lineHeight: '22px' }}>
            {note.message}
          </h2>
          <span class="sub" style={{ fontSize: 12 }}>
            {[note.title, agent?.title, `noted ${ago(note.at)} ago`, notes.length > 1 ? `${i + 1} of ${notes.length}` : ''].filter(Boolean).join(' · ')}
          </span>
        </span>
        <button type="button" class="b b-line" aria-label="Previous note" disabled={i <= 0} onClick={() => step(notes[i - 1])}>
          ←
        </button>
        <button type="button" class="b b-line" aria-label="Next note" disabled={i >= notes.length - 1} onClick={() => step(notes[i + 1])}>
          →
        </button>
      </header>
      <div role="toolbar" aria-label="Actions" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 22px', borderBottom: '1px solid var(--surface0)', background: 'var(--mantle)' }}>
        <span class="sub" style={{ fontSize: 12, flex: '1 1 260px' }}>
          {agent ? 'Going to the session dismisses the note.' : 'Its session has ended, so there is no session to go to.'}
        </span>
        {note.url && (
          <button type="button" class="b b-line" onClick={() => visit(note.url as string)}>
            {linkLabel(note.url)}
          </button>
        )}
        <button type="button" class="b b-line" disabled={busy} onClick={() => void dismiss()}>
          Dismiss
        </button>
        {agent && (
          <button type="button" class="b b-fill" disabled={busy} onClick={goTo}>
            Go to session
          </button>
        )}
      </div>
      <div class="stack" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '16px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span class="lbl">Message</span>
          <div data-testid="note-message" style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--mantle)', border: '1px solid var(--surface0)', fontSize: 14, lineHeight: '21px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {note.message}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span class="lbl">Details</span>
          <div style={{ display: 'grid', gridTemplateColumns: '110px minmax(0, 1fr)', gap: '8px 12px', fontSize: 12.5 }}>
            {rows.map(r => (
              <Fragment key={r.label}>
                <span class="sub">{r.label}</span>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere', ...(r.isMono ? { fontFamily: 'var(--font-mono)', fontSize: 11.5 } : {}) }}>{r.value}</span>
              </Fragment>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
