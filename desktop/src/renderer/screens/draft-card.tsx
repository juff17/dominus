import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { D, act, ago, call, enc, home, openAgent, opened, useApi, useLive, useOnce } from '../api.ts'
import { Empty, ICON, Icon, Scrim, Seg } from '../ui.tsx'
import { Shots } from './shots.tsx'
import { type Draft, type Fields, type FieldSpec, type TicketFields, STATE, WRITER, titleOf } from './draft-model.ts'
import { Markdown } from './draft-markdown.tsx'

export function DraftCard({ d, close }: { d: Draft; close: () => void }) {
  const { snapshot } = useLive()
  const isFiled = d.state === 'filed'
  const isBusy = d.state === 'filing'
  const [view, setView] = useState<'preview' | 'markdown'>('preview')
  const [title, setTitle] = useState(d.title)
  const [body, setBody] = useState(d.body)
  const [base, setBase] = useState(d.version)
  const [quote, setQuote] = useState('')
  const [old, setOld] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const [busy, once] = useOnce()
  const box = useRef<HTMLTextAreaElement>(null)
  const text = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = text.current
    if (!el || isFiled) return
    const pick = () => setQuote(was => (window.getSelection()?.toString() ?? '').trim().slice(0, 1000) || was)
    el.addEventListener('mouseup', pick)
    return () => el.removeEventListener('mouseup', pick)
  }, [isFiled, view, d.version])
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
  const viewing = old !== null && old !== d.version && d.versions.some(v => v.n === old) ? old : null
  const fetched = useApi<PastVersion>(viewing ? `/v1/tickets/drafts/${enc(d.id)}/versions/${viewing}` : null).data
  const past = fetched && fetched.n === viewing ? fetched : null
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
  const restore = () =>
    void once(async () => {
      if (!past) return
      const r = await act('PUT', `/v1/tickets/drafts/${enc(d.id)}`, { version: d.version, title: past.title, body: past.body })
      if (r.isOk) setOld(null)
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
          {!isFiled && d.version > 0 && !viewing && <Seg label="View" value={view} options={['preview', 'markdown'] as const} names={{ preview: 'Preview', markdown: 'Markdown' }} onChange={setView} />}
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
            {viewing ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10, background: 'var(--surface0)' }}>
                  <span class="grow" style={{ fontSize: 12 }}>
                    Viewing v{viewing}, an older version. The latest is v{d.version}.
                  </span>
                  <button type="button" class="b b-line" onClick={() => setOld(null)}>
                    Back to latest
                  </button>
                  {!isFiled && (
                    <button type="button" class="b b-fill" disabled={busy || isBusy || !past || isDirty} onClick={restore} title={isDirty ? 'Save or revert your edit first' : undefined}>
                      Restore as v{d.version + 1}
                    </button>
                  )}
                </div>
                {past ? (
                  <>
                    <h2 style={{ fontSize: 20, lineHeight: '27px' }}>{past.title}</h2>
                    <Markdown text={past.body} d={d} />
                  </>
                ) : (
                  <Empty>Loading v{viewing}…</Empty>
                )}
              </>
            ) : !d.version ? (
              <Empty>The agent is reading the code and writing the first version.</Empty>
            ) : view === 'markdown' && !isFiled ? (
              <>
                <input aria-label="Title" class="field" value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} style={{ fontSize: 16, fontWeight: 600, color: 'var(--text)', height: 38, flexShrink: 0 }} />
                <textarea ref={box} class="textarea mono" aria-label="Ticket markdown" rows={22} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} onSelect={pickQuote} style={{ fontSize: 12.5, flexShrink: 0 }} />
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
                <div ref={text}>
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
          <aside aria-label="Details" style={{ width: 300, flexShrink: 0, overflowX: 'hidden', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16, padding: 18, borderLeft: '1px solid var(--surface0)', background: 'var(--mantle)' }}>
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
            <div class="draft-fields" style={{ display: 'grid', gridTemplateColumns: '82px minmax(0, 1fr)', gap: '9px 10px', alignItems: 'center', fontSize: 12.5 }}>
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
                {writer && (d.writer.state === 'working' || d.writer.state === 'needs') && (
                  <button type="button" class="b b-line" onClick={() => void openAgent(writer)}>
                    Open
                  </button>
                )}
              </div>
            </div>
            {d.versions.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 14, borderTop: '1px solid var(--surface0)' }}>
                <h3 class="sub" style={{ fontSize: 11, letterSpacing: '.04em' }}>
                  VERSION HISTORY
                </h3>
                {[...d.versions].reverse().map(v => (
                  <button type="button" key={v.n} class={`link row ${v.n === (viewing ?? d.version) ? 'sel' : ''}`} aria-current={v.n === (viewing ?? d.version) ? 'true' : undefined} onClick={() => setOld(v.n === d.version ? null : v.n)} style={{ display: 'flex', gap: 8, fontSize: 12, padding: '4px 6px', margin: '0 -6px', borderRadius: 6 }}>
                    <span class="mono" style={{ width: 24, color: v.n === d.version ? 'var(--patina)' : 'var(--subtext0)', fontWeight: 600 }}>
                      v{v.n}
                    </span>
                    <span class="sub grow ellipsis" title={v.why}>
                      {v.by === 'you' ? 'your edit' : v.why || 'the agent'}
                    </span>
                    <span class="sub">{ago(v.at)}</span>
                  </button>
                ))}
              </div>
            )}
            {!isFiled && (
              <>
                <span class="grow" />
                <button type="button" class="b b-danger" style={{ justifyContent: 'center' }} disabled={busy || isBusy} onClick={discard}>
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

type PastVersion = { n: number; by: 'agent' | 'you'; at: number; why: string; title: string; body: string }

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

type Said = { at: number; who: 'You' | 'Agent'; text: string; quote: string; tail: string }
type Thread = Said & { replies: Said[] }

function threadsOf(d: Draft): Thread[] {
  const answered = new Set(d.notes.flatMap(n => (n.answered ? [n.answered.version] : [])))
  const why = (n: number) => d.versions.find(v => v.n === n)?.why ?? ''
  const notes: Thread[] = d.notes.map(n => ({
    at: n.at,
    who: 'You',
    text: n.text,
    quote: n.quote ?? '',
    tail: n.answered ? '' : 'waiting for the agent',
    replies: n.answered ? [{ at: n.answered.at, who: 'Agent', text: n.answered.reply || why(n.answered.version), quote: '', tail: `made v${n.answered.version}` }] : [],
  }))
  const own: Thread[] = d.versions.filter(v => v.by === 'agent' && v.why && !answered.has(v.n)).map(v => ({ at: v.at, who: 'Agent', text: v.why, quote: '', tail: `made v${v.n}`, replies: [] }))
  return [...notes, ...own].sort((a, b) => a.at - b.at)
}

function Comment({ x }: { x: Said }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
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
      {x.text && <span style={{ whiteSpace: 'pre-wrap' }}>{x.text}</span>}
    </div>
  )
}

function Notes({ d }: { d: Draft }) {
  const threads = threadsOf(d)
  return (
    <section aria-label="Notes to the agent" style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: '1px solid var(--surface0)' }}>
      <h3 style={{ fontSize: 13 }}>Notes to the agent{d.state === 'filed' ? ' (closed)' : ''}</h3>
      {!threads.length && <span class="sub" style={{ fontSize: 12 }}>Ask for a change below. Select text in the Markdown view to note one part.</span>}
      {threads.map((t, i) => (
        <article key={i} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--crust)', border: '1px solid var(--surface0)' }}>
          <Comment x={t} />
          {t.replies.map((r, k) => (
            <div key={k} style={{ marginLeft: 6, paddingLeft: 12, borderLeft: '2px solid var(--surface1)' }}>
              <Comment x={r} />
            </div>
          ))}
        </article>
      ))}
    </section>
  )
}
