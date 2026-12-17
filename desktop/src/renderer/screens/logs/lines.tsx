import { useEffect, useRef, useState } from 'preact/hooks'
import { act, messageOf, call, say } from '../../api.ts'
import { ICON, Icon, autoFocus } from '../../ui.tsx'
import { type EventRow, type Level, type LineRow, type LogLine, type PairRow, clock, marksOf, moment, partsOf, podColor } from './model.ts'
import type { Query } from '../../../../../backend/core/logline.ts'

export type Looks = { isWrapped: boolean; hasMs: boolean; hasColor: boolean }
const DOT: Record<Level, string> = { error: 'var(--red)', warn: 'var(--peach)', info: 'var(--surface2)', debug: 'var(--surface1)' }
const INK: Record<Level, string> = { error: '#f8b3c0', warn: 'var(--text)', info: 'var(--text)', debug: 'var(--overlay2)' }
const TONE = { key: '#7d958e', value: '#a9c6e8' } as const

function Text({ line, query }: { line: LogLine; query: Query }) {
  return (
    <>
      {partsOf(line).map((p, i) => (
        <span key={i} style={{ color: p.tone === 'ink' ? INK[line.level] : TONE[p.tone] }}>
          {marksOf(p.text, query).map((m, k) => (m.isHit ? <mark key={k}>{m.text}</mark> : m.text))}
        </span>
      ))}
    </>
  )
}

export type LineActions = {
  query: Query
  looks: Looks
  isPicked: (ref: string) => boolean
  pick: (line: LogLine, isRange: boolean) => void
  toggle: (ref: string) => void
  reportOf: (ref: string) => { id: string; watcher: string } | undefined
  openReport: (id: string) => void
  isSeveral: boolean
}

const isSelectingText = (): boolean => (window.getSelection()?.toString().length ?? 0) > 0

export function LogRow({ row, a, isHalf = false }: { row: LineRow | EventRow; a: LineActions; isHalf?: boolean }) {
  const l = row.line
  if (row.kind === 'event')
    return (
      <div class="log-event" data-ref={l.ref}>
        {!isHalf && <span class="mono">{clock(l.at, a.looks.hasMs)}</span>}
        <span class="log-event-text">{l.text}</span>
        <span class="log-event-rule" aria-hidden="true" />
      </div>
    )
  const isOn = a.isPicked(l.ref)
  const found = a.reportOf(l.ref)
  return (
    <div class={`log-line${isHalf ? ' half' : ''}${a.isSeveral || !isHalf ? '' : ' single'} ${l.level}${isOn ? ' on' : ''}${a.looks.isWrapped ? '' : ' nowrap'}${a.looks.hasMs ? ' ms' : ''}`} data-ref={l.ref}>
      <button type="button" class="log-add" aria-label="Select this line" aria-pressed={isOn} onClick={e => a.pick(l, e.shiftKey)}>
        {isOn ? '✓' : '+'}
      </button>
      {!isHalf && <span class="log-at">{row.isMore ? '' : clock(l.at, a.looks.hasMs)}</span>}
      <span class="log-pod ellipsis" title={`${l.pod}${l.container ? ` / ${l.container}` : ''}`} style={{ color: a.looks.hasColor ? podColor(l.pod) : 'var(--subtext0)' }}>
        {row.isMore ? '' : l.short}
      </span>
      <span class="log-dot" title={l.level} style={{ background: row.isMore ? 'transparent' : DOT[l.level] }} />
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the button at the start of the line does the same from the keyboard */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a larger target for that button */}
      <span class="log-text" onMouseDown={e => e.shiftKey && e.preventDefault()} onClick={e => (e.shiftKey || !isSelectingText()) && a.pick(l, e.shiftKey)}>
        <Text line={l} query={a.query} />
        {row.more > 0 && (
          <button
            type="button"
            class="log-more"
            aria-expanded={row.isOpen}
            onClick={e => {
              e.stopPropagation()
              a.toggle(l.ref)
            }}
          >
            {row.isOpen ? '▾' : '▸'} {row.more} more line{row.more === 1 ? '' : 's'}
          </button>
        )}
      </span>
      {found && (
        <button type="button" class="log-eye" aria-label={`Found by ${found.watcher}`} title={`Found by ${found.watcher}`} onClick={() => a.openReport(found.id)}>
          <Icon d={ICON.eye} size={15} />
        </button>
      )}
    </div>
  )
}

export function Pair({ row, a }: { row: Extract<PairRow, { kind: 'pair' }>; a: LineActions }) {
  return (
    <div class="log-pair">
      <div class="log-cell">{row.left && <LogRow row={row.left} a={a} isHalf />}</div>
      <span class="log-clock mono">{row.isFirst ? clock(row.at) : ''}</span>
      <div class="log-cell">{row.right && <LogRow row={row.right} a={a} isHalf />}</div>
    </div>
  )
}

