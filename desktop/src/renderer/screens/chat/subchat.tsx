import { useMemo, useState } from 'preact/hooks'
import { type Subagent, SubagentState } from '../../../../../backend/services/chat/items.ts'
import type { Agent } from '../../api.ts'
import { Button } from '../../button.tsx'
import { Glyph, ICON } from '../../icons.tsx'
import { Badge, Ink } from '../../parts.tsx'
import { STATE, Tone } from '../../states.ts'
import { Empty } from '../../ui.tsx'
import { lasted } from './agents.tsx'
import { Flow } from './flow.tsx'
import { ChatBlock } from './items.tsx'
import { blocksOf, halted, latestOf, openGroup } from './model.ts'
import { useTalk } from './talk.ts'

type SubChatProps = { a: Agent; x: Subagent; isShown: boolean; isLive: boolean; back: string; onBack: () => void }

export function SubChat({ a, x, isShown, isLive, back, onBack }: SubChatProps) {
  const chat = useTalk(a, isShown, x.id)
  const talk = useMemo(() => (isLive ? chat.talk : halted(chat.talk)), [chat.talk, isLive])
  const [opened, setOpened] = useState<Subagent | null>(null)
  const isBusy = x.state === SubagentState.Working
  const blocks = useMemo(() => blocksOf([...talk.items, ...talk.running]), [talk])
  const latest = openGroup(blocks, isBusy)
  if (opened) return <SubChat key={opened.id} a={a} x={latestOf(talk, opened)} isShown={isShown} isLive={isLive} back="Back" onBack={() => setOpened(null)} />
  return (
    <>
      <header class="chat-subhead">
        <Button size="small" icon={ICON.back} onClick={onBack}>
          {back}
        </Button>
        <h2 class="ellipsis">{x.name || x.type}</h2>
        <Badge look={STATE[x.state]} isSmall />
        <span class="sub small nowrap">{[x.type, lasted(x)].filter(Boolean).join(' · ')}</span>
      </header>
      <Flow label={x.name || x.type} hasOlder={talk.hasOlder} why={chat.why} paging={chat.paging} loaded={talk.items.length} onOlder={chat.older} follows={[talk, isBusy, isShown]}>
        {!talk.items.length && !chat.why && <Empty isSmall>{chat.isRead ? 'Nothing said yet.' : 'Reading the chat…'}</Empty>}
        {blocks.map(b => (
          <ChatBlock key={b.n} b={b} isLatest={b.n === latest} onOpen={setOpened} />
        ))}
        {isBusy && (
          <div class="chat-live" role="status">
            <Ink tone={Tone.Info}>
              <Glyph mark={STATE.working.glyph} />
            </Ink>
            <span class="nowrap">Working · {lasted(x)}</span>
            <span class="mono ellipsis">{x.doing}</span>
          </div>
        )}
      </Flow>
      <div class="chat-foot">
        <div class="chat-says">You can read this but not write in it. It reports to the agent that started it.</div>
      </div>
    </>
  )
}
