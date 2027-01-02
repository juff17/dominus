import { useState } from 'preact/hooks'
import { Screen, go } from '../api.ts'
import { useOnlyOne } from '../onlyone.ts'
import { actOn, useGot, useGotCurrent, useGotLast } from '../endpoints.ts'
import { useSync, useWhileShown } from '../effects.ts'
import { countOf } from '../fold.ts'
import { Ago, Ages, Dialog, Tag, Badge } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import type { Tone } from '../states.ts'
import { keptForms } from '../keptform.ts'
import { Empty, ImageFor, Seg, forget, useKeptForm } from '../ui.tsx'
import { type Draft, DraftState, STATE, titleOf } from './draft-model.ts'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { DraftCard } from './draft-card.tsx'
import { neighboursOf } from './draft-paging.ts'
import { Button } from '../button.tsx'

export const useDrafts = () => useGotLast('GET /v1/tickets/drafts')

export function useUnseenDrafts(): number {
  return useDrafts().data?.unseen ?? 0
}

const LAYOUT_KEY = 'dominus.drafts.layout'
const DraftsLayout = { Cards: 'cards', List: 'list' } as const
type DraftsLayout = (typeof DraftsLayout)[keyof typeof DraftsLayout]
function useLayout(): [DraftsLayout, (v: DraftsLayout) => void] {
  const [v, setV] = useState<DraftsLayout>(() => (localStorage.getItem(LAYOUT_KEY) === 'list' ? DraftsLayout.List : DraftsLayout.Cards))
  return [
    v,
    next => {
      localStorage.setItem(LAYOUT_KEY, next)
      setV(next)
    },
  ]
}

const tagsOf = (d: Draft): string[] => [d.repo.split('/').pop() ?? '', d.images.length ? `${d.images.length} image${d.images.length === 1 ? '' : 's'}` : '', d.notes.length ? `${d.notes.length} note${d.notes.length === 1 ? '' : 's'}` : ''].filter(Boolean)

type Read = Pick<ReturnType<typeof useDrafts>, 'data' | 'error'>

export function Drafts({ history, chosen, read: { data, error } }: { history: boolean; chosen?: string; read: Read }) {
  const [layout, setLayout] = useLayout()
  if (!data) return error ? <ReadError what="the drafts" why={error} /> : <Empty>Reading the drafts…</Empty>
  const open = data.drafts.filter(d => d.state !== DraftState.Filed)
  const filed = data.drafts.filter(d => d.state === DraftState.Filed)
  const shown = history ? filed : open
  const pick = (d: Draft) => go({ screen: Screen.Tickets, tab: history ? 'history' : 'drafts', id: d.id })
  const card = data.drafts.find(d => d.id === chosen)
  return (
    <div class="stack drafts">
      <div class="draft-head">
        <Seg label="Show" value={history ? 'history' : 'drafts'} options={['drafts', 'history'] as const} names={{ drafts: `Drafts ${countOf(open.length)}`, history: `History ${countOf(filed.length)}` }} onChange={v => go({ screen: Screen.Tickets, tab: v })} />
        <span class="said">{history ? 'Submitted from here, newest first. Read-only: the ticket lives in Jira now.' : 'Only you see these. Each one waits here until you submit it to Jira.'}</span>
        <span class="grow" />
        {!history && <Seg label="Layout" value={layout} options={[DraftsLayout.Cards, DraftsLayout.List] as const} names={{ cards: 'Cards', list: 'List' }} onChange={setLayout} />}
      </div>
      {!shown.length ? (
        <Empty>{history ? 'Nothing submitted from here yet.' : 'No drafts. Create ticket writes one for you to review.'}</Empty>
      ) : history ? (
        <section aria-label="Submitted tickets" class="draft-list">
          {filed.map(d => (
            <button type="button" key={d.id} class="card draft-row filed" data-draft={d.id} onClick={() => pick(d)}>
              <span class="mono ticket-key">{d.filed?.key}</span>
              <span class="ellipsis ticket-title">{titleOf(d)}</span>
              <span class="said ellipsis">{d.skill}</span>
              <span class="age"><Ago at={d.filed?.at} /></span>
            </button>
          ))}
        </section>
      ) : layout === DraftsLayout.List ? (
        <section aria-label="Drafts" class="draft-list">
          <div aria-hidden="true" class="side-label draft-row">
            {['State', 'Title', 'Repo', 'Attached', 'Version', 'Updated'].map(h => (
              <span key={h}>{h}</span>
            ))}
          </div>
          {open.map(d => (
            <button type="button" key={d.id} class="card draft-row" data-draft={d.id} data-tone={toneOf(d)} onClick={() => pick(d)}>
              <StateOf d={d} />
              <span class="draft-name">
                <span class={`ellipsis ticket-title${d.title ? '' : ' untitled'}`}>{titleOf(d)}</span>
                {d.refused && <span class="ellipsis ticket-failed">{d.refused.err}</span>}
              </span>
              <span class="mono ellipsis draft-repo">{d.repo.split('/').pop() || '—'}</span>
              <span class="said ellipsis">{tagsOf(d).slice(1).join(' · ') || '—'}</span>
              <span class="said">{d.version ? `v${d.label}` : '—'}</span>
              <span class="age"><Ago at={d.updatedAt} /></span>
            </button>
          ))}
        </section>
      ) : (
        <div class="draft-cards">
          {open.map(d => (
            <button type="button" key={d.id} class="card" data-draft={d.id} data-tone={toneOf(d)} onClick={() => pick(d)}>
              <span class="ticket-row">
                <StateOf d={d} />
                <span class="grow" />
                <span class="age">
                  <Ages say={ago => [d.version ? `v${d.label}` : '', ago(d.updatedAt)].filter(Boolean).join(' · ')} />
                </span>
              </span>
              <span class={`clamp4 draft-card-title${d.title ? '' : ' untitled'}`} title={titleOf(d)}>
                {titleOf(d)}
              </span>
              {d.refused && (
                <span class="clamp2 ticket-failed" title={d.refused.err}>
                  {d.refused.err}
                </span>
              )}
              <span class="ticket-chips">
                {[d.skill, ...tagsOf(d)].map(t => (
                  <Tag key={t}>{t}</Tag>
                ))}
              </span>
            </button>
          ))}
        </div>
      )}
      {card && <DraftCard key={card.id} d={card} {...neighboursOf(shown, card.id)} pick={pick} close={() => go({ screen: Screen.Tickets, tab: history ? 'history' : 'drafts' })} />}
    </div>
  )
}

