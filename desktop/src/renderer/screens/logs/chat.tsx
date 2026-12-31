import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, State, messageOf, say, useLive, useSetting } from '../../api.ts'
import type { LogChat } from '../../../../../backend/services/logs/api.ts'
import { actOn, sendWaiting, useGotCurrent } from '../../endpoints.ts'
import { changes, useAdjust } from '../../effects.ts'
import { STATE, type Tone } from '../../states.ts'
import { Dot } from '../../parts.tsx'
import { ICON, Icon } from '../../icons.tsx'
import { stopAgent } from '../../stopagent.ts'
import { AgentPane } from '../session.tsx'
import type { Typer } from '../terminal.tsx'
import { Button, IconButton } from '../../button.tsx'

const ChatState = { None: 'none', Running: 'running', Stopped: 'stopped' } as const
type Waiting = { text: string; isSent: boolean }
export type ChatHandle = { name: string; state: LogChat['state']; agent: Agent | undefined; isStarting: boolean; queued: ReadonlySet<string>; open: () => Promise<boolean>; type: (text: string, isSent: boolean) => void; onTyper: (t: Typer | null) => void }

const LIST_MS = 60_000

const queues = new Map<string, readonly Waiting[]>()
const queueChanges = changes()
const queueOf = (env: string): readonly Waiting[] => queues.get(env) ?? []
function setQueue(env: string, change: (q: readonly Waiting[]) => readonly Waiting[]): void {
  queues.set(env, change(queueOf(env)))
  queueChanges.tell()
}

export const sendTo = (env: string, text: string, isSent: boolean): void => setQueue(env, q => (q.some(x => x.text === text) ? q : [...q, { text, isSent }]))

export function useChat(env: string): ChatHandle {
  const { data } = useGotCurrent('GET /v1/logs/chats')
  const { snapshot } = useLive()
  const [startingEnv, setStarting] = useState('')
  const typer = useRef<{ env: string; type: Typer } | null>(null)
  const [ready, setReady] = useState(0)
  const busy = useRef(false)
  const told = useRef<Waiting | null>(null)
  const chat = data?.chats.find(c => c.id === env)
  const agent = snapshot?.agents.find(a => a.id === chat?.agentId || (chat?.jobId && a.jobId === chat.jobId))
  const state = agent ? (agent.isStopped ? 'stopped' : 'running') : (chat?.state ?? ChatState.None)
  const isStarting = startingEnv === env
  const queue = queueOf(env)

  queueChanges.useChanges()
  useEffect(() => {
    if (!isStarting) return
    if (agent && !agent.isStopped) return setStarting('')
    const t = setTimeout(() => setStarting(''), LIST_MS)
    return () => clearTimeout(t)
  }, [isStarting, agent?.id, agent?.isStopped])

  const open = async (): Promise<boolean> => {
    if (state === ChatState.Running || isStarting) return true
    setStarting(env)
    const res = messageOf(await sendWaiting('POST /v1/logs/chats', {}, { chatId: env }))
    if (!res.isOk) {
      setStarting(was => (was === env ? '' : was))
      say(res)
      return false
    }
    return true
  }

  useEffect(() => {
    const next = queue[0]
    const at = typer.current
    if (!next || at?.env !== env || busy.current) return
    busy.current = true
    void at
      .type(next.text, { isSent: next.isSent })
      .then(() => setQueue(env, q => q.filter(x => x !== next)))
      .catch((err: unknown) => {
        if (typer.current === at) typer.current = null
        if (told.current === next) return
        told.current = next
        say({ isOk: false, message: `Couldn’t send that to ${env} logs yet, so it waits: ${err instanceof Error ? err.message : String(err)}` })
      })
      .finally(() => {
        busy.current = false
        setReady(n => n + 1)
      })
  }, [queue, ready, env])

  return {
    name: `${env} logs`,
    state,
    agent,
    isStarting,
    queued: new Set(state === ChatState.Running || isStarting ? queue.map(q => q.text) : []),
    open,
    type: (text, isSent) => sendTo(env, text, isSent),
    onTyper: t => {
      if (t) typer.current = { env, type: t }
      else if (typer.current?.env === env) typer.current = null
      if (t) setReady(n => n + 1)
    },
  }
}

const MIN_H = 140
const DEFAULT_H = 260
const heightOf = (key: string): number => Number(localStorage.getItem(`dominus.logs.${key}.height`)) || DEFAULT_H

