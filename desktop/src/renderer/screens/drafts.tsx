import { useState } from 'preact/hooks'
import { Screen, act, ago, go, useApi, useOnce } from '../api.ts'
import { Dialog, Pill, Tag } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import type { Tone } from '../states.ts'
import { Empty, ImageFor, Seg, Thumbs, usePasted } from '../ui.tsx'
import { type Draft, type DraftList, DraftState, STATE, titleOf } from './draft-model.ts'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { DraftCard } from './draft-card.tsx'
import { neighboursOf } from './draft-paging.ts'

export const useDrafts = () => useApi<DraftList>('/v1/tickets/drafts')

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

export function Drafts({ history, chosen }: { history: boolean; chosen?: string }) {
  const { data, error } = useDrafts()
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
        <Seg label="Show" value={history ? 'history' : 'drafts'} options={['drafts', 'history'] as const} names={{ drafts: `Drafts ${open.length}`, history: `History ${filed.length}` }} onChange={v => go({ screen: Screen.Tickets, tab: v })} />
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
              <span class="age">{ago(d.filed?.at)}</span>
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
              <span class="age">{ago(d.updatedAt)}</span>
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
                <span class="age">{[d.version ? `v${d.label}` : '', ago(d.updatedAt)].filter(Boolean).join(' · ')}</span>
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
    <span style={{ color: STATE[d.state].color }}>
      {STATE[d.state].glyph} {STATE[d.state].name}
    </span>
    {d.isUnseen && <Pill>New</Pill>}
  </span>
)

const toneOf = (d: Draft): Tone | undefined => (d.state === DraftState.Refused ? STATE.refused.tone : undefined)

type Choice = { value: string; label: string }
type SettingsRows = { sections: { rows: { key?: string; value?: unknown; choices?: Choice[] }[] }[] }
type Repo = { repo: string; root: string }

export function TicketForm({ typed = '', onTyped, onWritten, close }: { typed?: string; onTyped?: (text: string) => void; onWritten: () => void; close: () => void }) {
  const [ask, setAskState] = useState(typed)
  const setAsk = (next: string) => {
    setAskState(next)
    onTyped?.(next)
  }
  const settings = useApi<SettingsRows>('/v1/settings').data
  const row = settings?.sections.flatMap(s => s.rows).find(r => r.key === 'tickets.write.skill')
  const [skill, setSkill] = useState('')
  const [repo, setRepo] = useState('')
  const repos = useApi<{ repos: Repo[] }>('/v1/repos').data?.repos ?? []
  const { images, paste, remove } = usePasted(ImageFor.Ticket)
  const [busy, once] = useOnce()
  const chosen = skill || String(row?.value ?? '')
  const submit = () =>
    void once(async () => {
      if (!ask.trim()) return
      const r = await act('POST', '/v1/tickets/drafts', { ask, skill: chosen, repo, images: images.map(i => i.path) })
      if (r.isOk) onWritten()
    })
  return (
    <>
      <div class="draft-form">
        <div class="draft-ask">
          <label class="lbl" for="ticket-ask">
            What should the ticket do?
          </label>
          <PromptBox id="ticket-ask" label="Describe the ticket" rows={4} isFocused value={ask} onChange={setAsk} onPaste={e => void paste(e)} submitOn={SubmitOn.ModEnter} onSubmit={submit} />
        </div>
        {images.length > 0 ? <Thumbs images={images} remove={remove} /> : <span class="said">Paste images to attach them</span>}
        <div class="draft-picks">
          <label class="draft-ask">
            <span class="lbl">Written with</span>
            <select class="field" aria-label="Skill" value={chosen} onChange={e => setSkill((e.target as HTMLSelectElement).value)}>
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
            <select class="field" aria-label="Repo" value={repo} onChange={e => setRepo((e.target as HTMLSelectElement).value)}>
              <option value="">Let the agent find it</option>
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
        <button type="button" class="b b-line b-big" onClick={close}>
          Cancel
        </button>
        <button type="button" class="b b-fill b-big" disabled={busy || !ask.trim()} onClick={submit}>
          {busy ? 'Writing…' : 'Write draft'}
        </button>
      </footer>
    </>
  )
}

export function CreateTicket({ close }: { close: () => void }) {
  return (
    <Dialog label="Create ticket" close={close} width="min(640px, 92vw)">
      <TicketForm
        close={close}
        onWritten={() => {
          go({ screen: Screen.Tickets, tab: 'drafts' })
          close()
        }}
      />
    </Dialog>
  )
}
