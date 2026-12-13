import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { D, act, ago, call, enc, go, home, openAgent, opened, useApi, useLive, useOnce } from '../api.ts'
import { type Block, type Inline, type Tree, blocks, listTree } from '../markdown.ts'
import { Empty, ICON, Icon, Scrim, Seg, Thumbs, autoFocus, usePasted } from '../ui.tsx'
import { Shots } from './approvals.tsx'

type Fields = { type?: string; priority?: string; components?: string[]; labels?: string[]; sprint?: string }
type DraftNote = { id: string; at: number; text: string; quote?: string; answered?: { at: number; version: number; reply: string } }
type WriterState = 'starting' | 'working' | 'waiting' | 'needs' | 'ended' | 'none'
export type Draft = {
  id: string
  board: { id: string; name: string; project: string }
  ask: string
  repo: string
  skill: string
  images: string[]
  state: 'writing' | 'ready' | 'revising' | 'filing' | 'refused' | 'filed'
  updatedAt: number
  version: number
  title: string
  body: string
  versions: { n: number; by: 'agent' | 'you'; at: number; why: string }[]
  fields: Fields
  notes: DraftNote[]
  writer: { state: WriterState; agentId: string | null; name: string }
  refused: { at: number; err: string } | null
  filed: { key: string; url: string; at: number; attached: number } | null
  isUnseen: boolean
}
type DraftList = { drafts: Draft[]; unseen: number }
type FieldSpec = { id: string; name: string; required: boolean; multi: boolean; options: { id: string; name: string }[] }
type TicketFields = { project: string; types: { id: string; name: string; fields: FieldSpec[] }[]; sprints: { id: string; name: string; state: 'active' | 'future' }[] }

const STATE: Record<Draft['state'], { glyph: string; name: string; color: string }> = {
  writing: { glyph: '✻', name: 'Writing…', color: 'var(--blue)' },
  ready: { glyph: '●', name: 'Ready to review', color: 'var(--patina)' },
  revising: { glyph: '✻', name: 'Revising your note', color: 'var(--blue)' },
  filing: { glyph: '…', name: 'Filing…', color: 'var(--subtext0)' },
  refused: { glyph: '✗', name: 'Jira refused it', color: 'var(--red)' },
  filed: { glyph: '✓', name: 'Filed', color: 'var(--green)' },
}

const WRITER: Record<WriterState, string> = {
  starting: 'Starting…',
  working: 'Working',
  waiting: 'Waiting for your notes',
  needs: 'Needs you',
  ended: 'Ended: a note starts a new one',
  none: 'Not started',
}

export const useDrafts = () => useApi<DraftList>('/v1/tickets/drafts')

export function useUnseenDrafts(): number {
  return useDrafts().data?.unseen ?? 0
}

const LAYOUT_KEY = 'dominus.drafts.layout'
function useLayout(): ['cards' | 'list', (v: 'cards' | 'list') => void] {
  const [v, setV] = useState<'cards' | 'list'>(() => (localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'cards'))
  return [
    v,
    next => {
      localStorage.setItem(LAYOUT_KEY, next)
      setV(next)
    },
  ]
}

const titleOf = (d: Draft): string => d.title || d.ask

const tagsOf = (d: Draft): string[] => [d.repo.split('/').pop() ?? '', d.images.length ? `${d.images.length} image${d.images.length === 1 ? '' : 's'}` : '', d.notes.length ? `${d.notes.length} note${d.notes.length === 1 ? '' : 's'}` : ''].filter(Boolean)

const whenOf = (d: Draft): string => `${d.version ? `v${d.version} · ` : ''}${ago(d.updatedAt)} ago`

