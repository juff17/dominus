import { STATE, Tone, needsYou } from '../../states.ts'
import { Dialog, Screen, go, openDialog } from '../../api.ts'
import { Mood, type WatchRow, handoff, useWatchers, watchRows } from '../logs/reports.ts'
import { LogsTab } from '../logs/tabs.tsx'
import { MOOD } from '../logs/watchers.tsx'
import { Frame, type MenuAct, type Shown, ShownKind, readShown, short, staleHot, useRead } from './frame.tsx'
import { Dot, Ink, Light } from '../../parts.tsx'
import { PeekKind, type WidgetProps, isOn } from './peek.ts'
import { Button } from '../../button.tsx'

const BUTTON_FROM_PX = 340
const SERVICE_FROM_PX = 500

const openWatchers = (id?: string) => void go({ screen: Screen.Logs, tab: LogsTab.Watchers, id })

export function LogWatchers({ chrome, peek, peeked }: WidgetProps) {
  const r = useRead(useWatchers())
  const rows = r.data ? watchRows(r.data) : []
  const needs = rows.filter(x => x.mood === Mood.Needs).length
  const on = isOn(peeked, PeekKind.Watcher)
  const add: MenuAct = { name: 'Add a watcher', run: () => peek({ kind: PeekKind.NewWatcher, id: '' }) }
  const none: Shown = { kind: ShownKind.Empty, text: 'Nothing is watching your logs.', act: add }
  return (
    <Frame chrome={chrome} acts={chrome.editing ? [] : [add]} count={r.data ? rows.length : undefined} hot={staleHot(r) ?? (needs ? { text: needsYou(needs), tone: STATE.needs.tone } : null)} shown={readShown(r, 'the watchers') ?? (rows.length ? null : none)}>
      <ul class="hw-list">
        {rows.map(x => (
          <Row key={x.id} x={x} px={chrome.px} isOn={on(x.id)} open={() => (x.isKept ? peek({ kind: PeekKind.Watcher, id: x.id }) : openWatchers())} />
        ))}
      </ul>
    </Frame>
  )
}

function Row({ x, px, isOn: on, open }: { x: WatchRow; px: number; isOn: boolean; open: () => void }) {
  const isHot = x.mood === Mood.Needs
  const { needs } = x
  return (
    <li class={`hw-r hw-watch${on ? ' sel' : ''}`} title={`${x.name}: ${x.say}`}>
      <button type="button" class="hw-hit" aria-label={`Open ${x.name}`} onClick={open} />
      <Dot size={8} tone={x.isBad ? Tone.Danger : MOOD[x.mood]} />
      <span class="hw-watch-text">
        <span class="hw-watch-name">
          <b class="ellipsis">{x.name}</b>
          {px >= SERVICE_FROM_PX && x.service && <span class="mono sub">{x.service}</span>}
        </span>
        <Ink class={`ellipsis${x.mood === Mood.Busy && !x.isBad ? ' shimmer' : ''}`} tone={x.isBad ? Tone.Danger : isHot ? Tone.Warn : Tone.Quiet}>
          {x.say}
          {x.mood === Mood.Busy && !x.isBad && <Light words={x.say} />}
        </Ink>
      </span>
      {needs && px >= BUTTON_FROM_PX && (
        <Button size="small" onClick={() => openDialog(Dialog.NewAgent, { prompt: handoff(needs.report, needs.others) })}>
          Start an agent
        </Button>
      )}
      <span class="age">{short(x.at)}</span>
    </li>
  )
}
