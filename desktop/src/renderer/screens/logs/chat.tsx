import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, act, call, messageOf, say, useApi, useLive, useSetting } from '../../api.ts'
import { ICON, Icon, STATE } from '../../ui.tsx'
import { AgentTerminal, stopAgent } from '../session.tsx'
import type { Typer } from '../terminal.tsx'

const ChatState = { None: 'none', Running: 'running', Stopped: 'stopped' } as const
type ChatState = (typeof ChatState)[keyof typeof ChatState]
type Chat = { id: string; agentId: string | null; jobId: string; state: ChatState }
type Waiting = { text: string; isSent: boolean }
export type ChatHandle = { name: string; state: Chat['state']; agent: Agent | undefined; isStarting: boolean; queued: ReadonlySet<string>; open: () => Promise<boolean>; type: (text: string, isSent: boolean) => void; onTyper: (t: Typer | null) => void }

const LIST_MS = 60_000

const queues = new Map<string, readonly Waiting[]>()
const queueListeners = new Set<() => void>()
const queueOf = (env: string): readonly Waiting[] => queues.get(env) ?? []
function setQueue(env: string, change: (q: readonly Waiting[]) => readonly Waiting[]): void {
  queues.set(env, change(queueOf(env)))
  for (const l of queueListeners) l()
}

export const sendTo = (env: string, text: string, isSent: boolean): void => setQueue(env, q => (q.some(x => x.text === text) ? q : [...q, { text, isSent }]))

