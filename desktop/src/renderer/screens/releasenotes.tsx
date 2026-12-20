import { useEffect, useState } from 'preact/hooks'
import { D, openDialog, opened } from '../api.ts'
import { diffMarkdown } from '../markdowndiff.ts'
import { Banner, Dialog } from '../parts.tsx'
import { Tone } from '../states.ts'
import { ICON, Icon } from '../ui.tsx'
import { Markdown } from './draft-markdown.tsx'
import { install } from './updatenotice.tsx'

type Notes = Awaited<ReturnType<ReturnType<typeof D>['app']['releaseNotes']>>

const close = () => openDialog(null)
const dayOf = (day: string): string => (day ? new Date(`${day}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '')

function Body({ notes }: { notes: Notes | undefined }) {
  if (notes === undefined) return <p class="sub" role="status">Reading the release notes…</p>
  if (!notes)
    return (
      <Banner tone={Tone.Danger} role="alert">
        Couldn’t read the release notes. Close this and try again, or use View on GitHub.
      </Banner>
    )
  return (
    <>
      {notes.releases.map(r => (
        <section key={r.version} aria-label={`Dominus ${r.version}`}>
          {notes.releases.length > 1 && (
            <h3>
              {r.version} <span class="sub">{dayOf(r.day)}</span>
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
  const title = `What’s new in Dominus ${version}`
  return (
    <Dialog
      label={title}
      close={close}
      width="min(640px, 92vw)"
      testId="release-notes"
      isCloseFocused
      aside={notes && <span class="said">{[day, `you have ${notes.have}`].filter(Boolean).join(' · ')}</span>}
      footer={
        <>
          <span class="said grow">{isInstalling ? 'The app restarts when it’s ready; your agents keep running.' : 'Updating restarts the app; your agents keep running.'}</span>
          <button type="button" class="b b-line" onClick={() => void D().open.url(`https://github.com/juff17/dominus/releases/tag/v${version}`).then(opened)}>
            View on GitHub
            <Icon d={ICON.external} size={12} width={2.2} />
          </button>
          <button type="button" class="b b-fill" disabled={isInstalling} onClick={() => void install()}>
            {isInstalling ? 'Updating…' : 'Update'}
          </button>
        </>
      }
    >
      <div class="relnotes">
        <Body notes={notes} />
      </div>
    </Dialog>
  )
}
