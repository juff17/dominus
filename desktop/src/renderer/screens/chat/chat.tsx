import { useMemo, useRef } from 'preact/hooks'
import { type Agent, State, ago, openAgent, useOnce } from '../../api.ts'
import { actOn } from '../../endpoints.ts'
import { Button } from '../../button.tsx'
import { useDom, useSync } from '../../effects.ts'
import { Glyph } from '../../icons.tsx'
import { Banner, Ink } from '../../parts.tsx'
import { STATE, Tone } from '../../states.ts'
import { Empty } from '../../ui.tsx'
import { PopTab } from '../../../main/popaddress.ts'
import type { Typer } from '../terminal.tsx'
import { AskCard, TerminalOnly, useAsk } from './ask.tsx'
import { Composer } from './composer.tsx'
import { ChatBlock, You } from './items.tsx'
import { blocksOf, openGroup } from './model.ts'
import { chatTyper, useTalk } from './talk.ts'

const NEAR_END = 60
const SAME_TURN_MS = 400

type ChatProps = { a: Agent; isShown?: boolean; ended?: boolean; onTyper?: (t: Typer | null) => void; onTerminal?: () => void }

export function Chat({ a, isShown = true, ended = false, onTyper, onTerminal }: ChatProps) {
  const chat = useTalk(a, isShown && !ended)
  const { talk, sending } = chat
  const { ask, reload } = useAsk(a, isShown && !ended)
  const [isRestarting, once] = useOnce()
  const flow = useRef<HTMLDivElement>(null)
  const isAtEnd = useRef(true)
  const below = useRef<number | null>(null)
  const isBusy = !a.isStopped && !ended && a.state === State.Working
  const blocks = useMemo(() => blocksOf([...talk.items, ...talk.running]), [talk.items, talk.running])
  const latest = openGroup(blocks, isBusy || a.state === State.Needs)
  const toTerminal = onTerminal ?? (() => void openAgent(a, PopTab.Terminal))
  useSync(() => {
    if (a.isStopped || ended) return null
    onTyper?.(chatTyper(a.id))
    return () => onTyper?.(null)
  }, [a.id, a.isStopped, ended])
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
  const older = () => {
    const el = flow.current
    if (el) below.current = el.scrollHeight - el.scrollTop
    void chat.older()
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
          {talk.hasOlder && (
            <button type="button" class="link more-btn" onClick={older}>
              Show older
            </button>
          )}
          {chat.why && (
            <Banner tone={Tone.Danger} role="alert">
              Couldn’t read the chat: {chat.why}
            </Banner>
          )}
          {ended && !talk.items.length && <Empty isSmall>This agent has ended. Its chat is under Past.</Empty>}
          {!ended && !chat.isRead && !talk.items.length && <Empty isSmall>Reading the chat…</Empty>}
          {!ended && chat.isRead && !chat.why && !talk.items.length && !sending.length && <Empty isSmall>Nothing said yet.</Empty>}
          {blocks.map(b => (
            <ChatBlock key={b.n} b={b} isLatest={b.n === latest} />
          ))}
          {isBusy && (
            <div class="chat-live" role="status">
              <Ink tone={Tone.Info}>
                <Glyph mark={STATE.working.glyph} />
              </Ink>
              <span class="nowrap">Working · {ago(a.stateSince)}</span>
              <span class="mono ellipsis">{a.cmd}</span>
            </div>
          )}
          {talk.queued.map((text, i) => (
            <You key={i} text={text} isWaiting />
          ))}
          {talk.queued.length > 0 && <span class="chat-under sub small">Waits for this step to end</span>}
          {sending.map(s => (
            <You key={s.id} text={s.text} isWaiting />
          ))}
          {chat.menu && <TerminalOnly text={`${chat.menu} opened a menu that only the terminal can show.`} toTerminal={toTerminal} />}
        </div>
      </div>
      {!ended && (
        <div class="chat-foot">
          {chat.notSent && <TerminalOnly isBad text={`Not sent. ${chat.notSent}`} toTerminal={toTerminal} />}
          {ask && <AskCard a={a} ask={ask} settled={settled} skip={chat.stop} toTerminal={toTerminal} />}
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
