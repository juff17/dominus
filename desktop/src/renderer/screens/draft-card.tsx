import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { D, ask, currentNav, opened, useOnce } from '../api.ts'
import { guardLeaving } from '../leaving.ts'
import { actOn, send as sendTo, urlOf, useGotIf } from '../endpoints.ts'
import { useAdjust, useSync } from '../effects.ts'
import { Ago, Banner, CloseButton, LineCount, RemoveButton, Badge, Tag } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Tone } from '../states.ts'
import { Glyph, ICON, Icon } from '../icons.tsx'
import { Empty, Scrim, Seg } from '../ui.tsx'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { Shots } from './shots.tsx'
import { type Draft, DraftState, type Fields, REFUSED, REFUSED_NEXT, RefusedBy, STATE, titleOf } from './draft-model.ts'
import { Markdown, diffClass } from './draft-markdown.tsx'
import { type Answer, Notes } from './draft-notes.tsx'
import { DraftFields, VersionHistory, Writer } from './draft-side.tsx'
import { madeBy, nextMajor, nextMinor, threadsOf } from './draft-threads.ts'
import { Mark, diffMarkdown } from '../markdowndiff.ts'
import { sprintText } from './draft-names.ts'
import { editOf, followed, isEdited, leaveQuestion } from './draft-edit.ts'
import { stepOf } from './draft-paging.ts'
import { Button } from '../button.tsx'

