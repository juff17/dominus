import { useState } from 'preact/hooks'
import { ago } from '../api.ts'
import { autoFocus } from '../ui.tsx'
import type { Said, Thread } from './draft-threads.ts'

type Show = (n: number) => void

function Comment({ x, isFlashed, show }: { x: Said; isFlashed: boolean; show: Show }) {
  const { made } = x
  return (
    <div data-say={x.key} class={isFlashed ? 'flash' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 4, borderRadius: 6 }}>
      <span class="sub" style={{ display: 'flex', gap: 8, fontSize: 11.5 }}>
        <b style={{ color: x.who === 'You' ? 'var(--patina)' : 'var(--blue)' }}>{x.who}</b>
        <span>
          {ago(x.at)} ago{x.tail ? ` · ${x.tail}` : ''}
          {made && (
            <>
              {' · made '}
              <button type="button" class="link version-link" aria-label={`Show what changed in v${made.label}`} onClick={() => show(made.n)}>
                v{made.label}
              </button>
            </>
          )}
        </span>
      </span>
      {x.quote && (
        <span class="sub" style={{ paddingLeft: 8, borderLeft: '2px solid var(--surface1)', fontSize: 12 }}>
          {x.quote}
        </span>
      )}
      {x.text && <span style={{ whiteSpace: 'pre-wrap' }}>{x.text}</span>}
    </div>
  )
}

function Reply({ busy, send, close }: { busy: boolean; send: (text: string) => Promise<boolean>; close: () => void }) {
  const [text, setText] = useState('')
  return (
    <form
      style={{ display: 'flex', gap: 8, alignItems: 'center' }}
      onSubmit={e => {
        e.preventDefault()
        if (text.trim()) void send(text).then(ok => ok && close())
      }}
    >
      <input
        class="field grow"
        aria-label="Reply to the agent"
        placeholder="Reply to the agent"
        ref={autoFocus}
        value={text}
        onInput={e => setText((e.target as HTMLInputElement).value)}
        onKeyDown={e => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          close()
        }}
        style={{ color: 'var(--text)' }}
      />
      <button type="button" class="b b-line" onClick={close}>
        Cancel
      </button>
      <button type="submit" class="b b-fill" disabled={busy || !text.trim()}>
        Reply
      </button>
    </form>
  )
}

export function Notes({ threads, at, isClosed, canReply, busy, flashed, reply, show }: { threads: Thread[]; at: string; isClosed: boolean; canReply: boolean; busy: boolean; flashed: string; reply: (threadId: string, text: string) => Promise<boolean>; show: Show }) {
  const [open, setOpen] = useState('')
  return (
    <section aria-label="Notes to the agent" style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: '1px solid var(--surface0)' }}>
      <h3 style={{ fontSize: 13 }}>Notes to the agent{at ? ` at v${at}` : isClosed ? ' (closed)' : ''}</h3>
      {!threads.length && (
        <span class="sub" style={{ fontSize: 12 }}>
          {at ? `No notes yet at v${at}.` : 'Ask for a change below. Select text in the Markdown view to note one part.'}
        </span>
      )}
      {threads.map(t => (
        <article key={t.id} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--crust)', border: '1px solid var(--surface0)' }}>
          {t.says.map((s, i) => (
            <div key={s.key} style={i ? { marginLeft: 6, paddingLeft: 12, borderLeft: '2px solid var(--surface1)' } : undefined}>
              <Comment x={s} isFlashed={flashed === s.key} show={show} />
            </div>
          ))}
          {canReply &&
            t.canReply &&
            (open === t.id ? (
              <Reply busy={busy} send={text => reply(t.id, text)} close={() => setOpen('')} />
            ) : (
              <button type="button" class="link reply-link" onClick={() => setOpen(t.id)}>
                Reply
              </button>
            ))}
        </article>
      ))}
    </section>
  )
}
