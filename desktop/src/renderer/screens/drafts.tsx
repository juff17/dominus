import { useState } from 'preact/hooks'
import { Screen, act, ago, go, useApi, useOnce } from '../api.ts'
import { Empty, ICON, Icon, ImageFor, Scrim, Seg, Thumbs, usePasted } from '../ui.tsx'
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

const whenOf = (d: Draft): string => `${d.version ? `v${d.label} · ` : ''}${ago(d.updatedAt)} ago`

export function Drafts({ history, chosen }: { history: boolean; chosen?: string }) {
  const { data, error } = useDrafts()
  const [layout, setLayout] = useLayout()
  if (!data) return <Empty>{error ?? 'Reading the drafts…'}</Empty>
  const open = data.drafts.filter(d => d.state !== DraftState.Filed)
  const filed = data.drafts.filter(d => d.state === DraftState.Filed)
  const shown = history ? filed : open
  const pick = (d: Draft) => go({ screen: Screen.Tickets, tab: history ? 'history' : 'drafts', id: d.id })
  const card = data.drafts.find(d => d.id === chosen)
  return (
    <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <Seg label="Show" value={history ? 'history' : 'drafts'} options={['drafts', 'history'] as const} names={{ drafts: `Drafts ${open.length}`, history: `History ${filed.length}` }} onChange={v => go({ screen: Screen.Tickets, tab: v })} />
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          {history ? 'Filed from here, newest first. Read-only: the ticket lives in Jira now.' : 'Only you see these. Each one waits here until you submit it to Jira.'}
        </span>
        <span class="grow" />
        {!history && <Seg label="Layout" value={layout} options={[DraftsLayout.Cards, DraftsLayout.List] as const} names={{ cards: 'Cards', list: 'List' }} onChange={setLayout} />}
      </div>
      {!shown.length ? (
        <Empty>{history ? 'Nothing filed from here yet.' : 'No drafts. Create ticket writes one for you to review.'}</Empty>
      ) : history ? (
        <section aria-label="Filed tickets" style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {filed.map(d => (
            <button type="button" key={d.id} class="card" data-draft={d.id} onClick={() => pick(d)} style={{ display: 'grid', gridTemplateColumns: '80px minmax(0, 1fr) 170px 110px', gap: 14, alignItems: 'center', padding: '10px 14px' }}>
              <span class="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                {d.filed?.key}
              </span>
              <span class="ellipsis" style={{ fontWeight: 500 }}>
                {titleOf(d)}
              </span>
              <span class="sub ellipsis" style={{ fontSize: 'var(--text-sm)' }}>
                {d.skill}
              </span>
              <span class="sub" style={{ fontSize: 'var(--text-sm)', textAlign: 'right' }}>
                {ago(d.filed?.at)} ago
              </span>
            </button>
          ))}
        </section>
      ) : layout === DraftsLayout.List ? (
        <section aria-label="Drafts" style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div aria-hidden="true" class="sub" style={{ display: 'grid', gridTemplateColumns: LIST_COLS, gap: 14, padding: '0 14px 4px', fontSize: 'var(--text-xs)', fontWeight: 600, letterSpacing: '.04em' }}>
            {['STATE', 'TITLE', 'REPO', 'ATTACHED', 'VERSION', 'UPDATED'].map(h => (
              <span key={h} style={h === 'UPDATED' ? { textAlign: 'right' } : undefined}>
                {h}
              </span>
            ))}
          </div>
          {open.map(d => (
            <button type="button" key={d.id} class="card" data-draft={d.id} onClick={() => pick(d)} style={{ display: 'grid', gridTemplateColumns: LIST_COLS, gap: 14, alignItems: 'center', padding: '9px 14px', ...cardTone(d) }}>
              <span style={{ color: STATE[d.state].color, fontSize: 'var(--text-sm)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                {STATE[d.state].glyph} {STATE[d.state].name}
              </span>
              <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                <span class="ellipsis" style={{ fontWeight: 500, fontStyle: d.title ? undefined : 'italic' }}>
                  {titleOf(d)}
                </span>
                {d.refused && (
                  <span class="ellipsis" style={{ fontSize: 'var(--text-sm)', color: 'var(--danger)' }}>
                    {d.refused.err}
                  </span>
                )}
              </span>
              <span class="mono ellipsis" style={{ fontSize: 'var(--text-sm)' }}>
                {d.repo.split('/').pop() || '—'}
              </span>
              <span class="sub ellipsis" style={{ fontSize: 'var(--text-sm)' }}>
                {tagsOf(d).slice(1).join(' · ') || '—'}
              </span>
              <span class="sub" style={{ fontSize: 'var(--text-sm)', whiteSpace: 'nowrap' }}>
                {d.version ? `v${d.version}` : '—'}
              </span>
              <span class="sub" style={{ fontSize: 'var(--text-sm)', textAlign: 'right', whiteSpace: 'nowrap' }}>
                {ago(d.updatedAt)} ago
              </span>
            </button>
          ))}
        </section>
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12, alignContent: 'start' }}>
          {open.map(d => (
            <button type="button" key={d.id} class="card" data-draft={d.id} onClick={() => pick(d)} style={{ padding: '12px 14px', gap: 8, ...cardTone(d) }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--text-sm)' }}>
                <span style={{ color: STATE[d.state].color, fontWeight: 600 }}>
                  {STATE[d.state].glyph} {STATE[d.state].name}
                </span>
                {d.isUnseen && <span class="pill">new</span>}
                <span class="grow" />
                <span class="sub">{whenOf(d)}</span>
              </span>
              <span class="clamp4" title={titleOf(d)} style={{ flexShrink: 0, fontWeight: 600, fontStyle: d.title ? undefined : 'italic' }}>
                {titleOf(d)}
              </span>
              {d.refused && (
                <span class="clamp2" title={d.refused.err} style={{ flexShrink: 0, fontSize: 'var(--text-sm)', color: 'var(--danger)' }}>
                  {d.refused.err}
                </span>
              )}
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 'var(--text-xs)' }}>
                {[d.skill, ...tagsOf(d)].map(t => (
                  <span key={t} class="sub" style={{ padding: '1px 7px', borderRadius: 'var(--radius-sm)', background: 'var(--raised)' }}>
                    {t}
                  </span>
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

const LIST_COLS = '170px minmax(0, 1fr) 110px 150px 70px 100px'

const cardTone = (d: Draft): Record<string, string> =>
  d.state === DraftState.Refused ? { borderColor: 'var(--danger-line)' } : d.isUnseen ? { borderColor: 'var(--accent)', background: 'var(--selected)' } : {}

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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '16px 20px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label for="ticket-ask" style={{ fontWeight: 600 }}>
            What should the ticket do?
          </label>
          <PromptBox id="ticket-ask" label="Describe the ticket" rows={4} isFocused value={ask} onChange={setAsk} onPaste={e => void paste(e)} submitOn={SubmitOn.ModEnter} onSubmit={submit} />
        </div>
        {images.length > 0 ? <Thumbs images={images} remove={remove} /> : <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>Paste images into the box to attach them.</span>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <b style={{ fontWeight: 600 }}>Written with</b>
            <select class="field" aria-label="Skill" value={chosen} onChange={e => setSkill((e.target as HTMLSelectElement).value)}>
              {(row?.choices ?? [{ value: chosen, label: chosen }]).map(c => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
              Your installed skills. The default is set in Settings › Tickets.
            </span>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <b style={{ fontWeight: 600 }}>Repo it reads</b>
            <select class="field" aria-label="Repo" value={repo} onChange={e => setRepo((e.target as HTMLSelectElement).value)}>
              <option value="">Let the agent find it</option>
              {repos.map(r => (
                <option key={r.root} value={r.root}>
                  {r.repo}
                </option>
              ))}
            </select>
            <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
              The agent reads this code so the ticket has real context.
            </span>
          </label>
        </div>
      </div>
      <footer>
        <span class="sub grow" style={{ fontSize: 'var(--text-sm)' }}>
          It waits in Drafts. Nothing goes to Jira until you submit it.
        </span>
        <button type="button" class="b b-line" onClick={close}>
          Cancel
        </button>
        <button type="button" class="b b-fill" disabled={busy || !ask.trim()} onClick={submit}>
          Write draft
        </button>
      </footer>
    </>
  )
}

export function CreateTicket({ close }: { close: () => void }) {
  return (
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label="Create a ticket" class="dialog" style={{ top: 110, transform: 'translateX(-50%)', width: 'min(640px, 92vw)' }}>
        <header>
          <h2 style={{ fontSize: 'var(--text-lg)', flex: 1 }}>Create a ticket</h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <TicketForm
          close={close}
          onWritten={() => {
            go({ screen: Screen.Tickets, tab: 'drafts' })
            close()
          }}
        />
      </div>
    </>
  )
}
