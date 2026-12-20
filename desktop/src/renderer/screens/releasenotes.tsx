import { useEffect, useState } from 'preact/hooks'
import { D, openDialog, opened } from '../api.ts'
import { diffMarkdown } from '../markdowndiff.ts'
import { autoFocus, ICON, Icon, Scrim } from '../ui.tsx'
import { Markdown } from './draft-markdown.tsx'
import { install } from './updatenotice.tsx'

type Notes = Awaited<ReturnType<ReturnType<typeof D>['app']['releaseNotes']>>

const close = () => openDialog(null)
const dayOf = (day: string): string => (day ? new Date(`${day}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '')

function Body({ notes }: { notes: Notes | undefined }) {
  if (notes === undefined) return <p class="sub" role="status">Loading the release notes…</p>
  if (!notes) return <p role="alert">Couldn’t load the release notes. Close this and try again, or use View on GitHub.</p>
  return (
    <>
      {notes.releases.map(r => (
        <section key={r.version} aria-label={`Dominus ${r.version}`}>
          {notes.releases.length > 1 && (
            <h3 style={{ margin: '0 0 14px', fontSize: 'var(--text-lg)', lineHeight: '22px' }}>
              {r.version} <span class="sub" style={{ fontWeight: 400, fontSize: 'var(--text-md)' }}>{dayOf(r.day)}</span>
            </h3>
          )}
          {r.body ? <Markdown blocks={diffMarkdown(r.body, r.body).blocks} label={`Changes in ${r.version}`} /> : <p class="sub">Only internal changes.</p>}
        </section>
      ))}
    </>
  )
}

export function ReleaseNotes({ version, isInstalling }: { version: string; isInstalling: boolean }) {
  const [notes, setNotes] = useState<Notes | undefined>(undefined)
  useEffect(() => {
    let isGone = false
    setNotes(undefined)
    void D()
      .app.releaseNotes()
      .then(n => {
        if (!isGone) setNotes(n)
      })
    return () => {
      isGone = true
    }
  }, [version])
  const day = dayOf(notes?.releases[0]?.day ?? '')
  return (
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label={`What’s new in Dominus ${version}`} class="dialog" data-testid="release-notes" style={{ top: '50%', transform: 'translate(-50%, -50%)', width: 'min(640px, 92vw)', maxHeight: '84vh' }}>
        <header style={{ alignItems: 'flex-start', padding: '20px 18px 18px 28px' }}>
          <div class="grow">
            <h2 style={{ margin: 0, fontSize: 'var(--text-xl)', lineHeight: '26px' }}>What’s new in Dominus {version}</h2>
            {notes && <div class="sub">{[day, `you have ${notes.have}`].filter(Boolean).join(' · ')}</div>}
          </div>
          <button type="button" class="icon-btn" aria-label="Close" ref={autoFocus} onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <div class="relnotes">
          <Body notes={notes} />
        </div>
        <footer style={{ padding: '14px 18px 14px 28px' }}>
          <span class="grow sub" style={{ fontSize: 'var(--text-sm)' }}>
            {isInstalling ? 'The app restarts when it’s ready; your agents keep running.' : 'Updating restarts the app; your agents keep running.'}
          </span>
          <button type="button" class="b b-line" onClick={() => void D().open.url(`https://github.com/juff17/dominus/releases/tag/v${version}`).then(opened)}>
            View on GitHub
          </button>
          <button type="button" class="b b-fill" disabled={isInstalling} onClick={() => void install()}>
            {isInstalling ? 'Updating…' : 'Update'}
          </button>
        </footer>
      </div>
    </>
  )
}
