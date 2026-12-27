import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { isGitLab, prWord } from '../../../../backend/core/pr-label.ts'
import { ContextLineKind, D, type ProposalSummary, Screen, act, ago, ask, call, currentNav, enc, go, messageOf, openAgent, opened, say, useApi, useLive, useSetting } from '../api.ts'
import { type DiffSource, DiffTools, FileList, FileTree, useChangesViewer } from '../changesviewer.tsx'
import { splitPath, useBarHeight } from '../diffview.tsx'
import { useAdjust, useSync } from '../effects.ts'
import type { FileReview, Review } from '../flags.ts'
import { Banner, Check, GlyphBox, Stepper } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Tone, counted } from '../states.ts'
import { Empty, ICON, Icon } from '../ui.tsx'
import { codeUrl, pieces } from '../refs.ts'
import { ProposalBody } from './approval-body.tsx'
import { forgetPasted, type Paste, usePaste } from './approval-paste.tsx'
import { DOING, VERB, drafts, lookOfApproval, maySkipShots, shotsLabel, takesPaste } from './approval-look.ts'
import { type Commit, CommitRow, DetailHead, Thread } from './approval-parts.tsx'
import { Files } from './files.tsx'
import { Shots } from './shots.tsx'
import { groupWork, orderOf } from '../worknames.ts'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { openLink, proposalLinks, sessionLink, ticketLinks, useTicketOf } from './worklinks.ts'

type Proposal = ProposalSummary & {
  pr: { url?: string; repo?: string; project?: string; forge?: string; number?: string | number; ref?: string; isPipeline?: boolean } | null
  body: string | null
  bodyWas: string | null
  briefing: string | null
  thread: { author?: string; body?: string; where?: string; url?: string } | null
  comment: Comment | null
  context: string | null
  alwaysPlaces: string[]
  push: { local?: string; branch: string; remote?: string; worktree?: string; lease: string; head: string; commits: Commit[]; removes: Commit[] } | null
  open: { title: string; base: string; from: string } | null
  job: { name?: string; stage?: string; reason?: string; url?: string } | null
  notice: { category: string; cause: string; fix: string } | null
  onto: string | null
  images: string[]
  files: string[]
  isShownOnly: boolean
  isSkippingImages: boolean
  noShots: string | null
}
type DiffFile = { path: string; old?: string; status: string; add?: number; del?: number; binary?: boolean; viewed?: boolean; review?: FileReview }
type Diff = { from: string; to: string; files: DiffFile[]; diff: string; isCut: boolean; review?: Review }

const forgeOf = (pr: { forge?: string }) => (pr.forge ? (isGitLab(pr.forge) ? 'GitLab' : 'GitHub') : '')

const ALWAYS_NAME: Record<string, string> = { open: 'new PR', manual: 'manual job', move: 'branch move', jira: 'Jira comment', follow: 'watch after a merge' }

const marks = new Map<string, { head: string; viewed: Set<string> }>()

