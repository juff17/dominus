import { useEffect, useMemo, useState } from 'preact/hooks'
import { ago, call, messageOf, say } from './api.ts'
import { type FileReview, type FlagMarks, type FlagStop, KIND_NAME, type Review, type ShownFlag, pendingMarks, reviewState, wholeApart, withMarks } from './flags.ts'

function FlagIcon() {
  return (
    <svg class="fl-icon" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 21V4h11l-2 4 2 4H5" />
    </svg>
  )
}

export function useFlagMarks<F extends { review?: FileReview }>(files: readonly F[], of: string, reload: () => void): { files: readonly F[]; markFlag: (id: string, on: boolean) => void } {
  const [marks, setMarks] = useState<FlagMarks>({})
  useEffect(() => setMarks({}), [of])
  useEffect(() => setMarks(m => pendingMarks(files, m)), [files])
  const markFlag = (id: string, on: boolean) => {
    setMarks(m => ({ ...m, [id]: on }))
    void call('PUT', `${of}/flags/reviewed`, { id, reviewed: on }).then(r => {
      const m = messageOf(r)
      if (!m.isOk) {
        say({ isOk: false, message: `Couldn't mark the flag ${on ? 'reviewed' : 'not reviewed'}: ${m.message}` })
        setMarks(had => Object.fromEntries(Object.entries(had).filter(([k]) => k !== id)))
      }
      reload()
    })
  }
  return { files: useMemo(() => withMarks(files, marks), [files, marks]), markFlag }
}

export function FlagNote({ flag, n, of, mark }: { flag: ShownFlag; n: number; of: number; mark: (on: boolean) => void }) {
  return (
    <div class={`fl-note ${flag.isStale ? 'fl-stale' : flag.isReviewed ? 'fl-seen' : ''}`} data-flag={flag.id}>
      <FlagIcon />
      <span class="fl-kind">{KIND_NAME[flag.kind] ?? flag.kind}</span>
      <span class="grow fl-why">
        <span class={flag.isStale ? 'fl-struck' : ''}>{flag.why}</span>
        {flag.isStale && <span class="fl-old">Out of date · these lines changed after the flag</span>}
        {flag.start === null && !flag.isStale && <span class="fl-old">The whole file</span>}
      </span>
      {!flag.isStale && n > 0 && (
        <span class="fl-count">
          {n} of {of}
        </span>
      )}
      {!flag.isStale && (
        <button type="button" class="fl-mark" aria-pressed={flag.isReviewed} title={flag.isReviewed ? 'Mark not reviewed' : undefined} onClick={() => mark(!flag.isReviewed)}>
          {flag.isReviewed ? '✓ Reviewed' : 'Mark reviewed'}
        </button>
      )}
    </div>
  )
}

export function FlagCount({ review }: { review?: FileReview }) {
  if (!review) return null
  const n = review.flags.filter(f => !f.isStale).length
  const left = review.flags.filter(f => !f.isStale && !f.isReviewed).length
  const apart = wholeApart(review)
  return (
    <>
      {apart && <span class="fl-apart-why">{apart.why}</span>}
      {n > 0 && (
        <span class={`fl-n ${left ? '' : 'fl-all'}`} title={left ? `${left} of ${n} flags to review` : 'Every flag reviewed'}>
          <FlagIcon />
          {left || '✓'}
        </span>
      )}
    </>
  )
}

export function FileFlagChips({ review, checkedAt }: { review?: FileReview; checkedAt: number | null }) {
  if (!review) return null
  const n = review.flags.filter(f => !f.isStale).length
  const done = review.flags.filter(f => f.isReviewed).length
  const apart = wholeApart(review)
  return (
    <>
      {n > 0 && (
        <span class={`chip fl-chip ${done === n ? 'fl-all' : ''}`}>
          <FlagIcon />
          {done ? `${done} of ${n}` : n} {n === 1 ? 'flag' : 'flags'}
          {done > 0 && ' reviewed'}
        </span>
      )}
      {apart && <span class="chip fl-chip-apart">Set apart · {apart.why}</span>}
      {checkedAt !== null && !review.isChecked && <span class="chip fl-chip-apart">Changed since the agent's check</span>}
    </>
  )
}

export function ApartHead({ count }: { count: number }) {
  return (
    <span class="fl-group">
      <span class="grow">SET APART</span>
      <span class="mono">{count}</span>
    </span>
  )
}

export function ReviewBar({ review, files, stops, at, step }: { review: Review; files: readonly { review?: FileReview }[]; stops: readonly FlagStop[]; at: number; step: (dir: 1 | -1) => void }) {
  const s = reviewState(review, files)
  if (s.kind === 'off') return null
  const checked = review?.checkedAt ? <span class="fl-ago">Checked by the agent {ago(review.checkedAt)}</span> : null
  const done = stops.filter(x => x.flag.isReviewed).length
  const stepper = stops.length > 0 && (
    <span class={`fl-step ${done === stops.length ? 'fl-all' : ''}`}>
      <span class="fl-step-label">
        <FlagIcon />
        Flags{' '}
        <span class="mono">
          {at >= 0 ? at + 1 : '–'} of {stops.length}
        </span>
        {done > 0 && <span>· {done === stops.length ? 'all' : done} reviewed</span>}
      </span>
      <button type="button" aria-label="Previous flag" title="Previous flag (F)" onClick={() => step(-1)}>
        ↑
      </button>
      <button type="button" aria-label="Next flag" title="Next flag (f)" onClick={() => step(1)}>
        ↓
      </button>
    </span>
  )
  if (s.kind === 'unchecked') return <span class="fl-pending">Not checked yet · the agent hasn't flagged this diff</span>
  if (s.kind === 'clean')
    return (
      <>
        <span class="fl-clean">✓ Checked · nothing needs you</span>
        {checked}
      </>
    )
  return (
    <>
      {stepper}
      {s.kind === 'changed' ? (
        <span class="fl-pending">
          {s.files} {s.files === 1 ? 'file' : 'files'} changed since the agent's check
        </span>
      ) : (
        checked
      )}
    </>
  )
}

export function useFolds(): [ReadonlySet<number>, (key: number) => void] {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set())
  return [open, key => setOpen(o => new Set([...o, key]))]
}
