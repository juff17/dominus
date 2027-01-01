import { useState } from 'preact/hooks'
import { prRef } from '../../../../../backend/core/pr-label.ts'
import { Whose, say } from '../../api.ts'
import { actOn, useGotCurrent } from '../../endpoints.ts'
import { useSteady, useSync, useWhileShown } from '../../effects.ts'
import { countOf } from '../../fold.ts'
import { Banner, Check } from '../../parts.tsx'
import { Tone } from '../../states.ts'
import { Empty, Search, Seg } from '../../ui.tsx'
import { couldntRead } from '../../read-names.ts'
import { TicketForm } from '../drafts.tsx'
import { HostBanner } from '../logins.tsx'
import { WatchForm } from '../logs/menus.tsx'
import { AttachForm, PipeWatch, attachFrom } from '../monitor-attach.tsx'

const form = attachFrom('hub')

export function NewMonitor({ onStarted }: { onStarted: () => void }) {
  const read = useGotCurrent('GET /v1/prs')
  const { data, error } = read
  const [whose, setWhose] = useState<Whose>(Whose.Mine)
  const [q, setQ] = useState('')
  form.useChanges()
  useSync(() => form.leave, [])
  const { marked = [] } = form.picks()
  const setMarked = (urls: readonly string[]) => form.pick({ marked: urls })
  const started = useWhileShown(onStarted)
  const ql = q.trim().toLowerCase()
  const theirs = (data?.prs ?? []).filter(p => (whose === Whose.Mine ? p.mine : p.review))
  const free = theirs.filter(p => !p.monitorKey)
  const list = free.filter(p => !ql || `${p.repo} ${p.number} ${p.title} ${p.head}`.toLowerCase().includes(ql))
  const chosen = (data?.prs ?? []).filter(p => marked.includes(p.url) && !p.monitorKey)
  const sent = useSteady((urls: readonly string[]) => {
    setMarked((form.picks().marked ?? []).filter(u => !urls.includes(u)))
    if (chosen.every(p => urls.includes(p.url))) started()
  })
  const none = data?.isRefreshing && !theirs.length ? 'Reading your PRs…' : free.length ? `No PR matches “${q.trim()}”.` : theirs.length ? 'Every PR here has a monitor.' : 'No PRs here.'
  return (
    <div class="hub-start">
      <div class="hub-start-cols">
        <section aria-label="PRs without a monitor" class="hub-start-prs">
          <div class="hub-start-bar">
            <Seg label="Whose" value={whose} options={[Whose.Mine, Whose.Reviewer] as const} names={data ? { mine: `Mine ${countOf(data.counts.mine)}`, reviewer: `Reviewer ${countOf(data.counts.reviewer)}` } : { mine: 'Mine', reviewer: 'Reviewer' }} onChange={setWhose} />
            <Search label="Filter PRs" value={q} onInput={setQ} width={220} />
          </div>
          {data?.hosts.filter(h => !h.isOk || h.isPartial).map(h => <HostBanner key={h.host} h={h} after={() => void actOn('POST /v1/prs/refresh')} />)}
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
        <AttachForm form={form} prs={chosen} read={read} close={() => setMarked([])} onStarted={sent} />
      </div>
      <PipeWatch onStarted={() => sent([])} />
    </div>
  )
}

export function NewWatcher({ onStarted }: { onStarted: (id: string) => void }) {
  const started = useWhileShown(onStarted)
  return (
    <div class="hub-start">
      <WatchForm
        place=""
        from="It finds the services to read itself. Name one to start there."
        onStarted={started}
      />
    </div>
  )
}

export function NewTicket({ onWritten, close }: { onWritten: () => void; close: () => void }) {
  const written = useWhileShown(onWritten)
  return (
    <div class="hub-ticket">
      <TicketForm
        onWritten={() => {
          say({ isOk: true, message: 'Writing the draft. It waits for you in Tickets › Drafts.' })
          written()
        }}
        close={close}
      />
    </div>
  )
}
