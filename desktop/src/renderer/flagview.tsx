import { useMemo, useState } from 'preact/hooks'
import { type Reply, messageOf, say } from './api.ts'
import { useAdjust } from './effects.ts'
import { type FileReview, type FlagMarks, type FlagStop, KIND_NAME, type Review, type ShownFlag, pendingMarks, reviewState, withMarks } from './flags.ts'
import { Ago, Badge, Stepper, Tag } from './parts.tsx'
import { Tone } from './states.ts'
import { Button } from './button.tsx'
import { Glyph, Marked } from './icons.tsx'

function FlagIcon() {
  return (
    <svg class="fl-icon" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 21V4h11l-2 4 2 4H5" />
    </svg>
  )
}

export type FlagMarking = { of: string; mark: (flagId: string, isOn: boolean) => Promise<Reply>; reload: () => void }
export function useFlagMarks<F extends { review?: FileReview }>(files: readonly F[], { of, mark, reload }: FlagMarking): { files: readonly F[]; markFlag: (id: string, on: boolean) => void } {
  const [marks, setMarks] = useState<FlagMarks>({})
  useAdjust(() => setMarks({}), [of])
  useAdjust(() => setMarks(m => pendingMarks(files, m)), [files])
  const markFlag = (id: string, on: boolean) => {
    setMarks(m => ({ ...m, [id]: on }))
    void mark(id, on).then(r => {
      const m = messageOf(r)
      if (m.isOk) return
      say({ isOk: false, message: `Couldn’t mark the flag ${on ? 'reviewed' : 'not reviewed'}: ${m.message}` })
      setMarks(had => Object.fromEntries(Object.entries(had).filter(([k]) => k !== id)))
      reload()
    })
  }
  return { files: useMemo(() => withMarks(files, marks), [files, marks]), markFlag }
}

export function FlagNote({ flag, n, of, mark }: { flag: ShownFlag; n: number; of: number; mark: (on: boolean) => void }) {
  const tone = flag.isStale ? Tone.Quiet : flag.isReviewed ? Tone.Ok : Tone.Warn
  return (
    <div class="fl-note" data-tone={tone} data-flag={flag.id}>
      <FlagIcon />
      <Badge isSmall tone={tone}>{KIND_NAME[flag.kind] ?? flag.kind}</Badge>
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
        <Button size="small" aria-pressed={flag.isReviewed} title={flag.isReviewed ? 'Mark not reviewed' : undefined} onClick={() => mark(!flag.isReviewed)}>
          <Marked>{flag.isReviewed ? '✓ Reviewed' : 'Mark reviewed'}</Marked>
        </Button>
      )}
    </div>
  )
}

export function FlagCount({ review }: { review?: FileReview }) {
  if (!review) return null
  const n = review.flags.filter(f => !f.isStale).length
  const left = review.flags.filter(f => !f.isStale && !f.isReviewed).length
  if (!n) return null
  return (
    <span class="fl-n in-tone" data-tone={left ? Tone.Warn : Tone.Ok} title={left ? `${left} of ${n} flags to review` : 'Every flag reviewed'}>
      <FlagIcon />
      {left || <Glyph mark="✓" />}
    </span>
  )
}

export function FileFlagChips({ review, checkedAt }: { review?: FileReview; checkedAt: number | null }) {
  if (!review) return null
  const n = review.flags.filter(f => !f.isStale).length
  const done = review.flags.filter(f => f.isReviewed).length
  return (
    <>
      {n > 0 && (
        <Badge isSmall tone={done === n ? Tone.Ok : Tone.Warn}>
          <FlagIcon /> {done ? `${done} of ${n}` : n} {n === 1 ? 'flag' : 'flags'}
          {done > 0 && ' reviewed'}
        </Badge>
      )}
      {checkedAt !== null && !review.isChecked && <Tag>Changed since the agent’s check</Tag>}
    </>
  )
}

export function ReviewBar({ review, files, stops, at, step }: { review: Review; files: readonly { review?: FileReview }[]; stops: readonly FlagStop[]; at: number; step: (dir: 1 | -1) => void }) {
  const s = reviewState(review, files)
  if (s.kind === 'off') return null
  const checked = review?.checkedAt ? <span class="said">Checked by the agent <Ago at={review.checkedAt} /> ago</span> : null
  const done = stops.filter(x => x.flag.isReviewed).length
  const stepper = stops.length > 0 && (
    <span class="fl-step" data-tone={done === stops.length ? Tone.Ok : Tone.Warn}>
      <span class="fl-step-label in-tone">
        <FlagIcon />
        Flags
        {done > 0 && <span>· {done === stops.length ? 'all' : done} reviewed</span>}
      </span>
      <Stepper isVertical prev={{ label: 'Previous flag', title: 'Previous flag (F)', onClick: () => step(-1) }} next={{ label: 'Next flag', title: 'Next flag (f)', onClick: () => step(1) }} at={at < 0 ? undefined : at + 1} of={stops.length} />
    </span>
  )
  if (s.kind === 'unchecked') return <Tag>Not checked yet · the agent hasn’t flagged this diff</Tag>
  if (s.kind === 'clean')
    return (
      <>
        <Badge isSmall tone={Tone.Ok} mark="✓">Checked · nothing needs you</Badge>
        {checked}
      </>
    )
  return (
    <>
      {stepper}
      {s.kind === 'changed' ? (
        <Tag>
          {s.files} {s.files === 1 ? 'file' : 'files'} changed since the agent’s check
        </Tag>
      ) : (
        checked
      )}
    </>
  )
}
