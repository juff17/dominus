import { useMemo, useState } from 'preact/hooks'
import { diffMarkdown } from '../markdowndiff.ts'
import { Seg } from '../ui.tsx'
import type { Paste } from './approval-paste.tsx'
import { Markdown } from './draft-markdown.tsx'

type Props = { body: string; isEditable: boolean; setBody: (text: string) => void }
const label = (isEditable: boolean): string => (isEditable ? 'What it will post · edit it first if you like' : 'What it will post')

export function ProposalBody({ isDescription, was = null, paste, ...props }: Props & { isDescription: boolean; was?: string | null; paste?: Paste }) {
  if (isDescription) return <Description {...props} was={was} />
  const { body, isEditable, setBody } = props
  return (
    <label class="ap-part">
      <span class="lbl">{label(isEditable)}</span>
      <textarea class="textarea" aria-label="Body" rows={6} readOnly={!isEditable} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} onPaste={paste?.onPaste} />
      {paste?.view}
    </label>
  )
}

const BodyView = { Preview: 'preview', Markdown: 'markdown' } as const
type BodyView = (typeof BodyView)[keyof typeof BodyView]
function Description({ body, was, isEditable, setBody }: Props & { was: string | null }) {
  const [view, setView] = useState<BodyView>(BodyView.Preview)
  const shown = useMemo(() => diffMarkdown(was ?? body, body).blocks, [was, body])
  return (
    <section aria-label="Description" class="ap-part">
      <div class="ap-desc">
        <span class="lbl grow">{was === null ? label(isEditable) : 'New description'}</span>
        <Seg label="View" value={view} options={[BodyView.Preview, BodyView.Markdown] as const} names={{ preview: 'Preview', markdown: 'Markdown' }} onChange={setView} />
      </div>
      {view === BodyView.Markdown ? (
        <textarea class="textarea mono" aria-label="Body" rows={14} readOnly={!isEditable} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} />
      ) : (
        <div class="panel">{body.trim() ? <Markdown blocks={shown} label="PR description" /> : <span class="sub">No description.</span>}</div>
      )}
    </section>
  )
}
