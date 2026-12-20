import { useMemo, useState } from 'preact/hooks'
import { diffMarkdown } from '../markdowndiff.ts'
import { Seg } from '../ui.tsx'
import { Markdown } from './draft-markdown.tsx'

type Props = { body: string; isEditable: boolean; setBody: (text: string) => void }

export function ProposalBody({ isDescription, ...props }: Props & { isDescription: boolean }) {
  if (isDescription) return <Description {...props} />
  const { body, isEditable, setBody } = props
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span class="lbl">{isEditable ? 'What it will post · edit it first if you like' : 'What it will post'}</span>
      <textarea class="textarea" aria-label="Body" rows={6} readOnly={!isEditable} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} />
    </label>
  )
}

const BodyView = { Preview: 'preview', Markdown: 'markdown' } as const
type BodyView = (typeof BodyView)[keyof typeof BodyView]
function Description({ body, isEditable, setBody }: Props) {
  const [view, setView] = useState<BodyView>('preview')
  const shown = useMemo(() => diffMarkdown(body, body).blocks, [body])
  return (
    <section aria-label="Description" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span class="lbl grow">{isEditable ? 'What it will post · edit it first if you like' : 'What it will post'}</span>
        <Seg label="View" value={view} options={[BodyView.Preview, BodyView.Markdown] as const} names={{ preview: 'Preview', markdown: 'Markdown' }} onChange={setView} />
      </div>
      {view === BodyView.Markdown ? (
        <textarea class="textarea mono" aria-label="Body" rows={14} readOnly={!isEditable} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} style={{ fontSize: 'var(--text-md)' }} />
      ) : (
        <div style={{ padding: '12px 14px', borderRadius: 'var(--radius-lg)', background: 'var(--panel)', border: '1px solid var(--raised)', overflowWrap: 'anywhere' }}>{body.trim() ? <Markdown blocks={shown} label="PR description" /> : <span class="sub">No description.</span>}</div>
      )}
    </section>
  )
}