export const CardView = { Preview: 'preview', Markdown: 'markdown' } as const
export type CardView = (typeof CardView)[keyof typeof CardView]
export function DraftCard({ d, prev, next, pick, close }: { d: Draft; prev?: Draft; next?: Draft; pick?: (d: Draft) => void; close: () => void }) {
  const at = { draftId: d.id }
  const isFiled = d.state === DraftState.Filed
  const isBusy = d.state === DraftState.Filing
  const [view, setView] = useState<CardView>('preview')
  const [kept, setEdit] = useState(() => editOf(d))
  const edit = followed(kept, d)
  const { title, body, base } = edit
  const [quote, setQuote] = useState('')
  const [shown, setShown] = useState<number | null>(null)
  const [diffed, setDiffed] = useState<number | null>(null)
  const [flashed, setFlashed] = useState('')
  const pane = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState('')
  const [sentNote, setSentNote] = useState('')
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [sentReply, setSentReply] = useState('')
  const [busy, once] = useOnce()
  const [doing, setDoing] = useState<Doing | ''>('')
  const main = (what: Doing, f: () => Promise<unknown>) =>
    void once(async () => {
      setDoing(what)
      await f().finally(() => setDoing(''))
    })
  const box = useRef<HTMLTextAreaElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const isDirty = isEdited(edit)
  const isBehind = base.version !== d.version
  const question = isFiled ? '' : leaveQuestion({ edit: isDirty, note: note !== sentNote && !!note.trim(), reply: answer?.text !== sentReply && !!answer?.text.trim() })
  useSync(() => {
    guardLeaving(question ? () => ask(question, 'Leave', true) : null)
    return () => guardLeaving(null)
  }, [question])
  const closeDone = () => {
    guardLeaving(null)
    close()
  }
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
  useAdjust(() => setEdit(was => followed(was, d)), [d.version])
  useEffect(() => {
    if (d.isUnseen) void sendTo('PUT /v1/tickets/drafts/{draftId}/marks', at, { isSeen: true })
  }, [d.id, d.version, d.isUnseen])
  const { data: fields, error: fieldsErr } = useGotIf(!isFiled, 'GET /v1/tickets/fields', { all: true, draftId: d.id })
  const version = d.versions.find(v => v.n === shown) ?? d.versions.find(v => v.n === d.version)
  const viewing = version && version.n !== d.version ? version.n : null
  const { data: fetched, error: pastErr } = useGotIf(viewing, 'GET /v1/tickets/drafts/{draftId}/versions/{n}', { ...at, n: String(viewing) })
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
  const { data: before, error: beforeErr } = useGotIf(isDiff, 'GET /v1/tickets/drafts/{draftId}/versions/{n}', { ...at, n: String(prior?.n) })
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
  const setField = (f: Fields) => void once(() => actOn('PUT /v1/tickets/drafts/{draftId}', at, { version: d.version, fields: f }))
  const save = () => main(Doing.Save, () => actOn('PUT /v1/tickets/drafts/{draftId}', at, { version: d.version, title, body }))
  const follow = () => setShown(was => (was === version?.n ? null : was))
  const send = () =>
    void once(async () => {
      if (!note.trim()) return
      setSentNote(note)
      const r = await actOn('POST /v1/tickets/drafts/{draftId}/notes', at, { text: note, ...(quote ? { quote } : {}), ...from })
      setSentNote('')
      if (!r.isOk) return
      setNote(was => (was === note ? '' : was))
      setQuote(was => (was === quote ? '' : was))
      follow()
    })
  const startReply = async (to: string) => {
    if (answer?.text.trim() && answer.to !== to && !(await ask(leaveQuestion({ edit: false, note: false, reply: true }), 'Leave', true))) return
    setAnswer({ to, text: '' })
  }
  const reply = (replyTo: string, text: string) =>
    void once(async () => {
      setSentReply(text)
      const r = await actOn('POST /v1/tickets/drafts/{draftId}/notes', at, { text, replyTo, ...from })
      setSentReply('')
      if (!r.isOk) return
      setAnswer(was => (was?.text === text ? null : was))
      follow()
    })
  const restore = () =>
    main(Doing.Restore, async () => {
      if (!past) return
      const r = await actOn('PUT /v1/tickets/drafts/{draftId}', at, { version: d.version, title: past.title, body: past.body })
      if (r.isOk) setShown(null)
    })
  const file = () =>
    main(Doing.Submit, async () => {
      const r = await actOn('POST /v1/tickets/drafts/{draftId}/file', at, { version: d.version })
      if (r.isOk && currentNav().route.id === d.id) closeDone()
    })
  const discard = async () => {
    if (!(await ask(`Discard the draft “${titleOf(d)}”? This can’t be undone.`, 'Discard', true))) return
    void once(async () => {
      const r = await actOn('DELETE /v1/tickets/drafts/{draftId}', at)
      if (r.isOk) closeDone()
    })
  }
  const pickQuote = () => {
    const el = box.current
    if (!el || el.selectionStart === el.selectionEnd) return
    setQuote(el.value.slice(el.selectionStart, el.selectionEnd).trim().slice(0, 1000))
  }
  return (
    <>
      <Scrim close={close} />
      {pick && prev && <Edge side="prev" isDirty={isDirty} onClick={() => pick(prev)} />}
      {pick && next && <Edge side="next" isDirty={isDirty} onClick={() => pick(next)} />}
      <section ref={card} role="dialog" aria-modal="true" aria-label={`Ticket draft: ${titleOf(d)}`} aria-keyshortcuts={prev || next ? 'ArrowLeft ArrowRight' : undefined} class="dialog centered draft-dialog">
        <header>
          <span class="said">{d.board.name}</span>
          <span class="sub">/</span>
          {isFiled ? <span class="mono ticket-key">{d.filed?.key}</span> : <Tag>{d.version ? `Draft · v${d.label}` : 'Draft'}</Tag>}
          <Badge look={STATE[d.state]} />
          <span class="grow" />
          {version && (
            <Button aria-pressed={isDiff} disabled={!prior} onClick={toggleDiff} title={prior ? `Compare v${version.label} with v${prior.label}` : `v${version.label} is the first version`}>
              Show diff
            </Button>
          )}
          {!isFiled && d.version > 0 && !viewing && <Seg label="View" value={view} options={[CardView.Preview, CardView.Markdown] as const} names={{ preview: 'Preview', markdown: 'Markdown' }} onChange={pickView} />}
          <CloseButton onClick={close} />
        </header>
        <div class="draft-body">
          <div ref={pane} class="draft-pane">
            {d.refused && (
              <div data-refused>
                <Banner tone={Tone.Danger} role="alert">
                  <b>
                    <Glyph mark={STATE.refused.glyph} /> {REFUSED[d.refused.by ?? RefusedBy.Dominus]}
                  </b>
                  <span class="draft-said">{d.refused.err}</span>
                  <span class="said">{REFUSED_NEXT[d.refused.by ?? RefusedBy.Dominus]}</span>
                </Banner>
              </div>
            )}
            {isFiled && d.filed && (
              <Banner tone={Tone.Ok}>
                <span class="banner-row">
                  <Glyph mark={STATE.filed.glyph} />
                  <span class="draft-said grow">
                    Submitted as <b>{d.filed.key}</b> <Ago at={d.filed.at} /> ago. This copy is read-only: change it in Jira.
                  </span>
                  <Button onClick={() => void D().open.url(d.filed?.url ?? '').then(opened)}>
                    Open in Jira
                    <Icon d={ICON.external} size={12} width={2.2} />
                  </Button>
                </span>
              </Banner>
            )}
            {d.filed?.warnings?.map(w => (
              <Banner key={w} tone={Tone.Warn}>
                <span class="draft-said">Needs a fix in Jira: {w}</span>
              </Banner>
            ))}
            {version && (viewing || isDiff) && (
              <div class="draft-bar">
                <Banner>
                  <span class="banner-row">
                    <span class="grow">
                      {viewing && `Viewing v${version.label}. The current version is v${d.label}.${isFiled ? '' : ` From here, a reply makes v${nextMinor(d.versions, version.label)} and a new note makes v${nextMajor(d.versions)}.`}`}
                      {isDiff && (
                        <span class="draft-said">
                          {beforeErr ? (
                            `Couldn’t read v${prior.label}: ${beforeErr}`
                          ) : !isDiffReady ? (
                            `Reading v${prior.label}…`
                          ) : added + removed === 0 ? (
                            `The title and text are the same as in v${prior.label}.`
                          ) : (
                            <>
                              Changes since v{prior.label} <LineCount add={added} del={removed} />
                            </>
                          )}
                        </span>
                      )}
                    </span>
                    {isDiff && cause && (
                      <Button onClick={() => setFlashed(cause.key)}>
                        See the note
                      </Button>
                    )}
                    {viewing && (
                      <Button onClick={() => show(d.version)}>
                        Back to v{d.label}
                      </Button>
                    )}
                    {viewing && !isFiled && (
                      <Button kind="main" disabled={busy || isBusy || !past || isDirty} onClick={restore} title={isDirty ? 'Save or revert your edit first' : undefined}>
                        {doing === Doing.Restore ? 'Restoring…' : `Restore as v${nextMajor(d.versions)}`}
                      </Button>
                    )}
                  </span>
                </Banner>
              </div>
            )}
            {viewing && !past ? (
              pastErr ? <ReadError isBare what={`v${version?.label}`} read="the drafts" why={pastErr} /> : <Empty>{`Reading v${version?.label}…`}</Empty>
            ) : !d.version ? (
              <Empty>The agent is reading the code and writing the first version.</Empty>
            ) : view === CardView.Markdown && !isFiled ? (
              <>
                <input aria-label="Title" class="field draft-title" value={title} onInput={e => setEdit({ ...edit, title: (e.target as HTMLInputElement).value })} />
                <textarea ref={box} class="textarea mono draft-source" aria-label="Ticket markdown" rows={22} value={body} onInput={e => setEdit({ ...edit, body: (e.target as HTMLTextAreaElement).value })} onSelect={pickQuote} />
                {isDirty && (
                  <Banner>
                    <span class="banner-row">
                      <span class="in-tone" data-tone={Tone.Warn}>
                        <Glyph mark="●" />
                      </span>
                      <span class="grow">
                        Your edit, not saved. Saving makes it v{nextMajor(d.versions)}.{isBehind ? ` v${d.label} was saved since you began. It stays in Version history.` : ''}
                      </span>
                      <Button onClick={() => setEdit(editOf(d))}>
                        Revert
                      </Button>
                      <Button kind="main" disabled={busy || isBusy} onClick={save}>
                        {doing === Doing.Save ? 'Saving…' : isBehind ? `Save over v${d.label}` : 'Save'}
                      </Button>
                    </span>
                  </Banner>
                )}
              </>
            ) : (
              <>
                {isRetitled && <h2 class={`pane-title ${diffClass(Mark.Del)}`}>{before.title}</h2>}
                <h2 class={`pane-title ${diffClass(isRetitled ? Mark.Add : undefined) ?? ''}`}>{now?.title}</h2>
                <div ref={text}>
                  <Markdown blocks={diff?.blocks ?? []} d={d} />
                </div>
              </>
            )}
            {d.images.length > 0 && <Shots paths={d.images} src={n => urlOf('GET /v1/tickets/drafts/{draftId}/images/{n}', { ...at, n: String(n) })} label="Images" />}
            <Notes threads={notesThen} at={viewing ? (version?.label ?? '') : ''} isClosed={isFiled} canReply={!isFiled && !isBusy && !stuck} busy={busy} isReplying={sentReply !== ''} flashed={flashed} answer={answer} setAnswer={setAnswer} start={to => void startReply(to)} reply={reply} show={show} />
            {!isFiled && (
              <div class="draft-ask">
                {quote && (
                  <span class="draft-line">
                    <span class="draft-quote ellipsis grow">On: {quote}</span>
                    <RemoveButton isSmall label="Note on the whole draft" onClick={() => setQuote('')} />
                  </span>
                )}
                <PromptBox label="Note to the agent" isDisabled={!!stuck} isSending={sentNote !== ''} placeholder={stuck || (quote ? 'What should change in the selected part?' : 'Ask the agent to change something in the draft')} value={note} onChange={setNote} submitOn={SubmitOn.Enter} onSubmit={send} send={{ label: 'Send', isBlocked: busy || !!stuck }} />
              </div>
            )}
          </div>
          <aside aria-label="Details" class="draft-side">
            {!isFiled && (
              <div class="draft-ask">
                <Button kind="main" class="draft-wide" disabled={busy || isBusy || !d.version || isDirty} onClick={file} title={isDirty ? 'Save or revert your edit first' : undefined}>
                  {isBusy || doing === Doing.Submit ? 'Submitting…' : 'Submit to Jira'}
                </Button>
                <span class="said">
                  Submits {d.version ? `v${d.label}` : 'it'} to {d.board.name}, in {sprintText(fields, d.fields.sprint)}, with its images. Nothing is sent before you press it.
                </span>
              </div>
            )}
            <DraftFields d={d} fields={fields} isUnread={!!fieldsErr} busy={busy} setField={setField} />
            <Writer d={d} />
            <VersionHistory d={d} at={version?.n ?? d.version} whyOf={whyOf} show={show} />
            {!isFiled && (
              <>
                <span class="grow" />
                <Button kind="danger" class="draft-wide" disabled={busy || isBusy} onClick={discard}>
                  Discard draft
                </Button>
              </>
            )}
          </aside>
        </div>
      </section>
    </>
  )
}

const Doing = { Save: 'save', Restore: 'restore', Submit: 'submit' } as const
type Doing = (typeof Doing)[keyof typeof Doing]

function Edge({ side, isDirty, onClick }: { side: 'prev' | 'next'; isDirty: boolean; onClick: () => void }) {
  const name = side === 'prev' ? 'Previous draft' : 'Next draft'
  return (
    <button type="button" class={`draft-edge ${side}`} aria-label={name} title={isDirty ? 'Save or revert your edit first' : name} disabled={isDirty} onClick={onClick}>
      <Icon d={side === 'prev' ? ICON.left : ICON.right} size={22} width={2} />
    </button>
  )
}

const VersionBy = { Agent: 'agent', You: 'you' } as const
