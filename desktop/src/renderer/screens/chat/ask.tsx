import { useRef, useState } from 'preact/hooks'
import type { Ask } from '../../../../../backend/services/chat/api.ts'
import type { Question } from '../../../../../backend/services/chat/items.ts'
import { type Agent, messageOf, say } from '../../api.ts'
import { useOnlyOne } from '../../onlyone.ts'
import { Button } from '../../button.tsx'
import { PromptBox, SubmitOn } from '../../dictation/promptbox.tsx'
import { useSync } from '../../effects.ts'
import { send, useGotOn } from '../../endpoints.ts'
import { Glyph, ICON } from '../../icons.tsx'
import { GlyphBox, Ink } from '../../parts.tsx'
import { everySeen } from '../../sight.ts'
import { STATE, Tone } from '../../states.ts'
import { answersFor, dropAnswers, keepAnswers } from './keptanswers.ts'
import { type Limit, NOTHING_PICKED, type Picked, givenOf, isPicked, toggled, withOther } from './model.ts'

const LOOK_MS = 4000
const LIMIT_MS = 15_000
const FOUND_TICKS = 4
const MOST_TICKS = 20
const NO = /^no\b/i

export function useAsk(a: Agent, isShown: boolean): { ask: Ask | null; reload: () => void } {
  const isAsking = isShown && a.state === 'needs' && !a.isStopped
  const { data, reload, isLoading } = useGotOn([a.since, a.cmd], isAsking, 'GET /v1/agents/{agentId}/chat/ask', { agentId: a.id })
  const isReading = useRef(false)
  isReading.current = isLoading
  useSync(() => {
    if (!isAsking) return null
    return everySeen(() => {
      if (!isReading.current) reload()
    }, LOOK_MS)
  }, [isAsking])
  return { ask: data?.ask ?? null, reload }
}

export function useLimit(a: Agent, isWaiting: boolean, at: number): string | null | undefined {
  const { data, reload, isLoading } = useGotOn([a.since, a.cmd, at], isWaiting, 'GET /v1/agents/{agentId}/chat/limit', { agentId: a.id })
  const seen = useRef({ isReading: false, continuing: data?.continuing })
  seen.current = { isReading: isLoading, continuing: data?.continuing }
  useSync(() => {
    if (!isWaiting) return null
    let gap = 1
    let waited = 0
    return everySeen(() => {
      if (seen.current.isReading || ++waited < gap) return
      waited = 0
      gap = seen.current.continuing ? FOUND_TICKS : Math.min(gap * 2, MOST_TICKS)
      reload()
    }, LIMIT_MS)
  }, [isWaiting, at])
  return isWaiting ? data?.continuing : undefined
}

export function LimitBox({ limit, continuing, toTerminal }: { limit: Limit; continuing?: string | null; toTerminal?: () => void }) {
  const next = continuing ? `${continuing}.` : continuing === null ? 'Send a message after the reset to carry on.' : ''
  return (
    <div class="chat-says chat-limit" role="status">
      <GlyphBox look={{ glyph: '▲', tone: Tone.Warn }} />
      <span class="grow">
        <b>{limit.title}</b>
        <span class="sub">{[limit.resets, next].filter(Boolean).join(' ')}</span>
      </span>
      {toTerminal && (
        <Button size="small" onClick={toTerminal}>
          Open terminal
        </Button>
      )}
    </div>
  )
}

type Settle = () => void

function Permission({ a, ask, settled }: { a: Agent; ask: Extract<Ask, { kind: 'permission' }>; settled: Settle }) {
  const [busy, once] = useOnlyOne(`answer ${a.id} ${ask.id}`)
  const choose = (n: number) =>
    once(async () => {
      const r = messageOf(await send('POST /v1/agents/{agentId}/chat/choose', { agentId: a.id }, { id: ask.id, n }))
      if (!r.isOk) say(r)
      settled()
    })
  return (
    <section class="chat-ask" aria-label="Permission">
      <header>
        <Ink tone={Tone.Warn}>
          <Glyph mark={STATE.needs.glyph} />
        </Ink>
        <h3 class="grow">{ask.isScreen ? 'It needs your answer' : 'Allow this command?'}</h3>
        <span class="sub small">{ask.tool}</span>
      </header>
      {ask.what ? <pre class="quote chat-whole">{ask.what}</pre> : <span class="sub">Its terminal shows what it wants to do.</span>}
      {ask.about && <span class="sub small">{ask.about}</span>}
      <footer>
        {ask.choices.map((c, i) => (
          <Button key={c.n} kind={i === 0 && ask.what ? 'main' : undefined} icon={NO.test(c.label) ? ICON.close : undefined} disabled={busy} onClick={() => void choose(c.n)}>
            {c.label}
          </Button>
        ))}
      </footer>
    </section>
  )
}

