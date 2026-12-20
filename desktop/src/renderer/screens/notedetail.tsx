import { type ComponentChildren, Fragment } from 'preact'
import { useState } from 'preact/hooks'
import { type Note, Screen, act, ago, currentNav, enc, go, openAgent, useLive } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { openLink, prLink, sessionLink, ticketLinks, urlRef, useTicketsOf, webLink } from './worklinks.ts'

export const NOTE_ID = 'note:'

const noteLink = (url: string): MoreAction => {
  const ref = urlRef(url)
  if (ref) return prLink(ref, url)
  if (/\/jobs?\/\d/.test(url)) return webLink('Job', '', ICON.monitors, url)
  if (/\/(actions\/runs|pipelines)\/\d/.test(url)) return webLink('Pipeline', '', ICON.monitors, url)
  return webLink('Link', '', ICON.note, url)
}

export function NoteDetail({ note, notes, onStep }: { note: Note; notes: Note[]; onStep?: (to: Note | undefined) => void }) {
  const { snapshot } = useLive()
  const agent = snapshot?.agents.find(a => a.id === note.agentId)
  const tickets = useTicketsOf(agent?.id)
  const [busy, setBusy] = useState(false)
  const i = notes.findIndex(n => n.file === note.file)
  const drop = () => act('DELETE', `/v1/notes/${enc(note.file)}`)
  const dismiss = async () => {
    setBusy(true)
    try {
      if (!(await drop()).isOk) return
      if (currentNav().route.screen !== Screen.Approvals) return
      const after = notes[i + 1] ?? notes[i - 1]
      void go({ screen: Screen.Approvals, id: after && after.file !== note.file ? `${NOTE_ID}${after.file}` : undefined })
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
  const step = (to: Note | undefined) => (onStep ? onStep(to) : go({ screen: Screen.Approvals, id: to ? `${NOTE_ID}${to.file}` : undefined }))
  const link = note.url ? (
    <button type="button" class="link" style={{ color: 'var(--note)', textAlign: 'left', overflowWrap: 'anywhere' }} onClick={() => openLink(note.url as string)}>
      {note.url}
    </button>
  ) : null
  const links: MoreAction[] = [
    ...(agent ? [sessionLink(agent.title, goTo, busy)] : []),
    ...(note.url ? [noteLink(note.url)] : []),
    ...ticketLinks(tickets.filter(x => x.url !== note.url)),
  ]
  const rows: { label: string; value: ComponentChildren; isMono?: boolean }[] = [
    { label: 'From', value: agent?.title ?? 'Its session has ended' },
    { label: 'About', value: note.title },
    { label: 'Session', value: note.session, isMono: true },
    { label: 'Detail', value: note.detail, isMono: true },
    { label: 'Link', value: link },
  ].filter(r => r.value)
  return (
    <section aria-label="Note" data-testid="note-detail" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <header class="head" style={{ gap: 10, padding: '18px 22px 12px', borderBottom: '1px solid var(--hairline)' }}>
        <span class="glyph-box" style={{ width: 30, height: 30, borderRadius: 'var(--radius-md)', background: 'var(--note-fill)', color: 'var(--note)' }}>
          <Icon d={ICON.note} size={16} width={2.2} />
        </span>
        <span class="grow" style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <h2 class="clamp2" style={{ fontSize: 'var(--text-xl)', lineHeight: '22px' }}>
            {note.message}
          </h2>
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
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
      <div role="toolbar" aria-label="Actions" class="ap-bar">
        <span class="sub grow">
          {agent ? 'Going to the session dismisses the note.' : 'Its session has ended.'}
        </span>
        <MoreActions links={links} />
        <button type="button" class="b b-fill" disabled={busy} onClick={() => void dismiss()}>
          Dismiss
        </button>
      </div>
      <div class="stack" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '16px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span class="lbl">Message</span>
          <div data-testid="note-message" style={{ padding: '10px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--panel)', border: '1px solid var(--raised)', fontSize: 'var(--text-md)', lineHeight: '21px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {note.message}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span class="lbl">Details</span>
          <div style={{ display: 'grid', gridTemplateColumns: '110px minmax(0, 1fr)', gap: '8px 12px', fontSize: 'var(--text-md)' }}>
            {rows.map(r => (
              <Fragment key={r.label}>
                <span class="sub">{r.label}</span>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere', ...(r.isMono ? { fontFamily: 'var(--font-mono)', fontSize: 'var(--text-sm)' } : {}) }}>{r.value}</span>
              </Fragment>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
