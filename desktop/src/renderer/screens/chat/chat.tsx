import { useMemo, useState } from 'preact/hooks'
import type { Subagent } from '../../../../../backend/services/chat/items.ts'
import { type Agent, State, ago, useOnce } from '../../api.ts'
import { actOn } from '../../endpoints.ts'
import { Button } from '../../button.tsx'
import { Glyph } from '../../icons.tsx'
import { Ink } from '../../parts.tsx'
import { STATE, Tone } from '../../states.ts'
import { Empty } from '../../ui.tsx'
import { AskCard, TerminalOnly, useAsk } from './ask.tsx'
import { Composer } from './composer.tsx'
import { Flow } from './flow.tsx'
import { ChatBlock, You } from './items.tsx'
import { blocksOf, halted, latestOf, openGroup } from './model.ts'
import { Strip } from './strip.tsx'
import { SubChat } from './subchat.tsx'
import { useTalk } from './talk.ts'

const SAME_TURN_MS = 400

type ChatProps = { a: Agent; isShown?: boolean; ended?: boolean; onTerminal: () => void }

export function Chat({ a, isShown = true, ended = false, onTerminal }: ChatProps) {
  const chat = useTalk(a, isShown && !ended)
  const { sending } = chat
  const isLive = !a.isStopped && !ended
  const talk = useMemo(() => (isLive ? chat.talk : halted(chat.talk)), [chat.talk, isLive])
  const [opened, setOpened] = useState<Subagent | null>(null)
  const { ask, reload } = useAsk(a, isShown && !ended)
  const [isRestarting, once] = useOnce()
  const isBusy = isLive && a.state === State.Working
  const blocks = useMemo(() => blocksOf([...talk.items, ...talk.running]), [talk.items, talk.running])
  const isReading = !ended && !chat.isRead && !talk.items.length
  const latest = openGroup(blocks, isBusy || a.state === State.Needs)
  const settled = () => {
    reload()
    setTimeout(reload, SAME_TURN_MS)
  }
  const placeholder = ask?.kind === 'permission' ? 'Say what to do instead, which denies it' : ask?.kind === 'question' ? 'Say something else, which skips the question' : ''
  return (
    <div class="chat" hidden={!isShown} data-testid="chat">
      {opened ? (
        <SubChat key={opened.id} a={a} x={latestOf(talk, opened)} isShown={isShown && !ended} isLive={isLive} back="Back to chat" onBack={() => setOpened(null)} />
      ) : (
        <Flow label="Chat" hasOlder={talk.hasOlder} why={chat.why} paging={chat.paging} loaded={talk.items.length} onOlder={chat.older} follows={[talk, sending, ask, isBusy, isShown, chat.notSent, chat.menu]}>
          {ended && !talk.items.length && <Empty isSmall>This agent has ended. Its chat is under Past.</Empty>}
          {isReading && (
            <Empty isSmall isLate>
              Reading the chat…
            </Empty>
          )}
          {!ended && chat.isRead && !chat.why && !talk.items.length && !sending.length && <Empty isSmall>Nothing said yet.</Empty>}
          {blocks.map(b => (
            <ChatBlock key={b.n} b={b} isLatest={b.n === latest} onOpen={setOpened} />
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
        </Flow>
      )}
      {!ended && (!opened || ask) && (
        <div class="chat-foot">
          {chat.notSent && <TerminalOnly isBad text={`Not sent. ${chat.notSent}`} toTerminal={onTerminal} />}
          {ask && <AskCard a={a} ask={ask} settled={settled} skip={chat.stop} toTerminal={onTerminal} />}
          {!opened && <Strip tasks={talk.tasks} agents={talk.agents} isBusy={isBusy} onOpen={setOpened} />}
          {opened ? null : a.isStopped ? (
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
