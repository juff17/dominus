import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { Prose } from './draft-markdown.tsx'
import type { Said, Thread } from './draft-threads.ts'
import { Button } from '../button.tsx'
import { Ago } from '../parts.tsx'

type Show = (n: number) => void
export type Answer = { to: string; text: string }

function Comment({ x, isFlashed, show }: { x: Said; isFlashed: boolean; show: Show }) {
  const { made } = x
  return (
    <div data-say={x.key} class={`comment${isFlashed ? ' flash' : ''}`}>
      <span class="comment-by">
        <b>{x.who}</b>
        <span class="age">
          <Ago at={x.at} />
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

function Reply({ text, setText, busy, isSending, send, close }: { text: string; setText: (text: string) => void; busy: boolean; isSending: boolean; send: (text: string) => void; close: () => void }) {
  const reply = () => {
    if (text.trim() && !busy) send(text)
  }
  return <PromptBox label="Reply to the agent" placeholder="Reply to the agent" isFocused isSending={isSending} value={text} onChange={setText} submitOn={SubmitOn.Enter} onSubmit={reply} onCancel={close} acts={<Button onClick={close}>Cancel</Button>} send={{ label: 'Reply', isBlocked: busy }} />
}

export function Notes({ threads, at, isClosed, canReply, busy, isReplying, flashed, answer, setAnswer, start, reply, show }: { threads: Thread[]; at: string; isClosed: boolean; canReply: boolean; busy: boolean; isReplying: boolean; flashed: string; answer: Answer | null; setAnswer: (a: Answer | null) => void; start: (threadId: string) => void; reply: (threadId: string, text: string) => void; show: Show }) {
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
            (answer?.to === t.id ? (
              <Reply text={answer.text} setText={text => setAnswer({ to: t.id, text })} busy={busy} isSending={isReplying} send={text => reply(t.id, text)} close={() => setAnswer(null)} />
            ) : (
              <button type="button" class="link quiet-link" disabled={isReplying} onClick={() => start(t.id)}>
                Reply
              </button>
            ))}
        </article>
      ))}
    </section>
  )
}