export function Drafts({ history, chosen }: { history: boolean; chosen?: string }) {
  const { data, error } = useDrafts()
  const [layout, setLayout] = useLayout()
  if (!data) return <Empty>{error ?? 'Reading the drafts…'}</Empty>
  const open = data.drafts.filter(d => d.state !== 'filed')
  const filed = data.drafts.filter(d => d.state === 'filed')
  const shown = history ? filed : open
  const pick = (d: Draft) => go({ screen: 'tickets', tab: history ? 'history' : 'drafts', id: d.id })
  const card = data.drafts.find(d => d.id === chosen)
  return (
    <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <Seg label="Show" value={history ? 'history' : 'drafts'} options={['drafts', 'history'] as const} names={{ drafts: `Drafts ${open.length}`, history: `History ${filed.length}` }} onChange={v => go({ screen: 'tickets', tab: v })} />
        <span class="sub" style={{ fontSize: 12 }}>
          {history ? 'Filed from here, newest first. Read-only: the ticket lives in Jira now.' : 'Only you see these. Each one waits here until you submit it to Jira.'}
        </span>
        <span class="grow" />
        {!history && <Seg label="Layout" value={layout} options={['cards', 'list'] as const} names={{ cards: 'Cards', list: 'List' }} onChange={setLayout} />}
      </div>
      {!shown.length ? (
        <Empty>{history ? 'Nothing filed from here yet.' : 'No drafts. Create ticket writes one for you to review.'}</Empty>
      ) : history ? (
        <section aria-label="Filed tickets" style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {filed.map(d => (
            <button type="button" key={d.id} class="card" data-draft={d.id} onClick={() => pick(d)} style={{ display: 'grid', gridTemplateColumns: '80px minmax(0, 1fr) 170px 110px', gap: 14, alignItems: 'center', padding: '10px 14px' }}>
              <span class="mono" style={{ color: 'var(--patina)', fontWeight: 600 }}>
                {d.filed?.key}
              </span>
              <span class="ellipsis" style={{ fontWeight: 500 }}>
                {titleOf(d)}
              </span>
              <span class="sub ellipsis" style={{ fontSize: 12 }}>
                {d.skill}
              </span>
              <span class="sub" style={{ fontSize: 12, textAlign: 'right' }}>
                {ago(d.filed?.at)} ago
              </span>
            </button>
          ))}
        </section>
      ) : layout === 'list' ? (
        <section aria-label="Drafts" style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div aria-hidden="true" class="sub" style={{ display: 'grid', gridTemplateColumns: LIST_COLS, gap: 14, padding: '0 14px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.04em' }}>
            {['STATE', 'TITLE', 'REPO', 'ATTACHED', 'UPDATED'].map(h => (
              <span key={h} style={h === 'UPDATED' ? { textAlign: 'right' } : undefined}>
                {h}
              </span>
            ))}
          </div>
          {open.map(d => (
            <button type="button" key={d.id} class="card" data-draft={d.id} onClick={() => pick(d)} style={{ display: 'grid', gridTemplateColumns: LIST_COLS, gap: 14, alignItems: 'center', padding: '9px 14px', ...cardTone(d) }}>
              <span style={{ color: STATE[d.state].color, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
                {STATE[d.state].glyph} {STATE[d.state].name}
              </span>
              <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                <span class="ellipsis" style={{ fontWeight: 500, fontStyle: d.title ? undefined : 'italic' }}>
                  {titleOf(d)}
                </span>
                {d.refused && (
                  <span class="ellipsis" style={{ fontSize: 11.5, color: 'var(--red)' }}>
                    {d.refused.err}
                  </span>
                )}
              </span>
              <span class="mono ellipsis" style={{ fontSize: 11.5 }}>
                {d.repo.split('/').pop() || '—'}
              </span>
              <span class="sub ellipsis" style={{ fontSize: 12 }}>
                {tagsOf(d).slice(1).join(' · ') || '—'}
              </span>
              <span class="sub" style={{ fontSize: 12, textAlign: 'right', whiteSpace: 'nowrap' }}>
                {whenOf(d)}
              </span>
            </button>
          ))}
        </section>
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12, alignContent: 'start' }}>
          {open.map(d => (
            <button type="button" key={d.id} class="card" data-draft={d.id} onClick={() => pick(d)} style={{ padding: '12px 14px', gap: 8, ...cardTone(d) }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
                <span style={{ color: STATE[d.state].color, fontWeight: 600 }}>
                  {STATE[d.state].glyph} {STATE[d.state].name}
                </span>
                {d.isUnseen && <span class="pill">new</span>}
                <span class="grow" />
                <span class="sub">{whenOf(d)}</span>
              </span>
              <span style={{ fontWeight: 600, fontStyle: d.title ? undefined : 'italic' }}>{titleOf(d)}</span>
              {d.refused && <span style={{ fontSize: 12, color: 'var(--red)' }}>{d.refused.err}</span>}
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
                {[d.skill, ...tagsOf(d)].map(t => (
                  <span key={t} class="sub" style={{ padding: '1px 7px', borderRadius: 6, background: 'var(--surface0)' }}>
                    {t}
                  </span>
                ))}
              </span>
            </button>
          ))}
        </div>
      )}
      {card && <DraftCard key={card.id} d={card} close={() => go({ screen: 'tickets', tab: history ? 'history' : 'drafts' })} />}
    </div>
  )
}

const LIST_COLS = '170px minmax(0, 1fr) 110px 150px 120px'

const cardTone = (d: Draft): Record<string, string> =>
  d.state === 'refused' ? { borderColor: 'rgba(242, 100, 126, 0.45)' } : d.isUnseen ? { borderColor: 'var(--patina)', background: '#1f2625' } : {}

type Choice = { value: string; label: string }
type SettingsRows = { sections: { rows: { key?: string; value?: unknown; choices?: Choice[] }[] }[] }
type Repo = { repo: string; root: string }

export function CreateTicket({ close }: { close: () => void }) {
  const [ask, setAsk] = useState('')
  const settings = useApi<SettingsRows>('/v1/settings').data
  const row = settings?.sections.flatMap(s => s.rows).find(r => r.key === 'tickets.write.skill')
  const [skill, setSkill] = useState('')
  const [repo, setRepo] = useState('')
  const repos = useApi<{ repos: Repo[] }>('/v1/todos/repos').data?.repos ?? []
  const { images, paste, remove } = usePasted('ticket')
  const [busy, once] = useOnce()
  const chosen = skill || String(row?.value ?? '')
  const submit = () =>
    void once(async () => {
      if (!ask.trim()) return
      const r = await act('POST', '/v1/tickets/drafts', { ask, skill: chosen, repo, images: images.map(i => i.path) })
      if (!r.isOk) return
      const id = (r.body as { id?: string }).id
      go({ screen: 'tickets', tab: 'drafts', ...(id ? { id } : {}) })
      close()
    })
  return (
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label="Create a ticket" class="dialog" style={{ top: 110, transform: 'translateX(-50%)', width: 'min(640px, 92vw)' }}>
        <header>
          <h2 style={{ fontSize: 15, flex: 1 }}>Create a ticket</h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '16px 20px' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <b style={{ fontWeight: 600 }}>What should the ticket do?</b>
            <textarea
              class="textarea"
              aria-label="Describe the ticket"
              rows={4}
              ref={autoFocus}
              value={ask}
              onInput={e => setAsk((e.target as HTMLTextAreaElement).value)}
              onPaste={e => void paste(e)}
              onKeyDown={e => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  submit()
                }
              }}
            />
          </label>
          {images.length > 0 ? <Thumbs images={images} remove={remove} /> : <span class="sub" style={{ fontSize: 12 }}>Paste images into the box to attach them.</span>}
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
              <span class="sub" style={{ fontSize: 11.5 }}>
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
              <span class="sub" style={{ fontSize: 11.5 }}>
                The agent reads this code so the ticket has real context.
              </span>
            </label>
          </div>
        </div>
        <footer>
          <span class="sub grow" style={{ fontSize: 12 }}>
            It opens in Drafts. Nothing goes to Jira until you submit it.
          </span>
          <button type="button" class="b b-line" onClick={close}>
            Cancel
          </button>
          <button type="button" class="b b-fill" disabled={busy || !ask.trim()} onClick={submit}>
            Write draft
          </button>
        </footer>
      </div>
    </>
  )
}