function Option({ isMany, isOn, group, name, about, onPick }: { isMany: boolean; isOn: boolean; group: string; name: string; about: string; onPick: () => void }) {
  return (
    <label class={isOn ? 'chat-option on' : 'chat-option'}>
      <input type={isMany ? 'checkbox' : 'radio'} name={group} checked={isOn} onChange={onPick} />
      <span>
        <b>{name}</b>
        {about && <span class="sub small">{about}</span>}
      </span>
    </label>
  )
}

function OneQuestion({ q, picked, onPick, onSubmit }: { q: Question; picked: Picked; onPick: (p: Picked) => void; onSubmit: () => void }) {
  return (
    <fieldset class="chat-options" aria-label={q.question}>
      {q.options.map((o, i) => (
        <Option key={o.label} isMany={q.isMany} isOn={picked.picks.includes(i)} group={q.question} name={o.label} about={o.description} onPick={() => onPick(toggled(picked, i, q.isMany))} />
      ))}
      <Option isMany={q.isMany} isOn={picked.isOther} group={q.question} name="Something else" about={picked.isOther ? '' : 'Write your own answer'} onPick={() => onPick(withOther(picked, q.isMany))} />
      {picked.isOther && <PromptBox label="Your answer" placeholder="Your answer" isFocused value={picked.other} onChange={text => onPick({ ...picked, other: text })} submitOn={SubmitOn.Enter} onSubmit={onSubmit} />}
    </fieldset>
  )
}

function Questions({ a, ask, settled, skip, toTerminal }: { a: Agent; ask: Extract<Ask, { kind: 'question' }>; settled: Settle; skip: () => Promise<unknown>; toTerminal: () => void }) {
  const { questions } = ask
  const [{ at, given }, setNow] = useState(() => answersFor(a.id, ask.id) ?? { at: 0, given: questions.map((): Picked => NOTHING_PICKED) })
  const change = (to: { at?: number; given?: readonly Picked[] }) => {
    const now = { at, given, ...to }
    keepAnswers(a.id, ask.id, now)
    setNow(now)
  }
  const [busy, once] = useOnlyOne(`answer ${a.id} ${ask.id}`)
  const form = useRef<HTMLFormElement>(null)
  const isLast = at === questions.length - 1
  const answer = () =>
    once(async () => {
      const r = messageOf(await send('POST /v1/agents/{agentId}/chat/answers', { agentId: a.id }, { id: ask.id, answers: given.map(givenOf) }))
      if (r.isOk) dropAnswers(a.id, ask.id)
      else say(r)
      settled()
    })
  const pass = () =>
    once(async () => {
      await skip()
      dropAnswers(a.id, ask.id)
      settled()
    })
  const next = () => {
    if (!isPicked(given[at])) return
    if (isLast) void answer()
    else change({ at: at + 1 })
  }
  return (
    <form
      ref={form}
      class="chat-ask"
      aria-label="Question"
      onSubmit={e => {
        e.preventDefault()
        next()
      }}
    >
      <header>
        <Ink tone={Tone.Warn}>
          <Glyph mark={STATE.needs.glyph} />
        </Ink>
        <h3 class="grow">{questions[at].question}</h3>
        {questions.length > 1 && (
          <span class="sub small">
            {at + 1} of {questions.length}
          </span>
        )}
      </header>
      <OneQuestion key={at} q={questions[at]} picked={given[at]} onPick={p => change({ given: given.map((x, i) => (i === at ? p : x)) })} onSubmit={next} />
      <footer>
        <Button isSubmit kind="main" disabled={busy || !isPicked(given[at])}>
          {isLast ? (busy ? 'Sending…' : questions.length > 1 ? 'Send answers' : 'Send answer') : 'Next'}
        </Button>
        {at > 0 && (
          <Button disabled={busy} onClick={() => change({ at: at - 1 })}>
            Back
          </Button>
        )}
        <Button disabled={busy} title="Leave it unanswered, as Esc does in the terminal" onClick={() => void pass()}>
          Skip
        </Button>
        <button type="button" class="text-link chat-aside" onClick={toTerminal}>
          Answer in its terminal
        </button>
      </footer>
    </form>
  )
}

export function AskCard({ a, ask, settled, skip, toTerminal }: { a: Agent; ask: Ask; settled: Settle; skip: () => Promise<unknown>; toTerminal: () => void }) {
  if (ask.kind === 'permission') return <Permission a={a} ask={ask} settled={settled} />
  if (ask.kind === 'question') return <Questions key={ask.id} a={a} ask={ask} settled={settled} skip={skip} toTerminal={toTerminal} />
  return <TerminalOnly text="It waits for something that only its terminal can show." toTerminal={toTerminal} />
}

export const TerminalOnly = ({ text, toTerminal, isBad = false }: { text: string; toTerminal: () => void; isBad?: boolean }) => (
  <div class="chat-says" role="status">
    <GlyphBox look={{ glyph: isBad ? '⚠' : '⇢', tone: isBad ? Tone.Danger : Tone.Quiet }} />
    <span class="grow">{text}</span>
    <Button size="small" onClick={toTerminal}>
      Open terminal
    </Button>
  </div>
)
