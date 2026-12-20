import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { D, act, ago, call, currentNav, enc, home, openAgent, opened, useApi, useLive, useOnce } from '../api.ts'
import { Empty, ICON, Icon, Scrim, Seg } from '../ui.tsx'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { Shots } from './shots.tsx'
import { type Draft, DraftState, type FieldSpec, type Fields, STATE, SprintState, type TicketFields, WRITER, WriterState, titleOf } from './draft-model.ts'
import { Markdown, diffClass } from './draft-markdown.tsx'
import { Notes } from './draft-notes.tsx'
import { CustomPick } from './choicepick.tsx'
import { splitFields } from './choices.ts'
import { historyOf, madeBy, nextMajor, nextMinor, threadsOf } from './draft-threads.ts'
import { Mark, diffMarkdown } from '../markdowndiff.ts'
import { stepOf } from './draft-paging.ts'

export const CardView = { Preview: 'preview', Markdown: 'markdown' } as const
export type CardView = (typeof CardView)[keyof typeof CardView]
export function DraftCard({ d, prev, next, pick, close }: { d: Draft; prev?: Draft; next?: Draft; pick?: (d: Draft) => void; close: () => void }) {
  const { snapshot } = useLive()
  const isFiled = d.state === DraftState.Filed
  const isBusy = d.state === DraftState.Filing
  const [view, setView] = useState<CardView>('preview')
  const [title, setTitle] = useState(d.title)
  const [body, setBody] = useState(d.body)
  const [base, setBase] = useState(d.version)
  const [quote, setQuote] = useState('')
  const [shown, setShown] = useState<number | null>(null)
  const [diffed, setDiffed] = useState<number | null>(null)
  const [flashed, setFlashed] = useState('')
  const [isMore, setMore] = useState(false)
  const pane = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState('')
  const [busy, once] = useOnce()
  const box = useRef<HTMLTextAreaElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const isDirty = title !== d.title || body !== d.body
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!pick || isDirty) return
    const onKey = (e: KeyboardEvent) => {
      const step = stepOf(e)
      const to = step === -1 ? prev : step === 1 ? next : undefined
      if (!to) return
      const dialogs = document.querySelectorAll('[role=dialog], [role=alertdialog]')
      if (dialogs[dialogs.length - 1] !== card.current) return
      e.preventDefault()
      pick(to)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prev, next, pick, isDirty])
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
  const fields = useApi<TicketFields>(isFiled ? null : '/v1/tickets/fields?all=true').data
  const version = d.versions.find(v => v.n === shown) ?? d.versions.find(v => v.n === d.version)
  const viewing = version && version.n !== d.version ? version.n : null
  const versionPath = (n: number) => `/v1/tickets/drafts/${enc(d.id)}/versions/${n}`
  const fetched = useApi<PastVersion>(viewing ? versionPath(viewing) : null).data
  const past = fetched && fetched.n === viewing ? fetched : null
  useEffect(() => {
    const el = text.current
    if (!el || isFiled) return
    const pick = () => setQuote(was => (window.getSelection()?.toString() ?? '').trim().slice(0, 1000) || was)
    el.addEventListener('mouseup', pick)
    return () => el.removeEventListener('mouseup', pick)
  }, [isFiled, view, d.version, viewing, past?.n])
  const prior = d.versions.find(v => v.n === version?.from)
  const isDiff = !!prior && diffed === version?.n
  const { data: before, error: beforeErr } = useApi<PastVersion>(isDiff ? versionPath(prior.n) : null)
  const now = viewing ? past : d
  const diff = useMemo(() => (now ? diffMarkdown(before?.body ?? now.body, now.body) : null), [before?.body, now?.body])
  const isRetitled = !!before && !!now && before.title !== now.title
  const added = (diff?.added ?? 0) + (isRetitled ? 1 : 0)
  const removed = (diff?.removed ?? 0) + (isRetitled ? 1 : 0)
  const isDiffReady = !!before && !!now
  useEffect(() => {
    if (isDiffReady) pane.current?.querySelector('.diff-add, .diff-del')?.scrollIntoView({ block: 'nearest' })
  }, [isDiffReady])
  useEffect(() => {
    if (!flashed) return
    pane.current?.querySelector(`[data-say="${flashed}"]`)?.scrollIntoView({ block: 'center' })
    const t = setTimeout(() => setFlashed(''), 1600)
    return () => clearTimeout(t)
  }, [flashed])
  const show = (n: number) => {
    setQuote('')
    setView('preview')
    setShown(n === d.version ? null : n)
    setDiffed(null)
    pane.current?.scrollTo({ top: 0 })
  }
  const toggleDiff = () => {
    setView('preview')
    setDiffed(isDiff ? null : (version?.n ?? null))
  }
  const pickView = (to: CardView) => {
    setView(to)
    setDiffed(null)
  }
  const threads = threadsOf(d)
  const notesThen = threadsOf(d, version?.n ?? d.version)
  const from = viewing ? { version: viewing } : {}
  const stuck = !viewing ? '' : d.notes.some(n => !n.answered) ? `The agent is still answering your note on v${d.label}` : isDirty ? `Save or revert your edit of v${d.label} first` : ''
  const whyOf = (v: Draft['versions'][number]) => (v.by === VersionBy.You ? 'your edit' : v.why || madeBy(threads, v.n)?.text || 'the agent')
  const cause = version ? madeBy(threads, version.n) : undefined
  const type = fields?.types.find(t => t.id === d.fields.type) ?? fields?.types.find(t => t.name.toLowerCase() === (d.fields.type ?? '').toLowerCase())
  const { main, extra } = splitFields(type?.fields ?? [], d, fields?.defaults ?? {})
  const writer = d.writer.agentId ? snapshot?.agents.find(a => a.id === d.writer.agentId) : undefined
  const setField = (f: Fields) => void once(() => act('PUT', `/v1/tickets/drafts/${enc(d.id)}`, { version: d.version, fields: f }))
  const save = () => void once(() => act('PUT', `/v1/tickets/drafts/${enc(d.id)}`, { version: base, title, body }))
  const send = () =>
    void once(async () => {
      if (!note.trim()) return
      const r = await act('POST', `/v1/tickets/drafts/${enc(d.id)}/notes`, { text: note, ...(quote ? { quote } : {}), ...from })
      if (r.isOk) {
        setNote('')
        setQuote('')
      }
    })
  const reply = async (replyTo: string, text: string): Promise<boolean> => {
    const r = await once(() => act('POST', `/v1/tickets/drafts/${enc(d.id)}/notes`, { text, replyTo, ...from }))
    return r?.isOk === true
  }
  const restore = () =>
    void once(async () => {
      if (!past) return
      const r = await act('PUT', `/v1/tickets/drafts/${enc(d.id)}`, { version: d.version, title: past.title, body: past.body })
      if (r.isOk) setShown(null)
    })
  const which = d.versions.length > 1 ? ` v${d.label}` : ''
  const file = () =>
    void once(async () => {
      const r = await act('POST', `/v1/tickets/drafts/${enc(d.id)}/file`, { version: d.version })
      if (r.isOk && currentNav().route.id === d.id) close()
    })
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
  const sprintName = (id?: string) => (id === 'backlog' ? 'Backlog' : (fields?.sprints.find(s => s.id === id)?.name ?? fields?.sprints.find(s => s.state === SprintState.Active)?.name ?? 'Active sprint'))
  return (
    <>
      <Scrim close={close} />
      {prev && <span class="draft-edge draft-edge-prev" aria-hidden="true"><Icon d="M15 6l-6 6 6 6" size={22} width={2} /></span>}
      {next && <span class="draft-edge draft-edge-next" aria-hidden="true"><Icon d="M9 6l6 6-6 6" size={22} width={2} /></span>}
      <section ref={card} role="dialog" aria-modal="true" aria-label={`Ticket draft: ${titleOf(d)}`} aria-keyshortcuts={prev || next ? 'ArrowLeft ArrowRight' : undefined} class="dialog" style={{ top: 28, bottom: 28, transform: 'translateX(-50%)', width: 'min(1100px, 95vw)' }}>
        <header>
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            {d.board.name}
          </span>
          <span class="sub">/</span>
          {isFiled ? (
            <span class="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>
              {d.filed?.key}
            </span>
          ) : (
            <span style={{ padding: '1px 8px', borderRadius: 'var(--radius-pill)', background: 'var(--caution-fill)', color: 'var(--caution)', fontSize: 'var(--text-sm)', fontWeight: 600 }}>Draft{d.version ? ` · v${d.label}` : ''}</span>
          )}
          <span style={{ color: STATE[d.state].color, fontSize: 'var(--text-sm)', fontWeight: 600 }}>
            {STATE[d.state].glyph} {STATE[d.state].name}
          </span>
          <span class="grow" />
          {version && (
            <button type="button" class={`b ${isDiff ? 'b-accent' : 'b-line'}`} disabled={!prior} onClick={toggleDiff} title={prior ? `Compare v${version.label} with v${prior.label}` : `v${version.label} is the first version`}>
              {isDiff ? 'Hide diff' : 'Show diff'}
            </button>
          )}
          {!isFiled && d.version > 0 && !viewing && <Seg label="View" value={view} options={[CardView.Preview, CardView.Markdown] as const} names={{ preview: 'Preview', markdown: 'Markdown' }} onChange={pickView} />}
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <div ref={pane} style={{ flex: 1, minWidth: 0, overflow: 'auto', overflowWrap: 'anywhere', padding: '18px 26px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {d.refused && (
              <div role="alert" data-refused style={{ display: 'flex', gap: 10, padding: '10px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--danger-wash)', border: '1px solid var(--danger-line)' }}>
                <span style={{ color: 'var(--danger)', fontWeight: 700 }}>✗</span>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <b>Jira refused the ticket, so nothing was filed</b>
                  <span>{d.refused.err}</span>
                  <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
                    Your draft is kept as it was. Fix it and submit again, or ask the agent below.
                  </span>
                </span>
              </div>
            )}
            {isFiled && d.filed && (
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--ok-wash)', border: '1px solid var(--ok-line)' }}>
                <span style={{ color: 'var(--ok)', fontWeight: 700 }}>✓</span>
                <span class="grow">
                  Filed as <b>{d.filed.key}</b> {ago(d.filed.at)} ago. This copy is read-only: change it in Jira.
                </span>
                <button type="button" class="b b-line" onClick={() => void D().open.url(d.filed?.url ?? '').then(opened)}>
                  Open in Jira ↗
                </button>
              </div>
            )}
            {version && (viewing || isDiff) && (
              <div style={{ position: 'sticky', top: 0, zIndex: 1, flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--raised)', boxShadow: '0 -18px 0 var(--bg)' }}>
                <span class="grow" style={{ fontSize: 'var(--text-sm)' }}>
                  {viewing && `Viewing v${version.label}. The current version is v${d.label}.${isFiled ? '' : ` From here, a reply makes v${nextMinor(d.versions, version.label)} and a new note makes v${nextMajor(d.versions)}.`}`}
                  {isDiff && (
                    <span style={{ display: 'block' }}>
                      {beforeErr ? (
                        `Couldn't load v${prior.label}: ${beforeErr}`
                      ) : !isDiffReady ? (
                        `Loading v${prior.label}…`
                      ) : added + removed === 0 ? (
                        `The title and text are the same as in v${prior.label}.`
                      ) : (
                        <>
                          Changes since v{prior.label} <b style={{ color: 'var(--accent)' }}>+{added}</b> <b style={{ color: 'var(--danger)' }}>−{removed}</b>
                        </>
                      )}
                    </span>
                  )}
                </span>
                {isDiff && cause && (
                  <button type="button" class="b b-line" onClick={() => setFlashed(cause.key)}>
                    See the note
                  </button>
                )}
                {viewing && (
                  <button type="button" class="b b-line" onClick={() => show(d.version)}>
                    Back to v{d.label}
                  </button>
                )}
                {viewing && !isFiled && (
                  <button type="button" class="b b-fill" disabled={busy || isBusy || !past || isDirty} onClick={restore} title={isDirty ? 'Save or revert your edit first' : undefined}>
                    Restore as v{nextMajor(d.versions)}
                  </button>
                )}
              </div>
            )}
            {viewing && !past ? (
              <Empty>Loading v{version?.label}…</Empty>
            ) : !d.version ? (
              <Empty>The agent is reading the code and writing the first version.</Empty>
            ) : view === CardView.Markdown && !isFiled ? (
              <>
                <input aria-label="Title" class="field" value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--fg)', height: 38, flexShrink: 0 }} />
                <textarea ref={box} class="textarea mono" aria-label="Ticket markdown" rows={22} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} onSelect={pickQuote} style={{ fontSize: 'var(--text-md)', flexShrink: 0 }} />
                {isDirty && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--raised)' }}>
                    <span style={{ color: 'var(--caution)' }}>●</span>
                    <span class="grow" style={{ fontSize: 'var(--text-sm)' }}>
                      Your edit, not saved. Saving makes it v{nextMajor(d.versions)}.{base !== d.version ? ' The agent saved a newer version since you began.' : ''}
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
                {isRetitled && (
                  <h2 class={diffClass(Mark.Del)} style={{ fontSize: 'var(--text-2xl)', lineHeight: '27px' }}>
                    {before.title}
                  </h2>
                )}
                <h2 class={diffClass(isRetitled ? Mark.Add : undefined)} style={{ fontSize: 'var(--text-2xl)', lineHeight: '27px' }}>
                  {now?.title}
                </h2>
                <div ref={text}>
                  <Markdown blocks={diff?.blocks ?? []} d={d} />
                </div>
              </>
            )}
            {d.images.length > 0 && <Shots paths={d.images} src={n => `/v1/tickets/drafts/${enc(d.id)}/images/${n}`} label="Images" />}
            <Notes threads={notesThen} at={viewing ? (version?.label ?? '') : ''} isClosed={isFiled} canReply={!isFiled && !isBusy && !stuck} busy={busy} flashed={flashed} reply={reply} show={show} />
            {!isFiled && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {quote && (
                  <span class="sub" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 'var(--text-sm)' }}>
                    <span class="ellipsis grow" style={{ paddingLeft: 8, borderLeft: '2px solid var(--border)' }}>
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
                  <PromptBox label="Note to the agent" isDisabled={!!stuck} placeholder={stuck || (quote ? 'What should change in the selected part?' : 'Ask the agent to change something in the draft')} value={note} onChange={setNote} submitOn={SubmitOn.Enter} onSubmit={send} />
                  <button type="submit" class="b b-line" disabled={busy || !!stuck || !note.trim()}>
                    Send
                  </button>
                </form>
              </div>
            )}
          </div>
          <aside aria-label="Details" style={{ width: 300, flexShrink: 0, overflowX: 'hidden', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16, padding: 18, borderLeft: '1px solid var(--raised)', background: 'var(--panel)' }}>
            {!isFiled && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button type="button" class="b b-fill" style={{ height: 34, fontSize: 'var(--text-md)', justifyContent: 'center' }} disabled={busy || isBusy || !d.version || isDirty} onClick={file} title={isDirty ? 'Save or revert your edit first' : undefined}>
                  {isBusy ? 'Filing…' : d.refused ? `Submit${which} again` : `Submit${which} to Jira`}
                </button>
                <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
                  Files it on {d.board.name}, in {sprintName(d.fields.sprint)}, with its images. Nothing is sent before you press it.
                </span>
              </div>
            )}
            <div class="draft-fields" style={{ display: 'grid', gridTemplateColumns: '82px minmax(0, 1fr)', gap: '9px 10px', alignItems: 'center', fontSize: 'var(--text-md)' }}>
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
                      <option value="">{fields.sprints.find(s => s.state === SprintState.Active)?.name ?? 'Active sprint'} (active)</option>
                      {fields.sprints
                        .filter(s => s.state === SprintState.Future)
                        .map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      <option value="backlog">Backlog</option>
                    </select>
                  </Row>
                  {[...main, ...(isMore ? extra : [])].map(f => (
                    <Row key={f.id} name={f.name}>
                      {f.kind ? <CustomPick f={f} fields={fields} value={d.fields.custom?.[f.id] ?? ''} busy={busy} isRefused={d.state === DraftState.Refused && !!d.refused?.fields?.includes(f.id)} onChange={v => setField({ custom: { [f.id]: v } })} /> : <FieldPick f={f} d={d} busy={busy} set={setField} />}
                    </Row>
                  ))}
                  {extra.length > 0 && (
                    <button type="button" class="link" aria-expanded={isMore} onClick={() => setMore(m => !m)} style={{ gridColumn: '1 / -1', justifySelf: 'start', fontSize: 'var(--text-sm)' }}>
                      {isMore ? 'Fewer fields' : `More fields (${extra.length})`}
                    </button>
                  )}
                </>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: '1px solid var(--raised)' }}>
              <h3 class="sub" style={{ fontSize: 'var(--text-xs)', letterSpacing: '.04em' }}>
                WRITER
              </h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 10px', borderRadius: 'var(--radius-lg)', background: 'var(--bg)', border: '1px solid var(--raised)' }}>
                <span class="grow" style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <b>{isFiled ? 'Ended when filed' : WRITER[d.writer.state]}</b>
                  <span class="sub ellipsis" style={{ fontSize: 'var(--text-sm)' }}>
                    {d.skill}
                    {d.repo ? ` · ${home(d.repo)}` : ''}
                  </span>
                </span>
                {writer && (d.writer.state === WriterState.Working || d.writer.state === WriterState.Needs) && (
                  <button type="button" class="b b-line" onClick={() => void openAgent(writer)}>
                    Open
                  </button>
                )}
              </div>
            </div>
            {d.versions.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 14, borderTop: '1px solid var(--raised)' }}>
                <h3 class="sub" style={{ fontSize: 'var(--text-xs)', letterSpacing: '.04em' }}>
                  VERSION HISTORY
                </h3>
                {historyOf(d.versions).map(({ major, minors }) => (
                  <div key={major.n}>
                    <VersionRow v={major} why={whyOf(major)} isOn={major.n === (version?.n ?? d.version)} isLatest={major.n === d.version} show={show} />
                    {minors.length > 0 && (
                      <div style={{ marginLeft: 10, paddingLeft: 10, borderLeft: '1px solid var(--border)' }}>
                        {minors.map(m => (
                          <VersionRow key={m.n} v={m} why={whyOf(m)} isOn={m.n === (version?.n ?? d.version)} isLatest={m.n === d.version} show={show} />
                        ))}
                      </div>
                    )}
                  </div>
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

const VersionBy = { Agent: 'agent', You: 'you' } as const
type VersionBy = (typeof VersionBy)[keyof typeof VersionBy]
type PastVersion = { n: number; by: VersionBy; at: number; why: string; title: string; body: string }

function VersionRow({ v, why, isOn, isLatest, show }: { v: Draft['versions'][number]; why: string; isOn: boolean; isLatest: boolean; show: (n: number) => void }) {
  return (
    <button type="button" class={`link row ${isOn ? 'sel' : ''}`} aria-current={isOn ? 'true' : undefined} onClick={() => show(v.n)} style={{ display: 'flex', gap: 8, width: 'calc(100% + 12px)', fontSize: 'var(--text-sm)', padding: '4px 6px', margin: '0 -6px', borderRadius: 'var(--radius-sm)' }}>
      <span class="mono" style={{ minWidth: 30, color: isLatest ? 'var(--accent)' : 'var(--sub)', fontWeight: 600 }}>
        v{v.label}
      </span>
      <span class="sub grow ellipsis" title={why}>
        {why}
      </span>
      <span class="sub">{ago(v.at)}</span>
    </button>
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
      <select class="field" aria-label={f.name} value={d.fields.components?.[0] ?? ''} disabled={busy} onChange={e => set({ components: [(e.target as HTMLSelectElement).value].filter(Boolean) })} style={f.required && !d.fields.components?.length ? { borderColor: 'var(--danger-line)' } : undefined}>
        <option value="">{f.required ? 'Pick one…' : 'None'}</option>
        {f.options.map(o => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    )
  return (
    <span class="sub" style={{ fontSize: 'var(--text-sm)', color: f.required ? 'var(--danger)' : undefined }} title="Dominus can't set this field yet">
      {f.required ? 'required: set it in Jira' : '—'}
    </span>
  )
}

function Labels({ d, set }: { d: Draft; set: (x: Fields) => void }) {
  const [text, setText] = useState((d.fields.labels ?? []).join(' '))
  return <input class="field" aria-label="Labels" value={text} placeholder="none" onInput={e => setText((e.target as HTMLInputElement).value)} onBlur={() => set({ labels: text.split(/[\s,]+/).filter(Boolean) })} style={{ color: 'var(--fg)' }} />
}
