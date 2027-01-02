import { useMemo, useState } from 'preact/hooks'
import type { Subagent } from '../../../../../backend/services/chat/items.ts'
import { SubagentState } from '../../../../../backend/services/chat/kinds.ts'
import type { Agent } from '../../api.ts'
import { Button } from '../../button.tsx'
import { ICON } from '../../icons.tsx'
import { Badge } from '../../parts.tsx'
import { STATE } from '../../states.ts'
import { Empty } from '../../ui.tsx'
import { LimitBox } from './ask.tsx'
import { useLasted } from './agents.tsx'
import { Flow } from './flow.tsx'
import { Blocks, LiveLine } from './items.tsx'
import { blocksOf, halted, keptFrom, latestOf, limitOf, openGroup } from './model.ts'
import { useTalk } from './talk.ts'

type SubChatProps = { a: Agent; x: Subagent; isShown: boolean; isLive: boolean; ended: boolean; back: string; onBack: () => void }

export function SubChat({ a, x, isShown, isLive, ended, back, onBack }: SubChatProps) {
  const chat = useTalk(a, isShown && !ended, x.id)
  const talk = useMemo(() => (isLive ? chat.talk : halted(chat.talk)), [chat.talk, isLive])
  const [opened, setOpened] = useState<Subagent | null>(null)
  const lasted = useLasted(x)
  const isBusy = x.state === SubagentState.Working
  const blocks = useMemo(() => blocksOf([...talk.items, ...talk.running]), [talk])
  const from = useMemo(() => keptFrom(blocks), [blocks])
  const latest = openGroup(blocks, isBusy)
  const limit = isBusy ? null : limitOf(talk.items)
  const nested = opened && <SubChat key={opened.id} a={a} x={latestOf(talk, opened)} isShown={isShown} isLive={isLive} ended={ended} back="Back" onBack={() => setOpened(null)} />
  return (
    <>
      {nested}
      <div class="chat-sub" hidden={!!opened}>
        <header class="chat-subhead">
          <Button size="small" icon={ICON.back} onClick={onBack}>
            {back}
          </Button>
          <h2 class="ellipsis">{x.name || x.type}</h2>
          <Badge look={STATE[x.state]} isSmall />
          <span class="sub small nowrap">{[x.type, lasted].filter(Boolean).join(' · ')}</span>
        </header>
        <Flow label={x.name || x.type} hasOlder={talk.hasOlder} why={chat.why} paging={chat.paging} loaded={talk.items.length} onOlder={chat.older} onFar={holdPlace => from !== null && chat.forget(from, holdPlace)} follows={[talk, isBusy, isShown]}>
          {!talk.items.length && !chat.why && <Empty isSmall isLate={!ended}>{ended ? 'This agent has ended. Its chat is under Past.' : chat.isRead ? 'Nothing said yet.' : 'Reading the chat…'}</Empty>}
          <Blocks blocks={blocks} latest={latest} from={from} onOpen={setOpened} />
          {isBusy && <LiveLine since={x.startedAt} doing={x.doing} />}
        </Flow>
        <div class="chat-foot">
          {limit && <LimitBox limit={limit} />}
          <div class="chat-says">You can read this but not write in it. It reports to the agent that started it.</div>
        </div>
      </div>
    </>
  )
}
