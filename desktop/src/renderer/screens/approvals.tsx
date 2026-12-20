import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { isGitLab, prWord } from '../../../../backend/core/pr-label.ts'
import { ContextLineKind, D, type ProposalSummary, Screen, act, ago, ask, call, currentNav, enc, go, messageOf, openAgent, opened, say, useApi, useLive, useNav, usePinned, useSetting } from '../api.ts'
import { type DiffSource, DiffTools, FileList, FileTree, useChangesViewer } from '../changesviewer.tsx'
import { splitPath, useBarHeight } from '../diffview.tsx'
import type { FileReview, Review } from '../flags.ts'
import { Empty, ICON, Icon } from '../ui.tsx'
import { codeUrl, pieces } from '../refs.ts'
import { ProposalBody } from './approval-body.tsx'
import { GLYPH, VERB, drafts } from './approval-look.ts'
import { ForgeComment } from './draft-markdown.tsx'
import { Shots } from './shots.tsx'
import { groupWork, orderOf } from '../worknames.ts'
import { NOTE_ID, NoteDetail } from './notedetail.tsx'
import { ApprovalsHead, ApprovalsTab } from './approval-history.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { openLink, proposalLinks, sessionLink, ticketLinks, useTicketOf } from './worklinks.ts'

type Commit = { sha: string; subject?: string; added?: number; removed?: number }
type Proposal = ProposalSummary & {
  pr: { url?: string; repo?: string; project?: string; forge?: string; number?: string | number; ref?: string; isPipeline?: boolean } | null
  body: string | null
  briefing: string | null
  thread: { author?: string; body?: string; where?: string; url?: string } | null
  comment: Comment | null
  context: string | null
  alwaysPlaces: string[]
  push: { local?: string; branch: string; remote?: string; worktree?: string; lease: string; head: string; commits: Commit[] } | null
  open: { title: string; base: string; from: string } | null
  job: { name?: string; stage?: string; reason?: string; url?: string } | null
  notice: { category: string; cause: string; fix: string } | null
  onto: string | null
  images: string[]
}
type DiffFile = { path: string; old?: string; status: string; add?: number; del?: number; binary?: boolean; viewed?: boolean; review?: FileReview }
type Diff = { from: string; to: string; files: DiffFile[]; diff: string; isCut: boolean; review?: Review }

