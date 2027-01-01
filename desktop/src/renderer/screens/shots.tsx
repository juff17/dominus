import { createPortal } from 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import { call, messageOf } from '../api.ts'
import { Dialog, Pill, Stepper } from '../parts.tsx'
import { Empty } from '../ui.tsx'
import { Glyph } from '../icons.tsx'
import { isVideoName, shotsWord } from '../../../../backend/core/video.ts'

type Shot = { url: string | null; name: string; why?: string }

const wordOf = (name: string): string => (isVideoName(name) ? 'video' : 'screenshot')

type Shown = Shot & { onBroken: () => void }

function Thumb({ url, name, why, onBroken }: Shown) {
  if (!url) return <span class="sub tiny">{why ? <Glyph mark="✗" /> : '…'}</span>
  if (!isVideoName(name)) return <img src={url} alt="" />
  return (
    <>
      <video src={url} muted preload="metadata" onError={onBroken} />
      <span class="thumb-play">
        <Glyph mark="▶" />
      </span>
    </>
  )
}

function FullShot({ url, name, why, onBroken }: Shown) {
  if (!url) return <Empty>{why || `Reading the ${wordOf(name)}…`}</Empty>
  if (isVideoName(name)) return <video src={url} controls muted controlsList="nofullscreen nodownload noremoteplayback" disablePictureInPicture tabIndex={0} onError={onBroken} aria-label={name} data-testid="shot-video" class="shot-image" />
  return <img src={url} alt={name} data-testid="shot-image" class="shot-image" />
}

export function Shots({ paths, src, label }: { paths: string[]; src: (n: number) => string; label: string }) {
  const [shots, setShots] = useState<Shot[]>(() => paths.map(path => ({ url: null, name: path.split('/').pop() ?? path })))
  const [open, setOpen] = useState<number | null>(null)
  const key = paths.join('\n')
  const broke = (n: number) => setShots(list => list.map((s, i) => (i === n ? { ...s, url: null, why: 'This video can’t play here. Its format isn’t one the app reads.' } : s)))
  useEffect(() => {
    const made: string[] = []
    let gone = false
    setShots(paths.map(path => ({ url: null, name: path.split('/').pop() ?? path })))
    paths.forEach((path, n) => {
      void call<Uint8Array>('GET', src(n)).then(r => {
        if (gone) return
        const why = r.status === 404 ? `The ${wordOf(path)} is gone.` : r.status !== 200 || !(r.body instanceof Uint8Array) ? `Couldn’t read the ${wordOf(path)}: ${messageOf(r).message || 'no reason given'}` : ''
        const url = why ? null : URL.createObjectURL(new Blob([r.body as Uint8Array<ArrayBuffer>], { type: r.type || 'image/png' }))
        if (url) made.push(url)
        setShots(list => list.map((s, i) => (i === n ? { ...s, url, why } : s)))
      })
    })
    return () => {
      gone = true
      made.forEach(u => URL.revokeObjectURL(u))
    }
  }, [src(0), key])
  return (
    <section aria-label={shotsWord(paths)} class="col tight">
      <span class="lbl">
        {label} <Pill>{shots.length}</Pill>
      </span>
      <div class="thumbs" data-testid="shots">
        {shots.map((s, n) => (
          <div key={n} class="thumb">
            <button type="button" class="thumb-open" aria-label={`Open ${wordOf(s.name)} ${n + 1}: ${s.name}`} title={s.why || s.name} onClick={() => setOpen(n)}>
              <Thumb {...s} onBroken={() => broke(n)} />
            </button>
          </div>
        ))}
      </div>
      {open !== null && shots[open] && <ShotView shots={shots} n={open} broke={broke} go={setOpen} close={() => setOpen(null)} />}
    </section>
  )
}

function ShotView({ shots, n, broke, go: to, close }: { shots: Shot[]; n: number; broke: (n: number) => void; go: (n: number) => void; close: () => void }) {
  const s = shots[n]
  const prev = n > 0 ? n - 1 : null
  const next = n < shots.length - 1 ? n + 1 : null
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLVideoElement) return
      const at = e.key === 'ArrowLeft' ? prev : e.key === 'ArrowRight' ? next : undefined
      if (at === undefined) return
      e.preventDefault()
      if (at !== null) to(at)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prev, next])
  return createPortal(
    <Dialog
      label={`${isVideoName(s.name) ? 'Video' : 'Screenshot'} ${n + 1} of ${shots.length}`}
      title={<span class="mono shot-name">{s.name}</span>}
      close={close}
      width="auto"
      isCloseFocused
      aside={<Stepper prev={{ label: 'Previous', disabled: prev === null, onClick: () => prev !== null && to(prev) }} next={{ label: 'Next', disabled: next === null, onClick: () => next !== null && to(next) }} at={n + 1} of={shots.length} />}
    >
      <FullShot {...s} onBroken={() => broke(n)} />
    </Dialog>,
    document.body,
  )
}
