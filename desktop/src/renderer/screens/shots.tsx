import { createPortal } from 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import { call, messageOf } from '../api.ts'
import { Dialog, Pill, Stepper } from '../parts.tsx'
import { Empty } from '../ui.tsx'

type Shot = { url: string | null; name: string; why?: string }

export function Shots({ paths, src, label }: { paths: string[]; src: (n: number) => string; label: string }) {
  const [shots, setShots] = useState<Shot[]>(() => paths.map(path => ({ url: null, name: path.split('/').pop() ?? path })))
  const [open, setOpen] = useState<number | null>(null)
  const key = paths.join('\n')
  useEffect(() => {
    const made: string[] = []
    let gone = false
    setShots(paths.map(path => ({ url: null, name: path.split('/').pop() ?? path })))
    paths.forEach((_, n) => {
      void call<Uint8Array>('GET', src(n)).then(r => {
        if (gone) return
        const why = r.status === 404 ? 'The screenshot is gone.' : r.status !== 200 || !(r.body instanceof Uint8Array) ? `Couldn’t read the screenshot: ${messageOf(r).message || 'no reason given'}` : ''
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
    <section aria-label="Screenshots" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span class="lbl">
        {label} <Pill>{shots.length}</Pill>
      </span>
      <div class="thumbs" data-testid="shots">
        {shots.map((s, n) => (
          <div key={n} class="thumb">
            <button type="button" class="thumb-open" aria-label={`Open screenshot ${n + 1}: ${s.name}`} title={s.why || s.name} onClick={() => setOpen(n)}>
              {s.url ? <img src={s.url} alt="" /> : <span class="sub" style={{ fontSize: 'var(--text-xs)' }}>{s.why ? '✗' : '…'}</span>}
            </button>
          </div>
        ))}
      </div>
      {open !== null && shots[open] && <ShotView shots={shots} n={open} go={setOpen} close={() => setOpen(null)} />}
    </section>
  )
}

function ShotView({ shots, n, go: to, close }: { shots: Shot[]; n: number; go: (n: number) => void; close: () => void }) {
  const s = shots[n]
  const prev = n > 0 ? n - 1 : null
  const next = n < shots.length - 1 ? n + 1 : null
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
      label={`Screenshot ${n + 1} of ${shots.length}`}
      title={<span class="mono shot-name">{s.name}</span>}
      close={close}
      width="auto"
      isCloseFocused
      aside={<Stepper prev={{ label: 'Previous screenshot', disabled: prev === null, onClick: () => prev !== null && to(prev) }} next={{ label: 'Next screenshot', disabled: next === null, onClick: () => next !== null && to(next) }} at={n + 1} of={shots.length} />}
    >
      {s.url ? <img src={s.url} alt={s.name} data-testid="shot-image" class="shot-image" /> : <Empty>{s.why || 'Reading the screenshot…'}</Empty>}
    </Dialog>,
    document.body,
  )
}
