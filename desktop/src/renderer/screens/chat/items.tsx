import { Fragment } from 'preact'
import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'
import { useAges } from '../../api.ts'
import { Glyph, ICON, Icon } from '../../icons.tsx'
import { Ink, Light, LineCount } from '../../parts.tsx'
import { STATE, Tone, counted } from '../../states.ts'
import { Prose } from '../draft-markdown.tsx'
import { AgentRows, type OpenAgent } from './agents.tsx'
import { type Block, type ToolItem, type Undelivered, summary } from './model.ts'

const TOOL_ICON: Record<string, string> = { Bash: ICON.terminal, Edit: ICON.code, NotebookEdit: ICON.code, Grep: ICON.search, Glob: ICON.search, WebSearch: ICON.search, WebFetch: ICON.external, Agent: ICON.session, Task: ICON.session, Monitor: ICON.eye }
const PATCHED = new Set(['Edit', 'Write', 'NotebookEdit'])

export function You({ text, command = '', images = 0, isWaiting = false }: { text: string; command?: string; images?: number; isWaiting?: boolean }) {
  return (
    <div class={isWaiting ? 'chat-you waits' : 'chat-you'}>
      {(text || command) && (
        <span>
          {command && <span class="chat-skill">{command}</span>}
          {command && text ? ' ' : ''}
          {text}
        </span>
      )}
      {images > 0 && <span class="sub small">{counted(images, 'image')}</span>}
    </div>
  )
}

export function LiveLine({ since, doing, isLate }: { since: number; doing: string; isLate?: boolean }) {
  const time = useAges(ago => ago(since))
  return (
    <div class={isLate ? 'chat-live late' : 'chat-live'} role="status">
      <Ink tone={Tone.Info}>
        <Glyph mark={STATE.working.glyph} />
      </Ink>
      <span class="ellipsis shimmer">
        Working · {time} <span class="mono chat-doing">{doing}</span>
        <Light words={`Working · ${time} `} code={doing} />
      </span>
    </div>
  )
}

function Patch({ text }: { text: string }) {
  return (
    <pre class="chat-out">
      {text.split('\n').map((l, i) => (
        <span key={i} class={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : undefined}>
          {`${l}\n`}
        </span>
      ))}
    </pre>
  )
}

function Tool({ x }: { x: ToolItem }) {
  const [isOpen, setOpen] = useState(false)
  const whole = x.input && x.input !== x.what ? x.input : ''
  const hasMore = !!whole || !!x.out
  const isFailed = x.state === 'failed'
  return (
    <>
      <button type="button" class="chat-tool" aria-expanded={hasMore ? isOpen : undefined} disabled={!hasMore} title={x.about || undefined} onClick={() => setOpen(o => !o)}>
        <Icon d={TOOL_ICON[x.name] ?? ICON.file} size={14} width={2} />
        <b>{x.name}</b>
        <span class="mono ellipsis grow">{x.what}</span>
        {x.add + x.del > 0 && <LineCount add={x.add} del={x.del} />}
        {x.note && (
          <Ink class="chat-note" tone={isFailed ? Tone.Danger : undefined}>
            {x.note}
          </Ink>
        )}
      </button>
      {isOpen && whole && <pre class="chat-out asked">{whole}</pre>}
      {isOpen && x.out && (PATCHED.has(x.name) ? <Patch text={x.out} /> : <pre class="chat-out">{x.out}</pre>)}
    </>
  )
}

function Tools({ tools, isLatest }: { tools: readonly ToolItem[]; isLatest: boolean }) {
  const [asked, setAsked] = useState<boolean | null>(null)
  const isOpen = asked ?? isLatest
  const failed = tools.filter(x => x.state === 'failed').length
  const list = (
    <div class="chat-tools">
      {tools.map(x => (
        <Tool key={x.n} x={x} />
      ))}
    </div>
  )
  if (isLatest && asked === null) return list
  return (
    <>
      <button type="button" class="chat-fold" aria-expanded={isOpen} onClick={() => setAsked(!isOpen)}>
        <Icon d={isOpen ? ICON.down : ICON.right} size={12} width={2} />
        {summary(tools)}
        {failed > 0 && <Ink tone={Tone.Danger}>{failed} failed</Ink>}
      </button>
      {isOpen && list}
    </>
  )
}

function Answered({ x }: { x: ToolItem }) {
  if (x.state === 'running') return null
  return (
    <dl class="chat-answers">
      {x.questions.map((q, i) => (
        <div key={q.question}>
          <dt class="sub">{q.question}</dt>
          <dd>{x.answers[i] || 'Not answered'}</dd>
        </div>
      ))}
    </dl>
  )
}

function NotDelivered({ sent, onBack }: { sent: Undelivered; onBack?: PutBack }) {
  const [isBack, setBack] = useState(false)
  return (
    <>
      <You text={sent.text} images={sent.images.length} isWaiting />
      <span class="chat-under sub small">
        Not delivered: the agent stopped before it read this.{' '}
        {onBack && !isBack && (
          <button
            type="button"
            class="text-link"
            onClick={() => {
              setBack(true)
              onBack(sent)
            }}
          >
            Put it in the message box
          </button>
        )}
      </span>
    </>
  )
}

type PutBack = (sent: Undelivered) => void
type BlockProps = { b: Block; isLatest: boolean; onOpen: OpenAgent; onBack?: PutBack }

function OneBlock({ b, isLatest, onOpen, onBack }: BlockProps) {
  if (b.kind === 'agents')
    return (
      <div class="chat-tools">
        <AgentRows agents={b.agents} onOpen={onOpen} />
      </div>
    )
  if (b.kind === 'tools') return <Tools tools={b.tools} isLatest={isLatest} />
  if (b.kind === 'undelivered') return <NotDelivered sent={b.sent} onBack={onBack} />
  if (b.kind === 'asked') return <Answered x={b.tool} />
  const { item } = b
  if (item.kind === 'you') return <You text={item.text} command={item.command} images={item.images} />
  if (item.kind === 'agent') return <Prose body={item.text} label="Agent" />
  return (
    <Ink class="chat-notice" tone={item.isBad ? Tone.Danger : undefined}>
      {item.text}
    </Ink>
  )
}

const isSame = (was: BlockProps, now: BlockProps): boolean => {
  if (was.isLatest !== now.isLatest || was.b.kind !== now.b.kind || now.b.kind === 'agents') return false
  if (was.b.kind === 'item' && now.b.kind === 'item') return was.b.item === now.b.item
  if (was.b.kind === 'asked' && now.b.kind === 'asked') return was.b.tool === now.b.tool
  if (was.b.kind !== 'tools' || now.b.kind !== 'tools') return false
  const { tools } = now.b
  return was.b.tools.length === tools.length && was.b.tools.every((x, i) => x === tools[i])
}

const ChatBlock = memo(OneBlock, isSame)

type BlocksProps = { blocks: readonly Block[]; latest: number; from: number | null; onOpen: OpenAgent; onBack?: PutBack }

export const Blocks = ({ blocks, latest, from, onOpen, onBack }: BlocksProps) => (
  <>
    {blocks.map(b => (
      <Fragment key={b.n}>
        {b.n === from && <i hidden data-kept-from />}
        <ChatBlock b={b} isLatest={b.n === latest} onOpen={onOpen} onBack={onBack} />
      </Fragment>
    ))}
  </>
)