const Settling = { Approve: 'approve', Decide: 'decide' } as const
type Settling = (typeof Settling)[keyof typeof Settling]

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
  const bodyNow = useRef('')
  bodyNow.current = body ?? ''
  const pasting = usePaste(id, () => drafts.get(id) ?? bodyNow.current, setBody)
  const [drop, setDrop] = useState<Set<string>>(new Set())
  const [skipping, setSkipping] = useState<boolean | null>(null)
  const [viewed, setViewed] = useState<Set<string>>(new Set())
  const [settling, setSettling] = useState<Settling | null>(null)
  const sending = useRef(false)
  const diff = useApi<Diff>(fetched?.push ? `/v1/proposals/${enc(id)}/diff` : null, [fetched?.push?.head])
  const files = useMemo(() => diff.data?.files ?? [], [diff.data])
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const head = fetched?.push?.head ?? ''
  useAdjust(() => {
    if (fetched && body === null) setBodyState(fetched.body ?? '')
  }, [fetched])
  useAdjust(() => {
    const m = marks.get(id)
    const kept = m && m.head === head ? m : null
    setViewed(kept?.viewed ?? new Set())
  }, [head])
  const synced = useRef('')
  useAdjust(() => {
    if (!diff.data || diff.data.to !== head || synced.current === head) return
    synced.current = head
    const kept = diff.data.files.filter(f => f.viewed).map(f => f.path)
    setViewed(v => new Set([...v, ...kept]))
  }, [diff.data, head])
  useAdjust(() => setDrop(new Set()), [fetched?.status])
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
  const readAgain = useRef(() => {})
  readAgain.current = () => {
    reload()
    diff.reload()
  }
  useSync(() => {
    const onFocus = () => readAgain.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  useEffect(() => {
    if (head) marks.set(id, { head, viewed })
  }, [viewed])
  if (error) return <ReadError what="the proposal" why={error} />
  if (!fetched) return <Empty>Reading the proposal…</Empty>
  const now = list.find(x => x.id === id)
  const p = now ? { ...fetched, isRunning: now.isRunning, status: now.status } : fetched
  const i = list.findIndex(x => x.id === id)
  const agent = snapshot?.agents.find(a => a.id === p.agentId)
  const isSkipping = maySkipShots(p) && (skipping ?? p.isSkippingImages)
  const allViewed = !p.push || (!!diff.data && !diff.error && files.every(f => viewed.has(f.path)))
  const canApprove = allViewed || !mustView
  const failed = p.status === 'failed'
  const busy = settling !== null
  const settle = async (as: Settling, send: () => Promise<{ isOk: boolean }>) => {
    if (sending.current) return
    sending.current = true
    setSettling(as)
    try {
      if ((await send()).isOk) next()
    } finally {
      sending.current = false
      setSettling(null)
    }
  }
  const approve = async (always: boolean) => {
    if (always && !(await ask(`Approve this and every ${p.kind} like it from now on?${p.alwaysPlaces.length ? ` This sets ${p.alwaysPlaces.join(' and ')} to automatically.` : ''}`, 'Approve always'))) return
    await settle(Settling.Approve, () => act('POST', `/v1/proposals/${enc(id)}/approve`, { ...(p.isEditable && body !== null && body !== p.body ? { body } : {}), ...(pasting.paths.length && takesPaste(p) ? { images: pasting.paths } : {}), ...(drop.size && p.status === 'pending' ? { drop: [...drop] } : {}), ...(maySkipShots(p) ? { skipImages: isSkipping } : {}), always }))
  }
  const decide = (method: string, path: string) => settle(Settling.Decide, () => act(method, path))
  const next = () => {
    drafts.delete(id)
    forgetPasted(id)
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
    <section aria-label="Proposal" class="ap-detail">
      <DetailHead box={<GlyphBox look={lookOfApproval(p)} isBig />} repo={named.repo} name={crumb} title={p.title} testId="proposal-title" sub={[where, p.kind, `proposed ${ago(p.at)} ago`]}>
        <Stepper
          prev={{ label: 'Previous proposal', disabled: i <= 0, onClick: () => step(list[i - 1]?.id) }}
          next={{ label: 'Next proposal', disabled: i >= list.length - 1, onClick: () => step(list[i + 1]?.id) }}
          {...(list.length > 1 ? { at: i + 1, of: list.length } : {})}
        />
      </DetailHead>
      <div role="toolbar" aria-label="Actions" class="ap-bar">
        <span class="sub grow">
          {p.push && diff.error && !diff.data ? (
            <span class="in-tone" data-tone={Tone.Danger}>
              Couldn’t read the diff{mustView ? ', so this can’t be approved' : ''}.
            </span>
          ) : p.push && !diff.data ? (
            'Reading the diff…'
          ) : p.push && files.length ? (
            <>
              <span class="in-tone" data-tone={allViewed ? Tone.Ok : mustView ? Tone.Warn : Tone.Quiet}>
                {files.filter(f => viewed.has(f.path)).length} of {files.length} files viewed.
              </span>{' '}
              {canApprove ? '' : 'Tick them all to unlock.'}
            </>
          ) : (
            ''
          )}
        </span>
        <MoreActions links={links} last={always} />
        {p.notice ? (
          <button type="button" class="b b-fill" disabled={busy} onClick={() => void decide('DELETE', `/v1/proposals/${enc(id)}`)}>
            {busy ? 'Dismissing…' : 'Dismiss'}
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
            {p.isRunning || settling === Settling.Approve ? (DOING[p.kind] ?? 'Approving…') : failed ? 'Try again' : (VERB[p.kind] ?? 'Approve')}
          </button>
        )}
      </div>
      <div class="ap-panes">
        {p.push && files.length > 0 && <FileTree v={v} />}
        <div ref={setScroller} class="stack ap-body">
          {failed && <Banner tone={Tone.Danger}>This failed: {(p.result?.message ?? 'no reason given').replace(/\.$/, '')}. “Try again” runs it again, “Dismiss” removes it.</Banner>}
          {p.briefing && (
            <div class="panel">
              <span class="lbl">Why it asks</span>
              <div class="ap-prose">{typeof p.briefing === 'string' ? p.briefing : JSON.stringify(p.briefing)}</div>
            </div>
          )}
          {p.thread?.body && <Thread thread={p.thread} testId="thread-body" />}
          {p.comment && <Place comment={p.comment} cwd={agent?.cwd} forge={p.pr?.forge} body={body ?? ''} isEditable={p.isEditable} setBody={setBody} paste={takesPaste(p) ? pasting.paste : undefined} />}
          {p.open && (
            <div class="ap-part">
              <span class="lbl">{prWord(p.pr?.forge)} into {p.open.base}</span>
              <b data-testid="open-title">{p.open.title}</b>
            </div>
          )}
          {p.body !== null && !p.comment && <ProposalBody isDescription={!!p.push} was={p.bodyWas} body={body ?? ''} isEditable={p.isEditable} setBody={setBody} paste={takesPaste(p) ? pasting.paste : undefined} />}
          {p.images.length > 0 && <Shots paths={p.images} src={n => `/v1/proposals/${enc(id)}/images/${n}`} label={shotsLabel(p, isSkipping)} />}
          {maySkipShots(p) && (
            <Check on={!isSkipping} disabled={busy || p.isRunning} onChange={on => setSkipping(!on)}>
              Post them on the {prWord(p.pr?.forge)}
            </Check>
          )}
          {p.files.length > 0 && <Files paths={p.files} src={n => `/v1/proposals/${enc(id)}/files/${n}`} />}
          {p.noShots && (
            <div class="ap-part">
              <span class="lbl">No screenshots</span>
              <div class="ap-prose">{p.noShots}</div>
            </div>
          )}
          {p.context && <Context text={p.context} pr={p.pr} sha={p.comment?.sha} />}
          {p.notice && (
            <div class="ap-notice" data-testid="notice">
              <Banner tone={Tone.Warn}>{p.notice.category === 'released' ? 'The fix is a code change in code already merged or being released, so nothing was committed or pushed.' : 'This isn’t a code problem: something outside the repo needs changing.'} Dismiss it once you have read it.</Banner>
              <div class="ap-part">
                <span class="lbl">Cause</span>
                <div class="quote ap-prose">{p.notice.cause}</div>
              </div>
              <div class="ap-part">
                <span class="lbl">Suggested fix</span>
                <div class="ap-prose">{p.notice.fix}</div>
              </div>
            </div>
          )}
          {p.kind === 'move' && p.onto && (
            <div class="ap-part">
              <span class="lbl">What happens</span>
              <span>
                Its session moves the branch’s commits onto <span class="mono ap-sha">{p.onto.slice(0, 7)}</span>, the newest commit of {p.pr?.ref ?? `the ${prWord(p.pr?.forge)}`}. Nothing is pushed until you approve the push it proposes next.
              </span>
            </div>
          )}
          {p.job && (
            <div class="ap-part">
              <span class="lbl">Job</span>
              <span>
                <b>{p.job.name}</b>
                {p.job.stage ? <span class="sub"> · stage {p.job.stage}</span> : null}
                {p.job.reason ? <span class="sub"> · {p.job.reason}</span> : null}
                {p.job.url ? (
                  <>
                    {' '}
                    <button type="button" class="b b-line" onClick={() => void D().open.url(p.job?.url as string).then(opened)}>
                      Job <Icon d={ICON.external} size={12} width={2.2} />
                    </button>
                  </>
                ) : null}
              </span>
            </div>
          )}
          {p.push && (p.push.commits.length > 0 || p.push.removes.length > 0 || files.length > 0 || diff.error) && (
            <>
              {p.push.removes.length > 0 && (
                <section aria-label="Commits it removes" class="ap-part">
                  <Banner tone={Tone.Danger} role="alert">
                    This push takes {counted(p.push.removes.length, 'commit')} off {p.push.branch}.
                  </Banner>
                  {p.push.removes.map(c => (
                    <CommitRow key={c.sha} c={c} isRemoved />
                  ))}
                </section>
              )}
              <section aria-label="Commits" class="ap-part">
                <h3 class="sect">
                  Commits {!p.open && <span class="sub">· untick one to drop it; the monitor rebuilds and proposes again</span>}
                </h3>
                {p.push.commits.map(c => (
                  <CommitRow
                    key={c.sha}
                    c={c}
                    keep={{ on: !drop.has(c.sha), disabled: p.status !== 'pending' || p.open !== null, onChange: on => setDrop(d => (on ? new Set([...d].filter(x => x !== c.sha)) : new Set([...d, c.sha]))) }}
                  />
                ))}
              </section>
              <section ref={v.setBox} aria-label="Diff" class="ap-diff" style={{ '--ap-bar': `${barH}px` }}>
                <div ref={setDiffBar} class="ap-dbar">
                  <DiffTools v={v}>
                    <h3 class="sect">Files changed</h3>
                  </DiffTools>
                </div>
                {diff.error && <Banner tone={Tone.Danger}>Couldn’t read the diff: {diff.error}</Banner>}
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

function Place({ comment: c, cwd, forge, body, isEditable, setBody, paste }: { comment: Comment; cwd?: string; forge?: string; body: string; isEditable: boolean; setBody: (text: string) => void; paste?: Paste }) {
  const lines = c.around ?? []
  const at = lines.findIndex(l => l.at)
  const row = (l: ContextLine, i: number) => (
    <span key={i} class={`cd-line${l.kind ? ` cd-${l.kind}` : ''}${l.at ? ' cd-cur' : ''}`}>
      <span class="cd-n">{l.old ?? ''}</span>
      <span class="cd-n">{l.new ?? ''}</span>
      <span class="cd-sign">{l.kind === ContextLineKind.Add ? '+' : l.kind === ContextLineKind.Del ? '−' : ' '}</span>
      <span class="cd-t">{l.text}</span>
    </span>
  )
  return (
    <section aria-label="Where it goes" data-testid="comment-place" class="ap-place">
      <header>
        <span class="lbl">Where it goes</span>
        <span class="mono ellipsis grow">
          {c.path} · line {c.line}
          {c.side === 'LEFT' ? ' of the old file' : ''}
        </span>
        <button type="button" class="b b-line" disabled={!cwd} title={cwd ? undefined : 'Its session is gone, so there is no checkout to open'} onClick={() => cwd && void D().open.file(`${cwd.replace(/\/+$/, '')}/${c.path}`, c.line).then(opened)}>
          Open file in editor
        </button>
        {c.url && (
          <button type="button" class="b b-line" onClick={() => void D().open.url(c.url as string).then(opened)}>
            Open line in {prWord(forge)} <Icon d={ICON.external} size={12} width={2.2} />
          </button>
        )}
      </header>
      <div class="ap-around">
        {lines.slice(0, at + 1).map(row)}
        <div class={`ap-comment${lines.length ? ' inset' : ''}`}>
          <span class="sub">
            {lines.length ? `Your comment on line ${c.line}` : `Your comment on line ${c.line} (the diff around it wasn’t read)`}
            {isEditable ? ' · edit it before you post' : ''}
          </span>
          <textarea class="textarea" aria-label="Body" rows={4} readOnly={!isEditable} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} onPaste={paste?.onPaste} />
          {paste?.view}
        </div>
        {lines.slice(at + 1).map((l, i) => row(l, at + 1 + i))}
      </div>
    </section>
  )
}

function Context({ text, pr, sha }: { text: string; pr: Proposal['pr']; sha?: string }) {
  const parts = useMemo(() => pieces(text, (path, start, end) => codeUrl(pr, sha, path, start, end)), [text, pr?.url, sha])
  return (
    <div data-testid="comment-context" class="panel">
      <span class="lbl">Why</span>
      <div class="ap-prose">
        {parts.map((x, i) =>
          x.url ? (
            <a
              key={i}
              href={x.url}
              class={`text-link${x.isCode ? ' mono' : ''}`}
              title={x.url}
              onClick={e => {
                e.preventDefault()
                openLink(x.url as string)
              }}
            >
              {x.text}
            </a>
          ) : x.isCode ? (
            <code key={i} class="mono">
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
