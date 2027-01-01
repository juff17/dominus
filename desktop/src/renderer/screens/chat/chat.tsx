import { useMemo, useState } from 'preact/hooks'
import type { Subagent } from '../../../../../backend/services/chat/items.ts'
import { type Agent, State, useOnce } from '../../api.ts'
import { actOn } from '../../endpoints.ts'
import { Button } from '../../button.tsx'
import { GlyphBox } from '../../parts.tsx'
import { Tone } from '../../states.ts'
import { Empty } from '../../ui.tsx'
import { AskCard, TerminalOnly, useAsk, useLimit } from './ask.tsx'
import { Composer } from './composer.tsx'
import { Flow } from './flow.tsx'
import { Blocks, LiveLine, You } from './items.tsx'
import { blocksOf, halted, keptFrom, latestOf, openGroup } from './model.ts'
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
  const isBusy = isLive && a.state === State.Working && !a.isFree
  const last = talk.items.at(-1)
  const isAtLimit = isShown && isLive && !isBusy && a.state !== State.Needs && last?.kind === 'notice' && last.isLimit === true
  const continuing = useLimit(a, isAtLimit, last?.n ?? -1)
  const blocks = useMemo(() => blocksOf([...talk.items, ...talk.running]), [talk.items, talk.running])
  const from = useMemo(() => keptFrom(blocks), [blocks])
  const isReading = !ended && !chat.isRead && !talk.items.length
  const latest = openGroup(blocks, isBusy || a.state === State.Needs)
  const settled = () => {
    reload()
    setTimeout(reload, SAME_TURN_MS)
  }
  const placeholder = ask?.kind === 'permission' ? 'Say what to do instead, which denies it' : ask?.kind === 'question' ? 'Say something else, which skips the question' : isLive && a.isFree ? 'The agent is free to chat while its subagents work' : ''
  return (
    <div class="chat" hidden={!isShown} data-testid="chat">
      {opened && <SubChat key={opened.id} a={a} x={latestOf(talk, opened)} isShown={isShown} isLive={isLive} ended={ended} back="Back to chat" onBack={() => setOpened(null)} />}
      <Flow label="Chat" isHidden={!!opened} hasOlder={talk.hasOlder} why={chat.why} paging={chat.paging} loaded={talk.items.length} onOlder={chat.older} onFar={holdPlace => from !== null && chat.forget(from, holdPlace)} follows={[talk, sending, ask, isBusy, isShown, chat.notSent, chat.menu, continuing]}>
        {ended && !talk.items.length && <Empty isSmall>This agent has ended. Its chat is under Past.</Empty>}
        {!ended && !chat.why && !talk.items.length && !sending.length && (
          <Empty isSmall isLate>
            {chat.isRead ? 'Nothing said yet.' : 'Reading the chat…'}
          </Empty>
        )}
        <Blocks blocks={blocks} latest={latest} from={from} onOpen={setOpened} />
        {isBusy && <LiveLine since={a.stateSince} doing={a.cmd} isLate={isReading} />}
        {talk.queued.map(({ text, images }, i) => (
          <You key={i} text={text} images={images} isWaiting />
        ))}
        {talk.queued.length > 0 && <span class="chat-under sub small">Waits for this step to end</span>}
        {sending.map(s => (
          <You key={s.id} text={s.text} images={s.images} isWaiting />
        ))}
        {continuing && (
          <div class="chat-says" role="status">
            <GlyphBox look={{ glyph: '▲', tone: Tone.Warn }} />
            <span class="grow">{continuing}</span>
            <Button size="small" onClick={onTerminal}>
              Open terminal
            </Button>
          </div>
        )}
        {chat.menu && <TerminalOnly text={`${chat.menu} opened a menu that only the terminal can show.`} toTerminal={onTerminal} />}
      </Flow>
      {!ended && (
        <div class="chat-foot" hidden={!!opened && !ask && !chat.notSent}>
          {chat.notSent && <TerminalOnly isBad text={`Not sent. ${chat.notSent}`} toTerminal={onTerminal} />}
          {ask && <AskCard a={a} ask={ask} settled={settled} skip={chat.stop} toTerminal={onTerminal} />}
          <div class="chat-write" hidden={!!opened}>
            <Strip tasks={talk.tasks} agents={talk.agents} isBusy={isBusy} onOpen={setOpened} />
            {a.isStopped ? (
              <div class="chat-says">
                <span class="grow">This agent is stopped. Restart it to carry on.</span>
                <Button kind="main" disabled={isRestarting} onClick={() => void once(() => actOn('POST /v1/agents/{agentId}/restart', { agentId: a.id }))}>
                  {isRestarting ? 'Restarting…' : 'Restart'}
                </Button>
              </div>
            ) : (
              <Composer a={a} isShown={isShown && !opened} isBusy={isBusy} mode={talk.mode} placeholder={placeholder} onSend={(text, images) => chat.say(text, images, ask?.kind === 'permission' ? ask.id : ask?.kind === 'question' ? ask.prompt : undefined)} onStop={chat.stop} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