function useImage(src: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!src) return
    let made = ''
    let gone = false
    void call<Uint8Array>('GET', src).then(r => {
      if (gone || r.status !== 200 || !(r.body instanceof Uint8Array)) return
      made = URL.createObjectURL(new Blob([r.body as Uint8Array<ArrayBuffer>], { type: r.type || 'image/png' }))
      setUrl(made)
    })
    return () => {
      gone = true
      if (made) URL.revokeObjectURL(made)
    }
  }, [src])
  return url
}

function DraftImage({ d, at, alt }: { d: Draft; at: string; alt: string }) {
  const n = at.startsWith('#') ? Number(at.slice(1)) - 1 : d.images.findIndex(p => p === at || p.split('/').pop() === at.split('/').pop())
  const url = useImage(n >= 0 && n < d.images.length ? `/v1/tickets/drafts/${enc(d.id)}/images/${n}` : null)
  if (!url) return <span class="pill">{alt || at}</span>
  return <img src={url} alt={alt} style={{ display: 'block', maxWidth: '100%', maxHeight: 320, borderRadius: 6, margin: '4px 0' }} />
}

function Inlines({ list, d }: { list: Inline[]; d: Draft }) {
  return (
    <>
      {list.map((x, i) =>
        x.t === 'text' ? (
          x.v
        ) : x.t === 'code' ? (
          <code key={i}>{x.v}</code>
        ) : x.t === 'b' ? (
          <b key={i}>
            <Inlines list={x.c} d={d} />
          </b>
        ) : x.t === 'i' ? (
          <i key={i}>
            <Inlines list={x.c} d={d} />
          </i>
        ) : x.t === 'a' ? (
          <a
            key={i}
            href={x.href}
            onClick={e => {
              e.preventDefault()
              void D().open.url(x.href).then(opened)
            }}
          >
            <Inlines list={x.c} d={d} />
          </a>
        ) : (
          <DraftImage key={i} d={d} at={x.ref} alt={x.alt} />
        ),
      )}
    </>
  )
}

