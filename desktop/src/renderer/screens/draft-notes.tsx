import { useState } from 'preact/hooks'
import { ago } from '../api.ts'
import { autoFocus } from '../ui.tsx'
import { Prose } from './draft-markdown.tsx'
import type { Said, Thread } from './draft-threads.ts'

type Show = (n: number) => void

function Comment({ x, isFlashed, show }: { x: Said; isFlashed: boolean; show: Show }) {
  const { made } = x
  return (
    <div data-say={x.key} class={`comment${isFlashed ? ' flash' : ''}`}>
      <span class="comment-by">
        <b>{x.who}</b>
        <span class="age">
          {ago(x.at)}
          {x.tail ? ` · ${x.tail}` : ''}
          {made && (
            <>
              {' · made '}
              <button type="button" class="text-link" aria-label={`Open v${made.label}`} onClick={() => show(made.n)}>
                v{made.label}
              </button>
            </>
          )}
        </span>
      </span>
      {x.quote && <span class="draft-quote">{x.quote}</span>}
      {x.text && <Prose body={x.text} label={`Note by ${x.who}`} />}
    </div>
  )
}

function Reply({ busy, send, close }: { busy: boolean; send: (text: string) => Promise<boolean>; close: () => void }) {
  const [text, setText] = useState('')
  const [isSending, setSending] = useState(false)
  return (
    <form
      class="draft-line"
      onSubmit={e => {
        e.preventDefault()
        if (!text.trim()) return
        setSending(true)
        void send(text).then(ok => (ok ? close() : setSending(false)))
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
      />
      <button type="button" class="b b-line" onClick={close}>
        Cancel
      </button>
      <button type="submit" class="b b-fill" disabled={busy || !text.trim()}>
        {isSending ? 'Replying…' : 'Reply'}
      </button>
    </form>
  )
}

export function Notes({ threads, at, isClosed, canReply, busy, flashed, reply, show }: { threads: Thread[]; at: string; isClosed: boolean; canReply: boolean; busy: boolean; flashed: string; reply: (threadId: string, text: string) => Promise<boolean>; show: Show }) {
  const [open, setOpen] = useState('')
  return (
    <section aria-label="Notes to the agent" class="draft-part">
      <h3 class="sect">Notes to the agent{at ? ` at v${at}` : isClosed ? ' (closed)' : ''}</h3>
      {!threads.length && <span class="said">{at ? `No notes yet at v${at}.` : isClosed ? 'No notes.' : 'Ask for a change below. Select text in the Markdown view to note one part.'}</span>}
      {threads.map(t => (
        <article key={t.id} class="panel draft-thread">
          {t.says.map((s, i) => (
            <div key={s.key} class={i ? 'draft-answer' : undefined}>
              <Comment x={s} isFlashed={flashed === s.key} show={show} />
            </div>
          ))}
          {canReply &&
            t.canReply &&
            (open === t.id ? (
              <Reply busy={busy} send={text => reply(t.id, text)} close={() => setOpen('')} />
            ) : (
              <button type="button" class="link quiet-link" onClick={() => setOpen(t.id)}>
                Reply
              </button>
            ))}
        </article>
      ))}
    </section>
  )
}
