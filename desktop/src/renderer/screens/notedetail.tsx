import { type ComponentChildren, Fragment } from 'preact'
import { useState } from 'preact/hooks'
import { type Note, Screen, currentNav, go, openAgent, useLive } from '../api.ts'
import { actOn } from '../endpoints.ts'
import { plainText } from '../markdown.ts'
import { Stepper } from '../parts.tsx'
import { Tone } from '../states.ts'
import { ICON, Icon } from '../icons.tsx'
import { DetailHead, IconBox } from './approval-parts.tsx'
import { Prose } from './draft-markdown.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { openLink, prLink, sessionLink, ticketLinks, urlRef, useTicketsOf, webLink } from './worklinks.ts'
import { Button } from '../button.tsx'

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
  const drop = () => actOn('DELETE /v1/notes/{noteId}', { noteId: note.file })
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
    <button type="button" class="text-link" onClick={() => openLink(note.url as string)}>
      {note.url} <Icon d={ICON.external} size={12} width={2.2} />
    </button>
  ) : null
  const links: MoreAction[] = [
    ...(agent ? [sessionLink(agent.title, goTo, busy)] : []),
    ...(note.url ? [noteLink(note.url)] : []),
    ...ticketLinks(tickets.filter(x => x.url !== note.url)),
  ]
  const rows: { label: string; value: ComponentChildren; isMono?: boolean }[] = [
    { label: 'From', value: agent?.title ?? 'This agent has ended' },
    { label: 'About', value: note.title },
    { label: 'Session', value: note.session, isMono: true },
    { label: 'Detail', value: note.detail && <Prose body={note.detail} label="Detail" /> },
    { label: 'Link', value: link },
  ].filter(r => r.value)
  return (
    <section aria-label="Note" data-testid="note-detail" class="ap-detail">
      <DetailHead box={<IconBox icon={ICON.note} tone={Tone.Note} isBig />} title={plainText(note.message)} isClamped sub={ago => [note.title, agent?.title, `noted ${ago(note.at)} ago`]}>
        <Stepper
          prev={{ label: 'Previous note', disabled: i <= 0, onClick: () => void step(notes[i - 1]) }}
          next={{ label: 'Next note', disabled: i >= notes.length - 1, onClick: () => void step(notes[i + 1]) }}
          {...(notes.length > 1 ? { at: i + 1, of: notes.length } : {})}
        />
      </DetailHead>
      <div role="toolbar" aria-label="Actions" class="ap-bar">
        <span class="sub grow">
          {agent ? 'Going to the session dismisses the note.' : 'This agent has ended.'}
        </span>
        <MoreActions links={links} />
        <Button kind="main" disabled={busy} onClick={() => void dismiss()}>
          {busy ? 'Dismissing…' : 'Dismiss'}
        </Button>
      </div>
      <div class="stack ap-body">
        <div class="ap-part">
          <span class="lbl">Message</span>
          <div data-testid="note-message" class="panel">
            <Prose body={note.message} label="Message" />
          </div>
        </div>
        <div class="ap-part">
          <span class="lbl">Details</span>
          <dl class="facts">
            {rows.map(r => (
              <Fragment key={r.label}>
                <dt class="sub">{r.label}</dt>
                <dd class={r.isMono ? 'mono' : undefined}>{r.value}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      </div>
    </section>
  )
}