function Lists({ trees, d }: { trees: Tree[]; d: Draft }) {
  return (
    <>
      {trees.map((tree, i) => {
        const items = tree.items.map((it, k) => (
          <li key={k}>
            <Inlines list={it.c} d={d} />
            {it.sub.length > 0 && <Lists trees={it.sub} d={d} />}
          </li>
        ))
        return tree.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
      })}
    </>
  )
}

export function Markdown({ text, d }: { text: string; d: Draft }) {
  const shown: ComponentChildren[] = blocks(text).map((b: Block, i) => {
    if (b.t === 'h') {
      const H = `h${Math.min(6, b.level + 1)}` as 'h2'
      return (
        <H key={i}>
          <Inlines list={b.c} d={d} />
        </H>
      )
    }
    if (b.t === 'p')
      return (
        <p key={i}>
          {b.lines.map((l, k) => (
            <span key={k}>
              {k > 0 && <br />}
              <Inlines list={l} d={d} />
            </span>
          ))}
        </p>
      )
    if (b.t === 'list') return <Lists key={i} trees={listTree(b.items)} d={d} />
    if (b.t === 'code')
      return (
        <pre key={i}>
          <code>{b.v}</code>
        </pre>
      )
    return (
      <table key={i}>
        {b.head && (
          <thead>
            <tr>
              {b.head.map((c, k) => (
                <th key={k}>
                  <Inlines list={c} d={d} />
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {b.rows.map((r, k) => (
            <tr key={k}>
              {r.map((c, j) => (
                <td key={j}>
                  <Inlines list={c} d={d} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )
  })
  return (
    <article class="md" aria-label="Ticket body">
      {shown}
    </article>
  )
}

function DraftCard({ d, close }: { d: Draft; close: () => void }) {
  const { snapshot } = useLive()
  const isFiled = d.state === 'filed'
  const isBusy = d.state === 'filing'
  const [view, setView] = useState<'preview' | 'markdown'>('preview')
  const [title, setTitle] = useState(d.title)
  const [body, setBody] = useState(d.body)
  const [base, setBase] = useState(d.version)
  const [quote, setQuote] = useState('')
  const [note, setNote] = useState('')
  const [busy, once] = useOnce()
  const box = useRef<HTMLTextAreaElement>(null)
  const isDirty = title !== d.title || body !== d.body
  useEffect(() => {
    if (!isDirty || base !== d.version) {
      setTitle(d.title)
      setBody(d.body)
      setBase(d.version)
    }
  }, [d.version])
  useEffect(() => {
    if (d.isUnseen) void call('POST', `/v1/tickets/drafts/${enc(d.id)}/seen`)
  }, [d.id, d.version])
  const fields = useApi<TicketFields>(isFiled ? null : '/v1/tickets/fields').data
  const type = fields?.types.find(t => t.id === d.fields.type) ?? fields?.types.find(t => t.name.toLowerCase() === (d.fields.type ?? '').toLowerCase())
  const writer = d.writer.agentId ? snapshot?.agents.find(a => a.id === d.writer.agentId) : undefined
  const setField = (f: Fields) => void once(() => act('PUT', `/v1/tickets/drafts/${enc(d.id)}`, { version: d.version, fields: f }))
  const save = () => void once(() => act('PUT', `/v1/tickets/drafts/${enc(d.id)}`, { version: base, title, body }))
  const send = () =>
    void once(async () => {
      if (!note.trim()) return
      const r = await act('POST', `/v1/tickets/drafts/${enc(d.id)}/notes`, { text: note, ...(quote ? { quote } : {}) })
      if (r.isOk) {
        setNote('')
        setQuote('')
      }
    })
  const file = () => void once(() => act('POST', `/v1/tickets/drafts/${enc(d.id)}/file`, { version: d.version }))
  const discard = () =>
    void once(async () => {
      const r = await act('DELETE', `/v1/tickets/drafts/${enc(d.id)}`)
      if (r.isOk) close()
    })
  const pickQuote = () => {
    const el = box.current
    if (!el || el.selectionStart === el.selectionEnd) return
    setQuote(el.value.slice(el.selectionStart, el.selectionEnd).trim().slice(0, 1000))
  }
  const sprintName = (id?: string) => (id === 'backlog' ? 'Backlog' : (fields?.sprints.find(s => s.id === id)?.name ?? fields?.sprints.find(s => s.state === 'active')?.name ?? 'Active sprint'))
  return (
    <>
      <Scrim close={close} />
      <section role="dialog" aria-modal="true" aria-label={`Ticket draft: ${titleOf(d)}`} class="dialog" style={{ top: 28, bottom: 28, transform: 'translateX(-50%)', width: 'min(1100px, 95vw)' }}>
        <header>
          <span class="sub" style={{ fontSize: 12 }}>
            {d.board.name}
          </span>
          <span class="sub">/</span>
          {isFiled ? (
            <span class="mono" style={{ color: 'var(--patina)', fontWeight: 600 }}>
              {d.filed?.key}
            </span>
          ) : (
            <span style={{ padding: '1px 8px', borderRadius: 999, background: 'rgba(230, 210, 124, 0.14)', color: 'var(--yellow)', fontSize: 11.5, fontWeight: 600 }}>Draft{d.version ? ` · v${d.version}` : ''}</span>
          )}
          <span style={{ color: STATE[d.state].color, fontSize: 12, fontWeight: 600 }}>
            {STATE[d.state].glyph} {STATE[d.state].name}
          </span>
          <span class="grow" />
          {!isFiled && d.version > 0 && <Seg label="View" value={view} options={['preview', 'markdown'] as const} names={{ preview: 'Preview', markdown: 'Markdown' }} onChange={setView} />}
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: '18px 26px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {d.refused && (
              <div role="alert" data-refused style={{ display: 'flex', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'rgba(242, 100, 126, 0.1)', border: '1px solid rgba(242, 100, 126, 0.45)' }}>
                <span style={{ color: 'var(--red)', fontWeight: 700 }}>✗</span>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <b>Jira refused the ticket, so nothing was filed</b>
                  <span>{d.refused.err}</span>
                  <span class="sub" style={{ fontSize: 12 }}>
                    Your draft is kept as it was. Fix it and submit again, or ask the agent below.
                  </span>
                </span>
              </div>
            )}
            {isFiled && d.filed && (
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 12px', borderRadius: 10, background: 'rgba(166, 227, 95, 0.08)', border: '1px solid rgba(166, 227, 95, 0.35)' }}>
                <span style={{ color: 'var(--green)', fontWeight: 700 }}>✓</span>
                <span class="grow">
                  Filed as <b>{d.filed.key}</b> {ago(d.filed.at)} ago. This copy is read-only: change it in Jira.
                </span>
                <button type="button" class="b b-line" onClick={() => void D().open.url(d.filed?.url ?? '').then(opened)}>
                  Open in Jira ↗
                </button>
              </div>
            )}
            {!d.version ? (
              <Empty>The agent is reading the code and writing the first version.</Empty>
            ) : view === 'markdown' && !isFiled ? (
              <>
                <input aria-label="Title" class="field" value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} style={{ fontSize: 16, fontWeight: 600, color: 'var(--text)', height: 38 }} />
                <textarea ref={box} class="textarea mono" aria-label="Ticket markdown" rows={22} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} onSelect={pickQuote} style={{ fontSize: 12.5 }} />
                {isDirty && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10, background: 'var(--surface0)' }}>
                    <span style={{ color: 'var(--yellow)' }}>●</span>
                    <span class="grow" style={{ fontSize: 12 }}>
                      Your edit, not saved. Saving makes it v{d.version + 1}.{base !== d.version ? ' The agent saved a newer version since you began.' : ''}
                    </span>
                    <button
                      type="button"
                      class="b b-line"
                      onClick={() => {
                        setTitle(d.title)
                        setBody(d.body)
                        setBase(d.version)
                      }}
                    >
                      Revert
                    </button>
                    <button type="button" class="b b-fill" disabled={busy || base !== d.version} onClick={save}>
                      Save
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <h2 style={{ fontSize: 20, lineHeight: '27px' }}>{d.title}</h2>
                {/* biome-ignore lint/a11y/noStaticElementInteractions: reads the text the user selected to quote it in a note; the note box is the control */}
                <div onMouseUp={() => !isFiled && setQuote((window.getSelection()?.toString() ?? '').trim().slice(0, 1000) || quote)}>
                  <Markdown text={d.body} d={d} />
                </div>
              </>
            )}
            {d.images.length > 0 && <Shots paths={d.images} src={n => `/v1/tickets/drafts/${enc(d.id)}/images/${n}`} label="Images" />}
            <Notes d={d} />
            {!isFiled && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {quote && (
                  <span class="sub" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
                    <span class="ellipsis grow" style={{ paddingLeft: 8, borderLeft: '2px solid var(--surface1)' }}>
                      On: {quote}
                    </span>
                    <button type="button" class="icon-btn" aria-label="Note on the whole draft" onClick={() => setQuote('')}>
                      <Icon d={ICON.close} size={12} width={2.2} />
                    </button>
                  </span>
                )}
                <form
                  style={{ display: 'flex', gap: 8, alignItems: 'center' }}
                  onSubmit={e => {
                    e.preventDefault()
                    send()
                  }}
                >
                  <input class="field grow" aria-label="Note to the agent" placeholder={quote ? 'What should change in the selected part?' : 'Ask the agent to change something in the draft'} value={note} onInput={e => setNote((e.target as HTMLInputElement).value)} style={{ color: 'var(--text)' }} />
                  <button type="submit" class="b b-line" disabled={busy || !note.trim()}>
                    Send
                  </button>
                </form>
              </div>
            )}
          </div>
          <aside aria-label="Details" style={{ width: 300, flexShrink: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16, padding: 18, borderLeft: '1px solid var(--surface0)', background: 'var(--mantle)' }}>
            {!isFiled && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button type="button" class="b b-fill" style={{ height: 34, fontSize: 13 }} disabled={busy || isBusy || !d.version || isDirty} onClick={file} title={isDirty ? 'Save or revert your edit first' : undefined}>
                  {isBusy ? 'Filing…' : d.refused ? 'Submit again' : 'Submit to Jira'}
                </button>
                <span class="sub" style={{ fontSize: 11.5 }}>
                  Files it on {d.board.name}, in {sprintName(d.fields.sprint)}, with its images. Nothing is sent before you press it.
                </span>
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: '82px minmax(0, 1fr)', gap: '9px 10px', alignItems: 'center', fontSize: 12.5 }}>
              <Row name="Board">{d.board.name}</Row>
              {isFiled || !fields ? (
                <>
                  <Row name="Type">{type?.name ?? d.fields.type ?? '—'}</Row>
                  <Row name="Sprint">{sprintName(d.fields.sprint)}</Row>
                </>
              ) : (
                <>
                  <Row name="Type">
                    <select class="field" aria-label="Type" value={type?.id ?? ''} disabled={busy} onChange={e => setField({ type: (e.target as HTMLSelectElement).value })}>
                      {!type && <option value="">Pick one…</option>}
                      {fields.types.map(t => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </Row>
                  <Row name="Sprint">
                    <select class="field" aria-label="Sprint" value={d.fields.sprint ?? ''} disabled={busy} onChange={e => setField({ sprint: (e.target as HTMLSelectElement).value })}>
                      <option value="">{fields.sprints.find(s => s.state === 'active')?.name ?? 'Active sprint'} (active)</option>
                      {fields.sprints
                        .filter(s => s.state === 'future')
                        .map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      <option value="backlog">Backlog</option>
                    </select>
                  </Row>
                  {(type?.fields ?? []).map(f => (
                    <Row key={f.id} name={f.name}>
                      <FieldPick f={f} d={d} busy={busy} set={setField} />
                    </Row>
                  ))}
                </>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: '1px solid var(--surface0)' }}>
              <h3 class="sub" style={{ fontSize: 11, letterSpacing: '.04em' }}>
                WRITER
              </h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 10px', borderRadius: 10, background: 'var(--base)', border: '1px solid var(--surface0)' }}>
                <span class="grow" style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <b>{isFiled ? 'Ended when filed' : WRITER[d.writer.state]}</b>
                  <span class="sub ellipsis" style={{ fontSize: 11.5 }}>
                    {d.skill}
                    {d.repo ? ` · ${home(d.repo)}` : ''}
                  </span>
                </span>
                {writer && (
                  <button type="button" class="b b-line" onClick={() => void openAgent(writer)}>
                    Open
                  </button>
                )}
              </div>
            </div>
            {d.versions.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 14, borderTop: '1px solid var(--surface0)' }}>
                <h3 class="sub" style={{ fontSize: 11, letterSpacing: '.04em' }}>
                  VERSIONS
                </h3>
                {[...d.versions].reverse().map(v => (
                  <span key={v.n} style={{ display: 'flex', gap: 8, fontSize: 12 }}>
                    <span class="mono" style={{ width: 24, color: v.n === d.version ? 'var(--patina)' : 'var(--subtext0)', fontWeight: 600 }}>
                      v{v.n}
                    </span>
                    <span class="sub grow ellipsis" title={v.why}>
                      {v.by === 'you' ? 'your edit' : v.why || 'the agent'}
                    </span>
                    <span class="sub">{ago(v.at)}</span>
                  </span>
                ))}
              </div>
            )}
            {!isFiled && (
              <>
                <span class="grow" />
                <button type="button" class="b b-danger" style={{ alignSelf: 'flex-start' }} disabled={busy || isBusy} onClick={discard}>
                  Discard draft
                </button>
              </>
            )}
          </aside>
        </div>
      </section>
    </>
  )
}

function Row({ name, children }: { name: string; children: ComponentChildren }) {
  return (
    <div style={{ display: 'contents' }}>
      <span class="sub">{name}</span>
      <span style={{ minWidth: 0 }}>{children}</span>
    </div>
  )
}

function FieldPick({ f, d, busy, set }: { f: FieldSpec; d: Draft; busy: boolean; set: (x: Fields) => void }) {
  if (f.id === 'labels') return <Labels d={d} set={set} />
  if (f.id === 'priority')
    return (
      <select class="field" aria-label={f.name} value={d.fields.priority ?? ''} disabled={busy} onChange={e => set({ priority: (e.target as HTMLSelectElement).value })}>
        <option value="">{f.required ? 'Pick one…' : 'Default'}</option>
        {f.options.map(o => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    )
  if (f.id === 'components')
    return (
      <select class="field" aria-label={f.name} value={d.fields.components?.[0] ?? ''} disabled={busy} onChange={e => set({ components: [(e.target as HTMLSelectElement).value].filter(Boolean) })} style={f.required && !d.fields.components?.length ? { borderColor: 'rgba(242, 100, 126, 0.6)' } : undefined}>
        <option value="">{f.required ? 'Pick one…' : 'None'}</option>
        {f.options.map(o => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    )
  return (
    <span class="sub" style={{ fontSize: 12, color: f.required ? 'var(--red)' : undefined }} title="Dominus can't set this field yet">
      {f.required ? 'required: set it in Jira' : '—'}
    </span>
  )
}

function Labels({ d, set }: { d: Draft; set: (x: Fields) => void }) {
  const [text, setText] = useState((d.fields.labels ?? []).join(' '))
  return <input class="field" aria-label="Labels" value={text} placeholder="none" onInput={e => setText((e.target as HTMLInputElement).value)} onBlur={() => set({ labels: text.split(/[\s,]+/).filter(Boolean) })} style={{ color: 'var(--text)' }} />
}

function Notes({ d }: { d: Draft }) {
  const said = d.versions.filter(v => v.by === 'agent' && v.why).map(v => ({ at: v.at, who: 'Agent' as const, text: v.why, quote: '', tail: `made v${v.n}` }))
  const items = [
    ...d.notes.flatMap(n => [
      { at: n.at, who: 'You' as const, text: n.text, quote: n.quote ?? '', tail: n.answered ? '' : 'waiting for the agent' },
      ...(n.answered?.reply ? [{ at: n.answered.at, who: 'Agent' as const, text: n.answered.reply, quote: '', tail: `made v${n.answered.version}` }] : []),
    ]),
    ...said,
  ].sort((a, b) => a.at - b.at)
  return (
    <section aria-label="Notes to the agent" style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: '1px solid var(--surface0)' }}>
      <h3 style={{ fontSize: 13 }}>Notes to the agent{d.state === 'filed' ? ' (closed)' : ''}</h3>
      {!items.length && <span class="sub" style={{ fontSize: 12 }}>Ask for a change below. Select text in the Markdown view to note one part.</span>}
      {items.map((x, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '9px 12px', borderRadius: 10, background: x.who === 'You' ? 'var(--crust)' : '#141a19', border: '1px solid var(--surface0)' }}>
          <span class="sub" style={{ display: 'flex', gap: 8, fontSize: 11.5 }}>
            <b style={{ color: x.who === 'You' ? 'var(--patina)' : 'var(--blue)' }}>{x.who}</b>
            <span>
              {ago(x.at)} ago{x.tail ? ` · ${x.tail}` : ''}
            </span>
          </span>
          {x.quote && (
            <span class="sub" style={{ paddingLeft: 8, borderLeft: '2px solid var(--surface1)', fontSize: 12 }}>
              {x.quote}
            </span>
          )}
          <span style={{ whiteSpace: 'pre-wrap' }}>{x.text}</span>
        </div>
      ))}
    </section>
  )
}
