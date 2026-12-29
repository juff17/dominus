import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { Seg } from '../ui.tsx'
import type { Paste } from './approval-paste.tsx'
import { ForgeText, TicketMarkdown } from './draft-markdown.tsx'

type Props = { body: string; isEditable: boolean; setBody: (text: string) => void; paste?: Paste }
const label = (isEditable: boolean): string => (isEditable ? 'What it will post · edit it first if you like' : 'What it will post')

const BodyView = { Preview: 'preview', Markdown: 'markdown' } as const
type BodyView = (typeof BodyView)[keyof typeof BodyView]
function Body({ name, heading, rows, preview, body, isEditable, setBody, paste }: Props & { name: string; heading: ComponentChildren; rows: number; preview: ComponentChildren }) {
  const [view, setView] = useState<BodyView>(BodyView.Preview)
  return (
    <section aria-label={name} class="ap-part">
      <div class="ap-desc">
        {heading}
        <Seg label="View" value={view} options={[BodyView.Preview, BodyView.Markdown] as const} names={{ preview: 'Preview', markdown: 'Markdown' }} onChange={setView} />
      </div>
      {view === BodyView.Markdown ? (
        <>
          <textarea class="textarea mono" aria-label="Body" rows={rows} readOnly={!isEditable} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} onPaste={paste?.onPaste} />
          {paste && (paste.thumbs || <span class="said">Paste a picture to attach it</span>)}
        </>
      ) : (
        <>
          <div class="panel">{body.trim() ? preview : <span class="sub">{`No ${name.toLowerCase()}.`}</span>}</div>
          {paste?.thumbs}
        </>
      )}
    </section>
  )
}

export function ProposalBody({ isDescription, isJira, was = null, ...props }: Props & { isDescription: boolean; isJira: boolean; was?: string | null }) {
  const heading = <span class="lbl grow">{was === null ? label(props.isEditable) : 'New description'}</span>
  if (isDescription) return <Body {...props} name="Description" heading={heading} rows={14} preview={<ForgeText was={was} body={props.body} label="PR description" />} />
  const Shown = isJira ? TicketMarkdown : ForgeText
  return <Body {...props} name="Comment" heading={heading} rows={6} preview={<Shown body={props.body} label="Comment" />} />
}

export const LineCommentBody = ({ heading, ...props }: Props & { heading: string }) => (
  <Body {...props} name="Comment" heading={<span class="sub grow">{heading}</span>} rows={4} preview={<ForgeText body={props.body} label="Comment" />} />
)
