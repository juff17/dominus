import { createPortal } from 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import { call, messageOf } from '../api.ts'
import { ICON, Icon, Scrim, autoFocus } from '../ui.tsx'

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
        const why = r.status === 404 ? 'The screenshot is gone.' : r.status !== 200 || !(r.body instanceof Uint8Array) ? messageOf(r).message || 'The screenshot couldn’t be read.' : ''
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
        {label} · {shots.length}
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
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label={`Screenshot ${n + 1} of ${shots.length}`} class="dialog" style={{ top: '50%', transform: 'translate(-50%, -50%)', maxWidth: '92vw', maxHeight: '92vh', zIndex: 41 }}>
        <header style={{ gap: 8 }}>
          <h2 style={{ fontSize: 'var(--text-md)', flex: 1 }}>
            {n + 1} of {shots.length} <span class="sub mono" style={{ fontSize: 'var(--text-sm)', fontWeight: 400 }}>{s.name}</span>
          </h2>
          <button type="button" class="b b-line" aria-label="Previous screenshot" disabled={prev === null} onClick={() => prev !== null && to(prev)}>
            ←
          </button>
          <button type="button" class="b b-line" aria-label="Next screenshot" disabled={next === null} onClick={() => next !== null && to(next)}>
            →
          </button>
          <button type="button" class="icon-btn" aria-label="Close" ref={autoFocus} onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        {s.url ? (
          <img src={s.url} alt={s.name} data-testid="shot-image" style={{ display: 'block', minHeight: 0, maxWidth: '92vw', maxHeight: 'calc(92vh - 57px)', objectFit: 'contain', background: 'var(--sunken)' }} />
        ) : (
          <span class="sub" style={{ padding: 22 }}>
            {s.why || 'Reading the screenshot…'}
          </span>
        )}
      </div>
    </>,
    document.body,
  )
}