export function useChat(env: string): ChatHandle {
  const { data, reload } = useApi<{ chats: Chat[] }>('/v1/logs/chats')
  const { snapshot } = useLive()
  const [startingEnv, setStarting] = useState('')
  const typer = useRef<{ env: string; type: Typer } | null>(null)
  const [ready, setReady] = useState(0)
  const busy = useRef(false)
  const chat = data?.chats.find(c => c.id === env)
  const agent = snapshot?.agents.find(a => a.id === chat?.agentId || (chat?.jobId && a.jobId === chat.jobId))
  const state = agent ? (agent.isStopped ? 'stopped' : 'running') : (chat?.state ?? ChatState.None)
  const isStarting = startingEnv === env
  const queue = queueOf(env)

  useEffect(() => {
    const l = () => setReady(n => n + 1)
    queueListeners.add(l)
    return () => void queueListeners.delete(l)
  }, [])
  useEffect(() => {
    if (!isStarting) return
    if (agent && !agent.isStopped) return setStarting('')
    const t = setTimeout(() => setStarting(''), LIST_MS)
    return () => clearTimeout(t)
  }, [isStarting, agent?.id, agent?.isStopped])

  const open = async (): Promise<boolean> => {
    if (state === ChatState.Running || isStarting) return true
    setStarting(env)
    const r = await call('POST', '/v1/logs/chats?wait=true', { chatId: env })
    const res = messageOf(r)
    if (!res.isOk) {
      setStarting(was => (was === env ? '' : was))
      say(res)
      return false
    }
    reload()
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
      .catch(() => {
        if (typer.current === at) typer.current = null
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

function Drawer({ name, isOpen, onToggle, last, children, id, dot, actions }: { name: string; isOpen: boolean; onToggle: () => void; last: string; children: preact.ComponentChildren; id: string; dot?: string; actions?: preact.ComponentChildren }) {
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
      <button type="button" class="log-chatbar" aria-label={`Open ${name}`} aria-expanded={isOpen} hidden={isOpen} onClick={onToggle}>
        <span class="mono" style={{ color: 'var(--patina)' }}>
          &gt;
        </span>
        {dot && <span class="dot7" style={{ background: dot }} />}
        <b class="ellipsis" style={{ maxWidth: '40%', flexShrink: 0 }}>
          {name}
        </b>
        <span class="ellipsis grow sub">{last}</span>
        <Icon d={ICON.up} size={13} width={2.2} />
      </button>
      <section ref={me} class="log-chat" aria-label={name} hidden={!isOpen} style={{ height }}>
        <hr
          class="log-grip"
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
        <header>
          {dot && <span class="dot7" style={{ background: dot }} />}
          <b class="ellipsis grow">{name}</b>
          {actions}
          <button type="button" class="icon-btn" aria-label={`Close ${name}`} title="Close" onClick={onToggle}>
            <Icon d={ICON.down} size={12} width={2.4} />
          </button>
        </header>
        {children}
      </section>
    </>
  )
}

const dotOf = (a: Agent | undefined): string => (a ? (a.isStopped ? STATE.stopped.color : STATE[a.state].color) : 'var(--overlay0)')

export function LogsChat({ chat, isOpen, onToggle }: { chat: ChatHandle; isOpen: boolean; onToggle: () => void }) {
  const { agent, state, isStarting } = chat
  const askFirst = useSetting('hub.askStopAgent') !== false
  const [keptFor, setKeptFor] = useState('')
  const [leftFor, setLeftFor] = useState('')
  const live = agent && !agent.isStopped ? agent.id : ''
  useEffect(() => {
    if (!chat.queued.size || !live) return
    setKeptFor(live)
    setLeftFor('')
  }, [chat.queued.size, live])
  useEffect(() => {
    if (!live) setLeftFor('')
  }, [live])
  const isKept = live !== '' && keptFor === live
  const isLeft = live !== '' && leftFor === live
  const end = agent && live && (
    <button type="button" class="icon-btn" aria-label={`End ${chat.name}`} title="End the chat" onClick={() => void stopAgent(agent, askFirst)}>
      <Icon d={ICON.stop} size={12} width={2.4} />
    </button>
  )
  return (
    <Drawer id="chat" name={chat.name} isOpen={isOpen} onToggle={onToggle} last={agent && !agent.isStopped ? agent.cmd : 'Ask about these logs'} dot={dotOf(agent)} actions={end}>
      {agent && live && !isLeft && (isOpen || chat.queued.size > 0 || isKept) && <AgentTerminal key={agent.id} a={agent} isShown={isOpen} onTyper={chat.onTyper} onLeft={() => setLeftFor(agent.id)} />}
      {live && isOpen && !isLeft ? null : (
        <div class="log-chat-empty">
          {isLeft ? (
            <>
              <span class="sub">You left the chat. It keeps running in the background.</span>
              <button type="button" class="b b-accent" onClick={() => setLeftFor('')}>
                Open the chat
              </button>
            </>
          ) : isStarting || state === ChatState.Running ? (
            <span class="sub">Starting the chat…</span>
          ) : (
            <>
              <span class="sub">{state === ChatState.Stopped ? 'The chat is stopped. Its conversation is kept.' : 'Ask about what’s on screen. It can search further back and check pods, and it changes nothing.'}</span>
              <button type="button" class="b b-accent" onClick={() => void chat.open()}>
                {state === ChatState.Stopped ? 'Restart the chat' : 'Start the chat'}
              </button>
            </>
          )}
        </div>
      )}
    </Drawer>
  )
}

export function WatcherChat({ agent, name, isOpen, onToggle, id = 'watcher' }: { agent: Agent | undefined; name: string; isOpen: boolean; onToggle: () => void; id?: string }) {
  return (
    <Drawer id={id} name={name} isOpen={isOpen} onToggle={onToggle} last={agent ? (agent.isStopped ? 'Stopped' : agent.cmd) : 'Its session has ended'} dot={dotOf(agent)}>
      {agent && isOpen ? (
        agent.isStopped ? (
          <div class="log-chat-empty">
            <span class="sub">Its session is stopped.</span>
            <button type="button" class="b b-accent" onClick={() => void act('POST', `/v1/agents/${encodeURIComponent(agent.id)}/restart`)}>
              Restart
            </button>
          </div>
        ) : (
          <AgentTerminal key={agent.id} a={agent} />
        )
      ) : (
        <div class="log-chat-empty">
          <span class="sub">Its session has ended. Its reports stay.</span>
        </div>
      )}
    </Drawer>
  )
}
