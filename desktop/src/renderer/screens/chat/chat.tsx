import { useMemo, useRef } from 'preact/hooks'
import { type Agent, State, ago, useOnce } from '../../api.ts'
import { actOn } from '../../endpoints.ts'
import { Button } from '../../button.tsx'
import { useDom } from '../../effects.ts'
import { Glyph } from '../../icons.tsx'
import { ShowOlder } from '../../paging.tsx'
import { Banner, Ink } from '../../parts.tsx'
import { STATE, Tone } from '../../states.ts'
import { Empty } from '../../ui.tsx'
import { AskCard, TerminalOnly, useAsk } from './ask.tsx'
import { Composer } from './composer.tsx'
import { ChatBlock, You } from './items.tsx'
import { blocksOf, openGroup } from './model.ts'
import { useTalk } from './talk.ts'

const NEAR_END = 60
const SAME_TURN_MS = 400

type ChatProps = { a: Agent; isShown?: boolean; ended?: boolean; onTerminal: () => void }

export function Chat({ a, isShown = true, ended = false, onTerminal }: ChatProps) {
  const chat = useTalk(a, isShown && !ended)
  const { talk, sending } = chat
  const { ask, reload } = useAsk(a, isShown && !ended)
  const [isRestarting, once] = useOnce()
  const flow = useRef<HTMLDivElement>(null)
  const isAtEnd = useRef(true)
  const below = useRef<number | null>(null)
  const isBusy = !a.isStopped && !ended && a.state === State.Working
  const blocks = useMemo(() => blocksOf([...talk.items, ...talk.running]), [talk.items, talk.running])
  const isReading = !ended && !chat.isRead && !talk.items.length
  const latest = openGroup(blocks, isBusy || a.state === State.Needs)
  useDom(
    flow,
    el => {
      if (below.current !== null) {
        el.scrollTop = el.scrollHeight - below.current
        below.current = null
      } else if (isAtEnd.current) el.scrollTop = el.scrollHeight
    },
    [talk, sending, ask, isBusy, isShown, chat.notSent, chat.menu],
  )
  const settled = () => {
    reload()
    setTimeout(reload, SAME_TURN_MS)
  }
  const holdPlace = () => {
    const el = flow.current
    if (!el?.clientHeight) return false
    below.current = el.scrollHeight - el.scrollTop
    return true
  }
  const placeholder = ask?.kind === 'permission' ? 'Say what to do instead, which denies it' : ask?.kind === 'question' ? 'Say something else, which skips the question' : ''
  return (
    <div class="chat" hidden={!isShown} data-testid="chat">
      <div
        ref={flow}
        class="chat-flow"
        role="log"
        aria-label="Chat"
        onScroll={e => {
          const el = e.currentTarget
          isAtEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END
        }}
      >
        <div class="chat-column">
          {talk.hasOlder && <ShowOlder older={{ ...chat.paging, loaded: talk.items.length, load: () => void chat.older(holdPlace) }} />}
          {chat.why && (
            <Banner tone={Tone.Danger} role="alert">
              Couldn’t read the chat: {chat.why}
            </Banner>
          )}
          {ended && !talk.items.length && <Empty isSmall>This agent has ended. Its chat is under Past.</Empty>}
          {isReading && (
            <Empty isSmall isLate>
              Reading the chat…
            </Empty>
          )}
          {!ended && chat.isRead && !chat.why && !talk.items.length && !sending.length && <Empty isSmall>Nothing said yet.</Empty>}
          {blocks.map(b => (
            <ChatBlock key={b.n} b={b} isLatest={b.n === latest} />
          ))}
          {isBusy && (
            <div class={isReading ? 'chat-live late' : 'chat-live'} role="status">
              <Ink tone={Tone.Info}>
                <Glyph mark={STATE.working.glyph} />
              </Ink>
              <span class="ellipsis shimmer">
                Working · {ago(a.stateSince)} <span class="mono chat-doing">{a.cmd}</span>
              </span>
            </div>
          )}
          {talk.queued.map(({ text, images }, i) => (
            <You key={i} text={text} images={images} isWaiting />
          ))}
          {talk.queued.length > 0 && <span class="chat-under sub small">Waits for this step to end</span>}
          {sending.map(s => (
            <You key={s.id} text={s.text} images={s.images} isWaiting />
          ))}
          {chat.menu && <TerminalOnly text={`${chat.menu} opened a menu that only the terminal can show.`} toTerminal={onTerminal} />}
        </div>
      </div>
      {!ended && (
        <div class="chat-foot">
          {chat.notSent && <TerminalOnly isBad text={`Not sent. ${chat.notSent}`} toTerminal={onTerminal} />}
          {ask && <AskCard a={a} ask={ask} settled={settled} skip={chat.stop} toTerminal={onTerminal} />}
          {a.isStopped ? (
            <div class="chat-says">
              <span class="grow">This agent is stopped. Restart it to carry on.</span>
              <Button kind="main" disabled={isRestarting} onClick={() => void once(() => actOn('POST /v1/agents/{agentId}/restart', { agentId: a.id }))}>
                {isRestarting ? 'Restarting…' : 'Restart'}
              </Button>
            </div>
          ) : (
            <Composer a={a} isShown={isShown} isBusy={isBusy} mode={talk.mode} placeholder={placeholder} onSend={(text, images) => chat.say(text, images, ask?.kind === 'permission' ? ask.id : ask?.kind === 'question' ? ask.prompt : undefined)} onStop={() => void chat.stop()} />
          )}
        </div>
      )}
    </div>
  )
}