export function Waiting() {
  const { snapshot } = useLive()
  const list = (snapshot?.proposals ?? []).filter(p => p.isOnApprovals)
  const handed = snapshot?.handed ?? []
  const notes = snapshot?.notes ?? []
  const { route } = useNav()
  const chosen = usePinned(list, 'id')
  const order = orderOf(useSetting('approvals.groupBy'))
  const groups = groupWork(list, order)
  const named = route.id?.startsWith(NOTE_ID) ? route.id.slice(NOTE_ID.length) : null
  const note = named !== null ? notes.find(n => n.file === named) : chosen === null ? notes[0] : undefined
  return (
    <div class="page">
      <aside class="side" aria-label="Waiting for you" style={{ width: 300, padding: '18px 12px' }}>
        <ApprovalsHead tab={ApprovalsTab.Waiting}>Nothing runs under your name until you approve it here.</ApprovalsHead>
        {groups.map(g => (
          <div key={g.repo} data-repo={g.repo} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span class="sub ellipsis" style={{ padding: '8px 8px 2px', fontSize: 'var(--text-xs)', fontWeight: 700, letterSpacing: '.06em' }}>
              {(g.repo || 'Other').toUpperCase()}
            </span>
            {g.items.map(item => (
              <div key={item.key} data-work={item.key} style={{ display: 'flex', flexDirection: 'column', gap: 1, marginLeft: 8, paddingLeft: 8, borderLeft: '1px solid var(--raised)' }}>
                {item.name && (
                  <span class="ellipsis" title={item.name} style={{ padding: '4px 8px 0 2px', fontSize: 'var(--text-md)', fontWeight: 600 }}>
                    {item.name}
                  </span>
                )}
                {item.sub && (
                  <span class="ellipsis sub mono" title={item.sub} style={{ padding: '0 8px 2px 2px', fontSize: 'var(--text-xs)' }}>
                    {item.sub}
                  </span>
                )}
                {item.rows.map(p => {
                  const on = p.id === chosen?.id
                  const bad = p.status === 'failed'
                  const h = p.headline
                  const top = h ? [h.action, h.detail].filter(Boolean).join(' · ') : p.title
                  const sub = [p.work.agent, p.kind].filter(Boolean).join(' · ')
                  return (
                    <button type="button" key={p.id} class={`link row ${on ? 'sel' : ''}`} data-proposal={p.id} aria-current={on ? 'page' : undefined} onClick={() => go({ screen: Screen.Approvals, id: p.id })} style={{ display: 'flex', gap: 10, padding: 8, borderRadius: 'var(--radius-md)' }}>
                      <span class="glyph-box" style={{ background: bad ? 'var(--danger-fill)' : 'var(--warn-fill)', color: bad ? 'var(--danger)' : 'var(--warn)' }}>
                        {bad ? '✗' : (GLYPH[p.kind] ?? '▲')}
                      </span>
                      <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <span class="ellipsis" style={{ fontWeight: 600 }} title={p.title}>
                          {top}
                        </span>
                        <span class="ellipsis sub" style={{ fontSize: 'var(--text-sm)' }}>
                          {bad ? (p.result?.message ?? 'failed') : p.isRunning ? 'running…' : sub}
                        </span>
                      </span>
                      <span class="sub" style={{ fontSize: 'var(--text-xs)' }}>
                        {ago(p.at)}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        ))}
        {notes.length > 0 && (
          <div data-testid="notes" style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: list.length ? 12 : 0 }}>
            <span class="sub" style={{ padding: '8px 8px 4px', fontSize: 'var(--text-xs)', fontWeight: 600, letterSpacing: '.06em' }}>
              NOTES FROM YOUR AGENTS
            </span>
            {notes.map(n => {
              const agent = snapshot?.agents.find(a => a.id === n.agentId)
              const on = n.file === note?.file
              return (
                <button type="button" key={n.file} data-note={n.file} class={`link row ${on ? 'sel' : ''}`} aria-current={on ? 'page' : undefined} onClick={() => go({ screen: Screen.Approvals, id: `${NOTE_ID}${n.file}` })} style={{ display: 'flex', gap: 10, padding: 8, borderRadius: 'var(--radius-md)' }}>
                  <span class="glyph-box" style={{ background: 'var(--note-fill)', color: 'var(--note)' }}>
                    <Icon d={ICON.note} size={14} width={2.2} />
                  </span>
                  <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span class="clamp2" style={{ fontWeight: 600 }}>
                      {n.message}
                    </span>
                    <span class="ellipsis sub" style={{ fontSize: 'var(--text-sm)' }}>
                      {[n.title, agent?.title].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span class="sub" style={{ fontSize: 'var(--text-xs)' }}>
                    {ago(n.at)}
                  </span>
                </button>
              )
            })}
          </div>
        )}
        {!list.length && !notes.length && <Empty>Nothing is waiting for you.</Empty>}
        {handed.length > 0 && (
          <div data-testid="handed" style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 12 }}>
            <span class="sub" style={{ padding: '8px 8px 4px', fontSize: 'var(--text-xs)', fontWeight: 600, letterSpacing: '.06em' }}>
              HANDED BACK · ITS SESSION DOES IT NOW
            </span>
            {handed.map(p => {
              const agent = snapshot?.agents.find(a => a.id === p.agentId)
              return (
                <div key={p.id} data-handed={p.id} style={{ display: 'flex', gap: 10, padding: 8, borderRadius: 'var(--radius-md)', alignItems: 'center' }}>
                  <span class="glyph-box" style={{ background: 'var(--info-fill)', color: 'var(--info)' }}>
                    ↩
                  </span>
                  <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <span class="ellipsis" style={{ fontWeight: 600 }}>
                      {p.title}
                    </span>
                    <span class="ellipsis sub" style={{ fontSize: 'var(--text-sm)' }} title={p.result?.message}>
                      {p.result?.message || 'approved, waiting on its session'}
                    </span>
                  </span>
                  {agent ? (
                    <button type="button" class="link sub" style={{ fontSize: 'var(--text-xs)' }} onClick={() => openAgent(agent)}>
                      Go
                    </button>
                  ) : (
                    <button type="button" class="link sub" style={{ fontSize: 'var(--text-xs)' }} onClick={() => void act('DELETE', `/v1/proposals/${enc(p.id)}`)}>
                      Dismiss
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </aside>
      {named !== null ? (
        note ? (
          <NoteDetail key={note.file} note={note} notes={notes} />
        ) : (
          <Empty>That note was dismissed. Pick another on the left.</Empty>
        )
      ) : chosen ? (
        <Detail key={chosen.id} id={chosen.id} list={list} />
      ) : chosen === undefined && list.length ? (
        <Empty>That one was settled or dismissed. Pick another on the left.</Empty>
      ) : note ? (
        <NoteDetail key={note.file} note={note} notes={notes} />
      ) : (
        <Empty>When an agent proposes a push, a reply or a job, it waits here.</Empty>
      )}
    </div>
  )
}

const forgeOf = (pr: { forge?: string }) => (pr.forge ? (isGitLab(pr.forge) ? 'gl' : 'gh') : '')

const ALWAYS_NAME: Record<string, string> = { open: 'new PR', manual: 'manual job', move: 'branch move', jira: 'Jira comment', follow: 'watch after a merge' }

const marks = new Map<string, { head: string; viewed: Set<string> }>()

const isOpenHere = (id: string): boolean => currentNav().route.screen === Screen.Approvals && currentNav().route.id === id

type DetailProps = { id: string; list: ProposalSummary[]; step?: (id: string | undefined) => void; isShown?: (id: string) => boolean }
export function Detail({ id, list, step = to => void go({ screen: Screen.Approvals, id: to }), isShown = isOpenHere }: DetailProps) {
  const { snapshot } = useLive()
  const ticketOf = useTicketOf()
  const nameOrder = orderOf(useSetting('approvals.groupBy'))
  const mustView = useSetting('approvals.requireViewed') !== false
  const { data: fetched, error, reload } = useApi<Proposal>(`/v1/proposals/${enc(id)}`)
  const [body, setBodyState] = useState<string | null>(drafts.get(id) ?? null)
  const setBody = (text: string) => {
    drafts.set(id, text)
    setBodyState(text)
  }
  const [drop, setDrop] = useState<Set<string>>(new Set())
  const [viewed, setViewed] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const diff = useApi<Diff>(fetched?.push ? `/v1/proposals/${enc(id)}/diff` : null, [fetched?.push?.head])
  const files = useMemo(() => diff.data?.files ?? [], [diff.data])
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const head = fetched?.push?.head ?? ''
  const setViewedPaths = (paths: string[], on: boolean) => {
    setViewed(v => (on ? new Set([...v, ...paths]) : new Set([...v].filter(x => !paths.includes(x)))))
    void call('PUT', `/v1/proposals/${enc(id)}/viewed`, { ...(paths.length === 1 ? { path: paths[0] } : { paths }), viewed: on }).then(r => {
      const m = messageOf(r)
      if (!m.isOk) say({ isOk: false, message: `${paths.length === 1 ? splitPath(paths[0])[1] : 'The files'} ${paths.length === 1 ? 'is' : 'are'} ${on ? 'viewed' : 'unticked'} here only: ${m.message}` })
    })
  }
  const source = useMemo<DiffSource>(() => ({ key: `${id}:${head}:${diff.data?.from ?? ''}`, url: (path, full) => `/v1/proposals/${enc(id)}/diff?path=${encodeURIComponent(path)}${full ? '&full=true' : ''}`, deps: [head] }), [id, head, diff.data?.from])
  const [setDiffBar, barH] = useBarHeight()
  const v = useChangesViewer({ files, source, isViewed: f => viewed.has(f.path), setViewed: setViewedPaths, marks: { of: `/v1/proposals/${enc(id)}`, reload: diff.reload }, scroller, review: diff.data?.review, isActive: true, barH })
  useEffect(() => {
    if (fetched && body === null) setBodyState(fetched.body ?? '')
  }, [fetched])
  const readAgain = useRef(() => {})
  readAgain.current = () => {
    reload()
    diff.reload()
  }
  useEffect(() => {
    const onFocus = () => readAgain.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  useEffect(() => {
    const m = marks.get(id)
    const kept = m && m.head === head ? m : null
    setViewed(kept?.viewed ?? new Set())
  }, [head])
  useEffect(() => {
    if (head) marks.set(id, { head, viewed })
  }, [viewed])
  const synced = useRef('')
  useEffect(() => {
    if (!diff.data || diff.data.to !== head || synced.current === head) return
    synced.current = head
    const kept = diff.data.files.filter(f => f.viewed).map(f => f.path)
    setViewed(v => new Set([...v, ...kept]))
  }, [diff.data, head])
  useEffect(() => {
    setDrop(new Set())
  }, [fetched?.status])
  if (error) return <Empty>{error}</Empty>
  if (!fetched) return <Empty>Reading the proposal…</Empty>
  const now = list.find(x => x.id === id)
  const p = now ? { ...fetched, isRunning: now.isRunning, status: now.status } : fetched
  const i = list.findIndex(x => x.id === id)
  const agent = snapshot?.agents.find(a => a.id === p.agentId)
  const allViewed = !p.push || (!!diff.data && !diff.error && files.every(f => viewed.has(f.path)))
  const canApprove = allViewed || !mustView
  const failed = p.status === 'failed'
  const sending = useRef(false)
  const settle = async (send: () => Promise<{ isOk: boolean }>) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    try {
      if ((await send()).isOk) next()
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  const approve = async (always: boolean) => {
    if (always && !(await ask(`Approve this and every ${p.kind} like it from now on?${p.alwaysPlaces.length ? ` This sets ${p.alwaysPlaces.join(' and ')} to automatically.` : ''}`, 'Approve always'))) return
    await settle(() => act('POST', `/v1/proposals/${enc(id)}/approve`, { ...(p.isEditable && body !== null && body !== p.body ? { body } : {}), ...(drop.size && p.status === 'pending' ? { drop: [...drop] } : {}), always }))
  }
  const decide = (method: string, path: string) => settle(() => act(method, path))
  const next = () => {
    drafts.delete(id)
    marks.delete(id)
    if (!isShown(id)) return
    const after = list[i + 1] ?? list[i - 1]
    step(after && after.id !== id ? after.id : undefined)
  }
  const work = now?.work ?? p.work
  const item = groupWork(list, nameOrder).flatMap(g => g.items).find(x => x.rows.some(r => r.id === id))
  const named = item?.work ?? work
  const crumb = item?.name ?? ''
  const links: MoreAction[] = [
    ...(agent ? [sessionLink(agent.title, () => void openAgent(agent))] : []),
    ...(p.comment ? [] : proposalLinks(p.pr)),
    ...(p.pr?.forge === 'jira' ? [] : ticketLinks(ticketOf(named.ticket))),
  ]
  const always: MoreAction | undefined = p.canAlways && !p.notice ? { label: 'Approve always', short: 'Approve always', sub: `This and every ${ALWAYS_NAME[p.kind] ?? p.kind} like it`, icon: ICON.approvals, disabled: busy || p.isRunning || !canApprove, onClick: () => void approve(true) } : undefined
  const where = p.pr && p.pr.forge !== 'jira' ? `${forgeOf(p.pr)} ${p.pr.project ?? p.pr.repo ?? ''}`.trim() : (agent?.title ?? '')
  return (
    <section aria-label="Proposal" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <header class="head" style={{ gap: 10, padding: '18px 22px 12px', borderBottom: '1px solid var(--hairline)' }}>
        <span class="glyph-box" style={{ width: 30, height: 30, borderRadius: 'var(--radius-md)', background: failed ? 'var(--danger-fill)' : 'var(--warn-fill)', color: failed ? 'var(--danger)' : 'var(--warn)' }}>
          {failed ? '✗' : (GLYPH[p.kind] ?? '▲')}
        </span>
        <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          {(named.repo || crumb) && (
            <nav aria-label="Where this is" class="ellipsis sub" data-testid="proposal-crumb" style={{ fontSize: 'var(--text-sm)' }}>
              {named.repo && <span style={{ fontWeight: 700, letterSpacing: '.06em' }}>{named.repo.toUpperCase()}</span>}
              {named.repo && crumb && <span aria-hidden="true">{' › '}</span>}
              {crumb && (
                <span title={crumb} style={{ color: 'var(--fg)', fontWeight: 600 }}>
                  {crumb}
                </span>
              )}
            </nav>
          )}
          <h2 style={{ fontSize: 'var(--text-xl)', lineHeight: '22px' }} data-testid="proposal-title">
            {p.title}
          </h2>
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            {[where, p.kind, `proposed ${ago(p.at)} ago`, list.length > 1 ? `${i + 1} of ${list.length}` : ''].filter(Boolean).join(' · ')}
          </span>
        </span>
        <button type="button" class="b b-line" aria-label="Previous proposal" disabled={i <= 0} onClick={() => step(list[i - 1]?.id)}>
          ←
        </button>
        <button type="button" class="b b-line" aria-label="Next proposal" disabled={i >= list.length - 1} onClick={() => step(list[i + 1]?.id)}>
          →
        </button>
      </header>
      <div role="toolbar" aria-label="Actions" class="ap-bar">
        <span class="sub grow">
          {p.push && !diff.data ? (
            <span style={{ color: 'var(--caution)' }}>{diff.error ? `The diff could not be read${mustView ? ', so this can’t be approved' : ''}.` : 'Reading the diff…'}</span>
          ) : p.push && files.length ? (
            <>
              <span style={{ color: allViewed ? 'var(--ok)' : mustView ? 'var(--caution)' : undefined }}>{files.filter(f => viewed.has(f.path)).length} of {files.length} files viewed.</span>{' '}
              {canApprove ? '' : 'Tick them all to unlock.'}
            </>
          ) : (
            ''
          )}
        </span>
        <MoreActions links={links} last={always} />
        {p.notice ? (
          <button type="button" class="b b-fill" disabled={busy} onClick={() => void decide('DELETE', `/v1/proposals/${enc(id)}`)}>
            Dismiss
          </button>
        ) : failed ? (
          <button type="button" class="b b-line" disabled={busy} onClick={() => void decide('DELETE', `/v1/proposals/${enc(id)}`)}>
            Dismiss
          </button>
        ) : (
          <button type="button" class="b b-line" disabled={busy || p.isRunning} onClick={() => void decide('POST', `/v1/proposals/${enc(id)}/reject`)}>
            {p.kind === 'worktree' ? 'Keep' : 'Reject'}
          </button>
        )}
        {!p.notice && (
        <button type="button" class="b b-fill" disabled={busy || p.isRunning || !canApprove || (p.status === 'pending' && p.push !== null && p.push.commits.length > 0 && drop.size === p.push.commits.length)} onClick={() => void approve(false)}>
          {p.isRunning || busy ? 'Running…' : failed ? 'Try again' : (VERB[p.kind] ?? 'Approve')}
        </button>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {p.push && files.length > 0 && <FileTree v={v} />}
        <div ref={setScroller} class="stack" style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: '16px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {failed && <div class="banner">This failed: {p.result?.message ?? 'no reason given'}. Approve tries it again; Dismiss drops it.</div>}
          {p.briefing && (
            <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--panel)', border: '1px solid var(--raised)' }}>
              <span class="lbl">Why it asks</span>
              <div style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{typeof p.briefing === 'string' ? p.briefing : JSON.stringify(p.briefing)}</div>
            </div>
          )}
          {p.thread?.body && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span class="lbl">
                {p.thread.author ? `@${p.thread.author}` : 'The thread'}
                {p.thread.where ? ` · ${p.thread.where}` : ''}
              </span>
              <div class="quote forge-comment" data-testid="thread-body"><ForgeComment body={p.thread.body} /></div>
            </div>
          )}
          {p.comment && <Place comment={p.comment} cwd={agent?.cwd} forge={p.pr?.forge} body={body ?? ''} isEditable={p.isEditable} setBody={setBody} />}
          {p.open && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span class="lbl">{prWord(p.pr?.forge)} into {p.open.base}</span>
              <b data-testid="open-title">{p.open.title}</b>
            </div>
          )}
          {p.body !== null && !p.comment && <ProposalBody isDescription={!!p.open} body={body ?? ''} isEditable={p.isEditable} setBody={setBody} />}
          {p.kind === 'jira' && p.images.length > 0 && <Shots paths={p.images} src={n => `/v1/proposals/${enc(id)}/images/${n}`} label="Screenshots it will attach" />}
          {p.context && <Context text={p.context} pr={p.pr} sha={p.comment?.sha} />}
          {p.notice && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="notice">
              <div class="banner">{p.notice.category === 'released' ? 'The fix is a code change in code already merged or being released, so nothing was committed or pushed.' : 'This isn’t a code problem: something outside the repo needs changing.'} Dismiss it once you have read it.</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span class="lbl">Cause</span>
                <code class="mono" style={{ padding: '8px 10px', borderRadius: 'var(--radius-md)', background: 'var(--sunken)', fontSize: 'var(--text-sm)', lineHeight: '17px', whiteSpace: 'pre-wrap' }}>
                  {p.notice.cause}
                </code>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span class="lbl">Suggested fix</span>
                <div style={{ whiteSpace: 'pre-wrap' }}>{p.notice.fix}</div>
              </div>
            </div>
          )}
          {p.job && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span class="lbl">Job</span>
              <span>
                <b>{p.job.name}</b>
                {p.job.stage ? <span class="sub"> · stage {p.job.stage}</span> : null}
                {p.job.reason ? <span class="sub"> · {p.job.reason}</span> : null}
                {p.job.url ? (
                  <>
                    {' '}
                    <button type="button" class="b b-line" onClick={() => void D().open.url(p.job?.url as string).then(opened)}>
                      Job ↗
                    </button>
                  </>
                ) : null}
              </span>
            </div>
          )}
          {p.push && (
            <>
              <section aria-label="Commits" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <h3 style={{ fontSize: 'var(--text-md)' }}>
                  Commits{' '}
                  {!p.open && (
                    <span class="sub" style={{ fontWeight: 400 }}>
                      · untick one to drop it; the babysitter rebuilds and proposes again
                    </span>
                  )}
                </h3>
                {p.push.commits.map(c => (
                  <label key={c.sha} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 'var(--radius-md)', background: 'var(--panel)', border: '1px solid var(--hairline)' }}>
                    <input type="checkbox" aria-label={`Keep ${c.sha.slice(0, 7)}`} checked={!drop.has(c.sha)} disabled={p.status !== 'pending' || p.open !== null} onChange={e => setDrop(d => ((e.target as HTMLInputElement).checked ? new Set([...d].filter(x => x !== c.sha)) : new Set([...d, c.sha])))} style={{ width: 16, height: 16, accentColor: 'var(--accent)' }} />
                    <span class="mono" style={{ fontSize: 'var(--text-sm)', color: 'var(--caution)' }}>
                      {c.sha.slice(0, 7)}
                    </span>
                    <span class="ellipsis grow">{c.subject}</span>
                    <span class="mono" style={{ fontSize: 'var(--text-xs)' }}>
                      <span style={{ color: 'var(--ok)' }}>+{c.added ?? 0}</span> <span style={{ color: 'var(--danger)' }}>−{c.removed ?? 0}</span>
                    </span>
                  </label>
                ))}
              </section>
              <section ref={v.setBox} aria-label="Diff" style={{ display: 'flex', flexDirection: 'column', gap: 10, '--ap-bar': `${barH}px` }}>
                <div ref={setDiffBar} class="ap-dbar">
                  <DiffTools v={v}>
                    <h3 style={{ fontSize: 'var(--text-md)' }}>Files changed</h3>
                    {diff.error && <span class="sub">{diff.error}</span>}
                  </DiffTools>
                </div>
                <FileList v={v} />
              </section>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

type ContextLine = { old: number | null; new: number | null; kind: ContextLineKind; text: string; at?: boolean }
type Comment = { path: string; line: number; side?: string; sha?: string; url?: string | null; around?: ContextLine[] }

function Place({ comment: c, cwd, forge, body, isEditable, setBody }: { comment: Comment; cwd?: string; forge?: string; body: string; isEditable: boolean; setBody: (text: string) => void }) {
  const lines = c.around ?? []
  const at = lines.findIndex(l => l.at)
  const row = (l: ContextLine, i: number) => (
    <span key={i} class={`ln ${l.kind}`} style={l.at ? { boxShadow: 'inset 3px 0 var(--accent)' } : undefined}>
      <span class="n">{l.old ?? ''}</span>
      <span class="n">{l.new ?? ''}</span>
      <span style={{ width: 14, flexShrink: 0 }}>{l.kind === ContextLineKind.Add ? '+' : l.kind === ContextLineKind.Del ? '−' : ' '}</span>
      <span>{l.text}</span>
    </span>
  )
  return (
    <section aria-label="Where it goes" data-testid="comment-place" style={{ display: 'flex', flexDirection: 'column', borderRadius: 'var(--radius-lg)', border: '1px solid var(--raised)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 8px 8px 12px', background: 'var(--panel)', borderBottom: '1px solid var(--raised)' }}>
        <span class="lbl">Where it goes</span>
        <span class="mono ellipsis grow" style={{ fontSize: 'var(--text-sm)' }}>
          {c.path} · line {c.line}
          {c.side === 'LEFT' ? ' of the old file' : ''}
        </span>
        <button type="button" class="b b-line" disabled={!cwd} title={cwd ? undefined : 'Its session is gone, so there is no checkout to open'} onClick={() => cwd && void D().open.file(`${cwd.replace(/\/+$/, '')}/${c.path}`, c.line).then(opened)}>
          Open file in editor
        </button>
        {c.url && (
          <button type="button" class="b b-line" onClick={() => void D().open.url(c.url as string).then(opened)}>
            Open line in {prWord(forge)} ↗
          </button>
        )}
      </div>
      <div class="diff" style={{ display: 'flex', flexDirection: 'column', padding: '6px 0' }}>
        {lines.slice(0, at + 1).map(row)}
        <div style={{ margin: lines.length ? '6px 12px 8px 102px' : '6px 12px', padding: '10px 12px', borderRadius: 'var(--radius-lg)', border: '1px solid var(--accent)', background: 'var(--bg)', display: 'flex', flexDirection: 'column', gap: 8, fontFamily: 'var(--font-ui)', whiteSpace: 'normal' }}>
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            {lines.length ? `Your comment on line ${c.line}` : `Your comment on line ${c.line} (the diff around it wasn't read)`}
            {isEditable ? ' · edit it before you post' : ''}
          </span>
          <textarea class="textarea" aria-label="Body" rows={4} readOnly={!isEditable} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} />
        </div>
        {lines.slice(at + 1).map((l, i) => row(l, at + 1 + i))}
      </div>
    </section>
  )
}

function Context({ text, pr, sha }: { text: string; pr: Proposal['pr']; sha?: string }) {
  const parts = useMemo(() => pieces(text, (path, start, end) => codeUrl(pr, sha, path, start, end)), [text, pr?.url, sha])
  return (
    <div data-testid="comment-context" style={{ padding: '10px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--panel)', border: '1px solid var(--raised)' }}>
      <span class="lbl">Why</span>
      <div style={{ marginTop: 4, whiteSpace: 'pre-wrap', lineHeight: '20px' }}>
        {parts.map((x, i) =>
          x.url ? (
            <a
              key={i}
              href={x.url}
              class={x.isCode ? 'mono' : undefined}
              title={x.url}
              style={{ color: 'var(--info)', fontSize: x.isCode ? 'var(--text-sm)' : undefined, cursor: 'pointer' }}
              onClick={e => {
                e.preventDefault()
                openLink(x.url as string)
              }}
            >
              {x.text}
            </a>
          ) : x.isCode ? (
            <code key={i} class="mono" style={{ fontSize: 'var(--text-sm)' }}>
              {x.text}
            </code>
          ) : (
            x.text
          ),
        )}
      </div>
    </div>
  )
}
