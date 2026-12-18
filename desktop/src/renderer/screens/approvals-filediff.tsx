import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { enc, useApi } from '../api.ts'
import { inlineRows, parseHunks, splitRows } from '../diffrows.ts'
import { type FileReview, type FlagStop, type Review, markRows } from '../flags.ts'
import { FileFlagChips, FlagNote, useFolds } from '../flagview.tsx'
import { DiffRows, type Layout, splitPath, statusOf, useColors } from '../diffview.tsx'

type DiffFile = { path: string; old?: string; status: string; add?: number; del?: number; binary?: boolean; viewed?: boolean; review?: FileReview }
type Diff = { from: string; to: string; files: DiffFile[]; diff: string; isCut: boolean; review?: Review }

export function FileDiff({ id, head, f, layout, root, isShut, toggle, isViewed, setViewed, stops, checkedAt }: { id: string; head: string; f: DiffFile; layout: Layout; root: HTMLElement | null; isShut: boolean; toggle: () => void; isViewed: boolean; setViewed: (on: boolean) => void; stops: readonly FlagStop[]; checkedAt: number | null }) {
  const box = useRef<HTMLElement>(null)
  const [isNear, setNear] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el || !root || isNear) return
    const io = new IntersectionObserver(es => es.some(e => e.isIntersecting) && setNear(true), { root, rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [root, isNear])
  const url = `/v1/proposals/${enc(id)}/diff?path=${encodeURIComponent(f.path)}`
  const d = useApi<Diff>(isNear ? url : null, [head])
  const whole = useApi<Diff>(isNear && !f.binary ? `${url}&full=true` : null, [head])
  const colors = useColors(f.path, whole.data?.diff, `${head}:${f.path}`)
  const parsed = useMemo(() => parseHunks(d.data?.diff ?? ''), [d.data?.diff])
  const rawRows = useMemo(() => (layout === 'split' ? splitRows(parsed) : inlineRows(parsed)), [parsed, layout])
  const [folds, openFold] = useFolds()
  const marked = useMemo(() => markRows(rawRows, f.review, folds), [rawRows, f.review, folds])
  const [dir, name] = splitPath(f.path)
  const [, color, statusName] = statusOf(f)
  return (
    <section ref={box} class="ap-file" data-diff-file={f.path} aria-label={f.path}>
      <div class="cd-head ap-fhead">
        <button type="button" class="ap-fold" aria-expanded={!isShut} onClick={toggle} title={f.old ? `${f.old} → ${f.path}` : f.path}>
          <span class="sub" style={{ width: 12 }}>
            {isShut ? '▸' : '▾'}
          </span>
          <span class="mono ellipsis" style={{ fontSize: 12.5 }}>
            <span class="muted">{dir}</span>
            <b>{name}</b>
          </span>
        </button>
        <span class="chip" style={{ color, fontFamily: 'var(--font-ui)' }}>
          {statusName}
        </span>
        <span class="mono" style={{ fontWeight: 700, fontSize: 12 }}>
          <span style={{ color: 'var(--green)' }}>+{f.add ?? 0}</span> <span style={{ color: 'var(--red)' }}>−{f.del ?? 0}</span>
        </span>
        <FileFlagChips review={f.review} checkedAt={checkedAt} />
        <span class="grow" />
        <label class="cd-check">
          <input type="checkbox" checked={isViewed} onChange={e => setViewed((e.target as HTMLInputElement).checked)} />
          Viewed
        </label>
      </div>
      {!isShut && (
        <div class="cd-scroll" data-testid="diff">
          {d.error && !d.data ? (
            <div class="empty">{d.error}</div>
          ) : !d.data ? (
            <div class="empty">Reading the diff…</div>
          ) : parsed.isBinary || f.binary ? (
            <div class="empty">A binary file: it changed, and there's no text to show.</div>
          ) : !parsed.hunks.length ? (
            <div class="empty">{f.old ? `Renamed from ${f.old}, nothing in it changed.` : 'No text changes in this file.'}</div>
          ) : (
            <DiffRows
              rows={marked.rows}
              colors={colors}
              marks={{
                cls: i => marked.cls.get(i) ?? '',
                before: i => marked.notes.get(i)?.map(x => <FlagNote key={x.id} flag={x} n={stops.findIndex(s => s.flag.id === x.id) + 1} of={stops.length} />),
                onFold: openFold,
              }}
            />
          )}
          {d.data?.isCut && <div class="empty">This file's diff was cut at 1 MB.</div>}
        </div>
      )}
    </section>
  )
}