export function Toolbar({ n, onAsk, onComment, onWatch, onCopy, onClear, busy }: { n: number; onAsk: () => void; onComment: () => void; onWatch: () => void; onCopy: () => void; onClear: () => void; busy: boolean }) {
  return (
    <div class="log-toolbar" role="toolbar" aria-label="Selected lines">
      <b>
        {n.toLocaleString('en-US')} line{n === 1 ? '' : 's'}
      </b>
      <button type="button" class="b b-fill" disabled={busy} onClick={onAsk}>
        Ask
      </button>
      <button type="button" onClick={onComment}>
        Comment
      </button>
      <button type="button" onClick={onWatch}>
        Watch for this
      </button>
      <button type="button" onClick={onCopy}>
        Copy
      </button>
      <button type="button" class="icon-btn" aria-label="Clear selection" onClick={onClear}>
        <Icon d={ICON.close} size={11} width={2.2} />
      </button>
    </div>
  )
}

type Said = { by: 'user' | 'agent'; text: string; at: number; via: 'tool' | 'chat' | null }
export type Comment = { id: string; chatId: string; refs: string[]; lines: LogLine[]; thread: Said[]; state: 'waiting' | 'answered' | 'resolved'; typed: string | null; at: number }

export function CommentDraft({ onSend, onCancel }: { onSend: (text: string) => Promise<boolean>; onCancel: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    if (!(await onSend(text.trim()))) setBusy(false)
  }
  return (
    <form
      class="log-note draft"
      aria-label="Comment on these lines"
      onSubmit={e => {
        e.preventDefault()
        void send()
      }}
    >
      <textarea
        ref={autoFocus}
        rows={2}
        maxLength={4000}
        aria-label="Comment on these lines"
        placeholder="Comment on these lines"
        value={text}
        onInput={e => setText((e.target as HTMLTextAreaElement).value)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            onCancel()
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void send()
          }
        }}
      />
      <button type="button" class="b b-line" onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" class="b b-fill" disabled={busy || !text.trim()}>
        Send
      </button>
    </form>
  )
}

const SLOW_MS = 30_000

export function CommentCard({ c, hasQuote, chatState, isQueued, onTyped, onRestart }: { c: Comment; hasQuote: boolean; chatState: 'none' | 'running' | 'stopped'; isQueued: boolean; onTyped: (text: string) => void; onRestart: () => void }) {
  const [reply, setReply] = useState<string | null>(null)
  const [, tick] = useState(0)
  const asked = c.thread.at(-1)?.at ?? c.at
  const isSlow = Date.now() - asked > SLOW_MS
  useEffect(() => {
    if (c.state !== 'waiting' || isSlow) return
    const t = setTimeout(() => tick(n => n + 1), SLOW_MS)
    return () => clearTimeout(t)
  }, [c.state, isSlow, asked])
  const input = useRef<HTMLTextAreaElement>(null)
  const send = async () => {
    const text = reply?.trim()
    if (!text) return
    const r = await call<{ typed: string | null }>('PATCH', `/v1/logs/comments/${c.id}`, { reply: text })
    if (r.status !== 200) return say({ isOk: false, message: messageOf(r).message })
    setReply(null)
    if (r.body.typed) onTyped(r.body.typed)
  }
  return (
    <article class="log-note" aria-label={`Comment ${c.id}`} data-comment={c.id}>
      {hasQuote && (
        <div class="log-quote mono">
          {c.lines.slice(0, 4).map(l => (
            <div key={l.ref} title={l.text}>
              <span class="at">{moment(l.at)}</span> <span class="pod">{l.short}</span> {l.text}
            </div>
          ))}
          {c.lines.length > 4 && <div class="at">and {c.lines.length - 4} more lines</div>}
        </div>
      )}
      {c.thread.map(s => (
        <p key={`${s.at}${s.by}`} class={s.by}>
          <span class="log-who">
            {s.by === 'user' ? 'You' : 'Logs chat'}
            {s.via === 'chat' ? ' · from the chat' : ''} · {clock(s.at).slice(0, 5)}
          </span>
          {s.text}
        </p>
      ))}
      {c.state === 'waiting' && (
        <div class="log-wait">
          {isQueued ? (
            <span>Sending it to the chat…</span>
          ) : chatState === 'running' ? (
            <>
              <span>{isSlow ? 'No answer yet.' : 'Waiting for an answer…'}</span>
              {isSlow && c.typed && (
                <button type="button" class="quiet-link link" onClick={() => onTyped(c.typed ?? '')}>
                  Send it again
                </button>
              )}
            </>
          ) : (
            <>
              <span>The chat is stopped, so this waits.</span>
              <button
                type="button"
                class="quiet-link link"
                onClick={() => {
                  onRestart()
                  if (c.typed) onTyped(c.typed)
                }}
              >
                Restart it and send
              </button>
            </>
          )}
        </div>
      )}
      {reply !== null ? (
        <form
          class="log-reply"
          onSubmit={e => {
            e.preventDefault()
            void send()
          }}
        >
          <textarea ref={input} rows={1} aria-label="Reply" placeholder="Reply" value={reply} onInput={e => setReply((e.target as HTMLTextAreaElement).value)} onKeyDown={e => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), void send())} />
          <button type="submit" class="b b-fill" disabled={!reply.trim()}>
            Send
          </button>
        </form>
      ) : (
        <div class="log-note-foot">
          <button
            type="button"
            class="quiet-link link"
            onClick={() => {
              setReply('')
              setTimeout(() => input.current?.focus(), 0)
            }}
          >
            Reply
          </button>
          <button type="button" class="quiet-link link" onClick={() => void act('PATCH', `/v1/logs/comments/${c.id}`, { state: 'resolved' })}>
            Resolve
          </button>
        </div>
      )}
    </article>
  )
}