function Drawer({ name, isOpen, onToggle, says, isWorking, children, id, dot, actions }: { name: string; isOpen: boolean; onToggle: () => void; says: string; isWorking: boolean; children: preact.ComponentChildren; id: string; dot: Tone; actions?: preact.ComponentChildren }) {
  const [height, setHeight] = useState(() => heightOf(id))
  const me = useRef<HTMLElement>(null)
  const size = (h: number) => {
    const most = Math.max(MIN_H, (me.current?.parentElement?.clientHeight ?? 800) - 160)
    const next = Math.round(Math.min(most, Math.max(MIN_H, h)))
    setHeight(next)
    localStorage.setItem(`dominus.logs.${id}.height`, String(next))
  }
  const drag = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement
    const from = { y: e.clientY, h: me.current?.offsetHeight ?? height }
    el.setPointerCapture(e.pointerId)
    const move = (m: PointerEvent) => size(from.h + from.y - m.clientY)
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  return (
    <>
      {!isOpen && (
        <button type="button" class="split-fold log-chatbar" aria-label={`Open ${name}`} aria-expanded={false} onClick={onToggle}>
          <Dot tone={dot} />
          <b>{name}</b>
          <span class="ellipsis grow sub">
            <span class={isWorking ? 'ellipsis shimmer' : undefined}>{says}</span>
          </span>
          <Icon d={ICON.up} size={14} width={2} />
        </button>
      )}
      {isOpen && (
        <hr
          class="split-grip"
          aria-orientation="horizontal"
          aria-label="Resize the chat"
          aria-valuenow={height}
          tabIndex={0}
          onPointerDown={drag}
          onKeyDown={e => {
            if (e.key === 'ArrowUp') size(height + 24)
            else if (e.key === 'ArrowDown') size(height - 24)
          }}
        />
      )}
      <section ref={me} class="split-pane bottom log-chat" aria-label={name} hidden={!isOpen} style={{ height }}>
        <header>
          <Dot tone={dot} />
          <h2>{name}</h2>
          <span class="ellipsis grow sub">
            <span class={isWorking ? 'ellipsis shimmer' : undefined}>{says}</span>
          </span>
          {actions}
          <IconButton icon={ICON.down} label={`Close ${name}`} title="Close" onClick={onToggle} />
        </header>
        {children}
      </section>
    </>
  )
}

const dotOf = (a: Agent | undefined): Tone => (a ? (a.isStopped ? STATE.stopped : STATE[a.state]) : STATE.ended).tone
const isWorking = (a: Agent | undefined): boolean => !!a && !a.isStopped && a.state === State.Working

export function LogsChat({ chat, isOpen, onToggle }: { chat: ChatHandle; isOpen: boolean; onToggle: () => void }) {
  const { agent, state, isStarting } = chat
  const askFirst = useSetting('hub.askStopAgent') !== false
  const [keptFor, setKeptFor] = useState('')
  const [leftFor, setLeftFor] = useState('')
  const live = agent && !agent.isStopped ? agent.id : ''
  useAdjust(() => {
    if (!chat.queued.size || !live) return
    setKeptFor(live)
    setLeftFor('')
  }, [chat.queued.size, live], { isAtStart: true })
  useAdjust(() => {
    if (!live) setLeftFor('')
  }, [live])
  const isKept = live !== '' && keptFor === live
  const isLeft = live !== '' && leftFor === live
  const end = agent && live && (
    <IconButton icon={ICON.stop} isStop label={`Stop ${chat.name}`} title="Stop agent" onClick={() => void stopAgent(agent, askFirst)} />
  )
  return (
    <Drawer id="chat" name={chat.name} isOpen={isOpen} onToggle={onToggle} says={agent && !agent.isStopped ? agent.cmd : 'Ask about these logs'} isWorking={isWorking(agent)} dot={dotOf(agent)} actions={end}>
      {agent && live && !isLeft && (isOpen || chat.queued.size > 0 || isKept) && <AgentPane key={agent.id} a={agent} isShown={isOpen} onTyper={chat.onTyper} onLeft={() => setLeftFor(agent.id)} />}
      {live && isOpen && !isLeft ? null : (
        <div class="log-chat-empty">
          {isLeft ? (
            <>
              <span>You left the chat. It keeps running in the background.</span>
              <Button onClick={() => setLeftFor('')}>
                Open the chat
              </Button>
            </>
          ) : isStarting || state === ChatState.Running ? (
            <span>Starting the chat…</span>
          ) : (
            <>
              <span>{state === ChatState.Stopped ? 'The chat is stopped. Its conversation is kept.' : 'Ask about what’s on screen. It can search further back and check pods, and it changes nothing.'}</span>
              <Button onClick={() => void chat.open()}>
                {state === ChatState.Stopped ? 'Restart the chat' : 'Start the chat'}
              </Button>
            </>
          )}
        </div>
      )}
    </Drawer>
  )
}

function WatcherBody({ agent, missing }: { agent: Agent | undefined; missing: string }) {
  if (!agent)
    return (
      <div class="log-chat-empty">
        <span>{missing}.</span>
      </div>
    )
  if (agent.isStopped)
    return (
      <div class="log-chat-empty">
        <span>This agent is stopped.</span>
        <Button onClick={() => void actOn('POST /v1/agents/{agentId}/restart', { agentId: agent.id })}>
          Restart
        </Button>
      </div>
    )
  return <AgentPane key={agent.id} a={agent} />
}

export function watcherChat(agent: Agent | undefined, missing = 'This agent has ended') {
  const says = agent ? (agent.isStopped ? 'Stopped' : agent.cmd) : missing
  return { name: 'Chat', sub: says, isWorking: isWorking(agent), last: agent && !agent.isStopped && agent.last?.who === 'agent' ? agent.last.text : says, dot: dotOf(agent), body: <WatcherBody agent={agent} missing={missing} /> }
}
