import { useEffect, useRef, useState } from 'preact/hooks'
import { prRef } from '../../../../../backend/core/pr-label.ts'
import { Whose, act, say, useApi } from '../../api.ts'
import { Banner, Check } from '../../parts.tsx'
import { Tone } from '../../states.ts'
import { Empty, Search, Seg } from '../../ui.tsx'
import { couldntRead } from '../../read-names.ts'
import { TicketForm } from '../drafts.tsx'
import { HostBanner } from '../logins.tsx'
import { WatchForm } from '../logs/menus.tsx'
import { AttachForm, PipeWatch } from '../monitor-attach.tsx'
import type { PrList } from '../monitors.tsx'

function useWhileShown<A extends unknown[]>(run: (...a: A) => void): (...a: A) => void {
  const isShown = useRef(true)
  useEffect(
    () => () => {
      isShown.current = false
    },
    [],
  )
  return (...a) => {
    if (isShown.current) run(...a)
  }
}

export function NewMonitor({ onStarted }: { onStarted: () => void }) {
  const { data, error } = useApi<PrList>('/v1/prs')
  const [whose, setWhose] = useState<Whose>(Whose.Mine)
  const [q, setQ] = useState('')
  const [marked, setMarked] = useState<readonly string[]>([])
  const started = useWhileShown(onStarted)
  const ql = q.trim().toLowerCase()
  const theirs = (data?.prs ?? []).filter(p => (whose === Whose.Mine ? p.mine : p.review))
  const free = theirs.filter(p => !p.monitorKey)
  const list = free.filter(p => !ql || `${p.repo} ${p.number} ${p.title} ${p.head}`.toLowerCase().includes(ql))
  const chosen = (data?.prs ?? []).filter(p => marked.includes(p.url) && !p.monitorKey)
  const none = data?.isRefreshing && !theirs.length ? 'Reading your PRs…' : free.length ? `No PR matches “${q.trim()}”.` : theirs.length ? 'Every PR here has a monitor.' : 'No PRs here.'
  return (
    <div class="hub-start">
      <div class="hub-start-cols">
        <section aria-label="PRs without a monitor" class="hub-start-prs">
          <div class="hub-start-bar">
            <Seg label="Whose" value={whose} options={[Whose.Mine, Whose.Reviewer] as const} names={data ? { mine: `Mine ${data.counts.mine}`, reviewer: `Reviewer ${data.counts.reviewer}` } : { mine: 'Mine', reviewer: 'Reviewer' }} onChange={setWhose} />
            <Search label="Filter PRs" value={q} onInput={setQ} width={220} />
          </div>
          {data?.hosts.filter(h => !h.isOk || h.isPartial).map(h => <HostBanner key={h.host} h={h} after={() => void act('POST', '/v1/prs/refresh')} />)}
          {!data && error ? (
            <Banner tone={Tone.Danger} role="alert">
              {couldntRead('your PRs', error)}
            </Banner>
          ) : !data ? (
            <Empty>Reading your PRs…</Empty>
          ) : list.length ? (
            <div class="hub-start-list">
              {list.map(p => (
                <div key={p.url} class="hub-start-pr" data-pr={p.url}>
                  <Check on={marked.includes(p.url)} onChange={on => setMarked(on ? [...marked, p.url] : marked.filter(u => u !== p.url))}>
                    <span class="hub-start-text">
                      <span class="ellipsis">{p.title}</span>
                      <span class="mono sub ellipsis">
                        {p.repo} {prRef(p.forge, p.number)}
                      </span>
                    </span>
                  </Check>
                </div>
              ))}
            </div>
          ) : (
            <Empty>{none}</Empty>
          )}
        </section>
        <AttachForm prs={chosen} attach={data?.attach} close={() => setMarked([])} onStarted={started} />
      </div>
      <PipeWatch onStarted={started} />
    </div>
  )
}

let typedWatch = ''

export function NewWatcher({ onStarted }: { onStarted: (id: string) => void }) {
  const started = useWhileShown(onStarted)
  return (
    <div class="hub-start">
      <WatchForm
        place=""
        from="It finds the services to read itself. Name one to start there."
        typed={typedWatch}
        onTyped={text => {
          typedWatch = text
        }}
        onStarted={id => {
          typedWatch = ''
          started(id)
        }}
      />
    </div>
  )
}

let typedTicket = ''

export function NewTicket({ onWritten, close }: { onWritten: () => void; close: () => void }) {
  const written = useWhileShown(onWritten)
  return (
    <div class="hub-ticket">
      <TicketForm
        typed={typedTicket}
        onTyped={text => {
          typedTicket = text
        }}
        onWritten={() => {
          typedTicket = ''
          say({ isOk: true, message: 'Writing the draft. It waits for you in Tickets › Drafts.' })
          written()
        }}
        close={close}
      />
    </div>
  )
}