const StateOf = ({ d }: { d: Draft }) => (
  <span class="draft-state">
    <Badge look={STATE[d.state]} />
    {d.isUnseen && <Tag>New</Tag>}
  </span>
)

const toneOf = (d: Draft): Tone | undefined => (d.state === DraftState.Refused ? STATE.refused.tone : undefined)

const kept = keptForms<{ skill: string; repo: string }>(forget, 'writing the ticket you described').at('')

export function TicketForm({ onWritten, close }: { onWritten: () => void; close: () => void }) {
  const { text: ask, pictures } = useKeptForm(kept, ImageFor.Ticket)
  const settings = useGotCurrent('GET /v1/settings').data
  const row = settings?.sections.flatMap(s => s.rows).find(r => r.key === 'tickets.write.skill')
  const { skill = '', repo = '' } = kept.picks()
  useSync(() => kept.leave, [])
  const repos = useGot('GET /v1/repos').data?.repos ?? []
  const [busy, once] = useOnlyOne(kept.id)
  const chosen = skill || String(row?.value ?? '')
  const submit = () =>
    void once(async () => {
      if (!ask.trim() || pictures.isAdding) return
      const r = await actOn('POST /v1/tickets/drafts', {}, { ask, skill: chosen, repo, images: pictures.images.map(i => i.path) })
      if (!r.isOk) return
      kept.sent(ask, pictures.images)
      kept.leave()
      onWritten()
    })
  const cancel = () => {
    kept.drop()
    close()
  }
  return (
    <>
      <div class="draft-form">
        <div class="draft-ask">
          <label class="lbl" for="ticket-ask">
            What should the ticket do?
          </label>
          <PromptBox id="ticket-ask" label="Describe the ticket" rows={4} isFocused value={ask} onChange={kept.type} pictures={pictures} submitOn={SubmitOn.ModEnter} onSubmit={submit} />
        </div>
        <div class="draft-picks">
          <label class="draft-ask">
            <span class="lbl">Written with</span>
            <select class="field" aria-label="Skill" value={chosen} onChange={e => kept.pick({ skill: (e.target as HTMLSelectElement).value })}>
              {(row?.choices ?? [{ value: chosen, label: chosen }]).map(c => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <span class="said">Your installed skills. The default is set in Settings › Tickets.</span>
          </label>
          <label class="draft-ask">
            <span class="lbl">Repo it reads</span>
            <select class="field" aria-label="Repo" value={repo} onChange={e => kept.pick({ repo: (e.target as HTMLSelectElement).value })}>
              <option value="">Let the agent find it</option>
              {repo && !repos.some(r => r.root === repo) && <option value={repo}>{repo.split('/').pop()}</option>}
              {repos.map(r => (
                <option key={r.root} value={r.root}>
                  {r.repo}
                </option>
              ))}
            </select>
            <span class="said">The agent reads this code so the ticket has real context.</span>
          </label>
        </div>
      </div>
      <footer>
        <span class="said grow">It waits in Drafts. Nothing goes to Jira until you submit it.</span>
        <Button size="big" onClick={cancel}>
          Cancel
        </Button>
        <Button kind="main" size="big" disabled={busy || pictures.isAdding || !ask.trim()} onClick={submit}>
          {busy ? 'Writing…' : 'Write draft'}
        </Button>
      </footer>
    </>
  )
}

export function CreateTicket({ close }: { close: () => void }) {
  const written = useWhileShown(() => {
    void go({ screen: Screen.Tickets, tab: 'drafts' })
    close()
  })
  return (
    <Dialog label="Create ticket" close={close} width="medium">
      <TicketForm close={close} onWritten={written} />
    </Dialog>
  )
}
