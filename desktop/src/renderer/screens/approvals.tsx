// Approvals: what agents propose to do under your name, read in full
// before it runs. A push's files must all be ticked Viewed first: each once
// it has been on screen to its end, or every one at once with All viewed.

import { createPortal } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { D, type ProposalSummary, act, ago, ask, call, currentNav, enc, go, messageOf, openAgent, opened, say, useApi, useLive, usePinned } from '../api.ts'
import { inlineRows, parseHunks, splitRows } from '../diffrows.ts'
import { AllViewed, DiffRows, DirRow, FileRow, type Layout, LayoutSeg, SPLIT_MIN, saveLayout, savedLayout, splitPath, statusOf, treeOf, useColours } from '../diffview.tsx'
import { Empty, ICON, Icon, Scrim, autoFocus } from '../ui.tsx'
import { codeUrl, pieces } from '../refs.ts'

type Commit = { sha: string; subject?: string; added?: number; removed?: number }
type Proposal = ProposalSummary & {
  pr: { url?: string; repo?: string; project?: string; forge?: string; number?: string | number; ref?: string; isPipeline?: boolean } | null
  body: string | null
  briefing: string | null
  thread: { author?: string; body?: string; where?: string; url?: string } | null
  // url: its line in the PR's diff on the web; around: the diff lines
  // around it, when they could be read as it was proposed.
  comment: Comment | null
  // A comment's reason, for you alone: never posted.
  context: string | null
  alwaysSetting: string | null
  push: { local?: string; branch: string; remote?: string; command?: string; worktree?: string; lease: string; head: string; commits: Commit[] } | null
  // A new PR or MR: its push is in `push`, from where the branch left `base`.
  open: { title: string; base: string; from: string } | null
  job: { name?: string; stage?: string; reason?: string; url?: string } | null
  // A notice's: nothing runs, you read it and dismiss it.
  notice: { category: string; cause: string; fix: string } | null
  onto: string | null
  // A Jira comment's screenshots: dominusd's copies, in the order they're attached.
  images: string[]
}
// viewed: marked Viewed in the proposing agent's Changes tab, or here, as
// the file is at the push's head (dominusd keeps the marks).
type DiffFile = { path: string; old?: string; status: string; add?: number; del?: number; binary?: boolean; viewed?: boolean }
type Diff = { from: string; to: string; files: DiffFile[]; diff: string; isCut: boolean }

const GLYPH: Record<string, string> = { push: '↑', open: '↑', reply: '↩', comment: '✎', general: '✎', jira: '✎', retry: '↻', manual: '▶', deploy: '▶', move: '⇢', notice: '!' }
const VERB: Record<string, string> = { push: 'Push', open: 'Push and open', reply: 'Post', comment: 'Post', general: 'Post', jira: 'Post', retry: 'Retry', manual: 'Run', deploy: 'Deploy', move: 'Move' }

const groupOf = (p: Proposal | ProposalSummary, agentTitle: string): string => {
  const pr = 'pr' in p ? p.pr : null
  if (pr?.repo || pr?.project) return `${pr.repo ?? pr.project} ${prRef(pr)}`.trim().toUpperCase()
  return agentTitle.toUpperCase() || 'OTHER'
}

export function Approvals() {
  const { snapshot } = useLive()
  const list = snapshot?.proposals ?? []
  // Approved here or elsewhere and handed back: a babysitter moving its
  // commits. Shown so they don't just vanish.
  const handed = snapshot?.handed ?? []
  // What agents and watchers left for you to read (a pipeline that ended, a
  // manual job waiting): the tray lists them under Needs you too, so both
  // show the same, and dismissing one here takes it off the tray.
  const notes = snapshot?.notes ?? []
  const chosen = usePinned(list, 'id')
  const title = (p: ProposalSummary) => snapshot?.agents.find(a => a.id === p.agentId)?.title ?? ''
  const groups = new Map<string, ProposalSummary[]>()
  for (const p of list) {
    const g = groupOf(p, title(p))
    groups.set(g, [...(groups.get(g) ?? []), p])
  }
  return (
    <div class="page">
      <aside class="side" aria-label="Waiting for you" style={{ width: 300, padding: '18px 12px' }}>
        <h1 style={{ margin: '0 6px 4px' }}>Approvals</h1>
        <span class="sub" style={{ margin: '0 6px', fontSize: 12 }}>
          Nothing runs under your name until you approve it here or in the tray.
        </span>
        {[...groups].map(([g, rows]) => (
          <div key={g} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span class="sub" style={{ padding: '8px 8px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
              {g}
            </span>
            {rows.map(p => {
              const on = p.id === chosen?.id
              const bad = p.status === 'failed'
              // Ticket or branch and what it does first, so the cut-off end
              // is the detail; the PR's number leads the second line.
              const h = p.headline
              const top = h ? `${h.subject} · ${h.action}` : p.title
              const sub = h ? [h.ref, h.detail].filter(Boolean).join(' · ') || p.kind : p.kind
              return (
                <button type="button" key={p.id} class={`link row ${on ? 'sel' : ''}`} data-proposal={p.id} aria-current={on ? 'page' : undefined} onClick={() => go({ screen: 'approvals', id: p.id })} style={{ display: 'flex', gap: 10, padding: 8, borderRadius: 8 }}>
                  <span class="glyph-box" style={{ background: bad ? 'rgba(242, 100, 126, 0.14)' : 'rgba(255, 160, 77, 0.14)', color: bad ? 'var(--red)' : 'var(--peach)' }}>
                    {bad ? '✗' : (GLYPH[p.kind] ?? '▲')}
                  </span>
                  <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <span class="ellipsis" style={{ fontWeight: 600 }} title={p.title}>
                      {top}
                    </span>
                    <span class="ellipsis sub" style={{ fontSize: 11.5 }}>
                      {bad ? (p.result?.message ?? 'failed') : p.isRunning ? 'running…' : sub}
                    </span>
                  </span>
                  <span class="sub" style={{ fontSize: 11 }}>
                    {ago(p.at)}
                  </span>
                </button>
              )
            })}
          </div>
        ))}
        {notes.length > 0 && (
          <div data-testid="notes" style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: list.length ? 12 : 0 }}>
            <span class="sub" style={{ padding: '8px 8px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
              NOTES FROM YOUR AGENTS
            </span>
            {notes.map(n => {
              const agent = snapshot?.agents.find(a => a.id === n.agentId)
              const drop = () => act('DELETE', `/v1/notes/${enc(n.file)}`)
              return (
                <div key={n.file} data-note={n.file} style={{ display: 'flex', gap: 10, padding: 8, borderRadius: 8, alignItems: 'center' }}>
                  <span class="glyph-box" style={{ background: 'rgba(255, 160, 77, 0.14)', color: 'var(--peach)' }}>
                    ▲
                  </span>
                  <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <span class="ellipsis" style={{ fontWeight: 600 }} title={n.message}>
                      {n.message}
                    </span>
                    <span class="ellipsis sub" style={{ fontSize: 11.5 }} title={n.title}>
                      {[n.title, agent?.title].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span class="sub" style={{ fontSize: 11 }}>
                    {ago(n.at)}
                  </span>
                  {agent && (
                    // As the tray's Go: once you're there, it's read.
                    <button type="button" class="link sub" style={{ fontSize: 11 }} onClick={() =>
                        void openAgent(agent).then(opened => {
                          if (opened) void drop()
                        })
                      }>
                      Go
                    </button>
                  )}
                  <button type="button" class="link sub" style={{ fontSize: 11 }} onClick={() => void drop()}>
                    Dismiss
                  </button>
                </div>
              )
            })}
          </div>
        )}
        {!list.length && !notes.length && <Empty>Nothing is waiting for you.</Empty>}
        {handed.length > 0 && (
          <div data-testid="handed" style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 12 }}>
            <span class="sub" style={{ padding: '8px 8px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
              HANDED BACK · ITS SESSION DOES IT NOW
            </span>
            {handed.map(p => {
              const agent = snapshot?.agents.find(a => a.id === p.agentId)
              return (
                <div key={p.id} data-handed={p.id} style={{ display: 'flex', gap: 10, padding: 8, borderRadius: 8, alignItems: 'center' }}>
                  <span class="glyph-box" style={{ background: 'rgba(137, 180, 250, 0.14)', color: 'var(--blue)' }}>
                    ↩
                  </span>
                  <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <span class="ellipsis" style={{ fontWeight: 600 }}>
                      {p.title}
                    </span>
                    <span class="ellipsis sub" style={{ fontSize: 11.5 }} title={p.result?.message}>
                      {p.result?.message || 'approved, waiting on its session'}
                    </span>
                  </span>
                  {agent ? (
                    <button type="button" class="link sub" style={{ fontSize: 11 }} onClick={() => openAgent(agent)}>
                      Go
                    </button>
                  ) : (
                    // Its session is gone: nothing will take it, so it can only
                    // be cleared.
                    <button type="button" class="link sub" style={{ fontSize: 11 }} onClick={() => void act('DELETE', `/v1/proposals/${enc(p.id)}`)}>
                      Dismiss
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </aside>
      {chosen ? (
        <Detail key={chosen.id} id={chosen.id} list={list} />
      ) : chosen === undefined && list.length ? (
        <Empty>That one was settled or dismissed. Pick another on the left.</Empty>
      ) : (
        <Empty>When an agent proposes a push, a reply or a job, it waits here.</Empty>
      )}
    </div>
  )
}

// A proposal's PR as the rest of the app writes it: "gl", "!128". Babysitters
// write forge as github or gitlab and the ref with its sign; older ones a bare
// number.
type PrRef = { forge?: string; ref?: string; number?: string | number }
const isGitlab = (pr: PrRef) => pr.forge === 'gl' || pr.forge === 'gitlab'
const forgeOf = (pr: PrRef) => (pr.forge ? (isGitlab(pr) ? 'gl' : 'gh') : '')
const prRef = (pr: PrRef) => pr.ref ?? (pr.number != null && pr.number !== '' ? `${isGitlab(pr) ? '!' : '#'}${pr.number}` : '')

// Edited reply bodies by proposal, so looking at another proposal and coming
// back keeps what was typed. Dropped once the proposal is approved or turned down.
const drafts = new Map<string, string>()
// A push's files seen (on screen to their end) and ticked Viewed, by
// proposal, for the head they were read at: looking at another proposal and
// coming back keeps them, a new head starts over.
const marks = new Map<string, { head: string; seen: Set<string>; viewed: Set<string> }>()

function Detail({ id, list }: { id: string; list: ProposalSummary[] }) {
  const { snapshot } = useLive()
  const { data: fetched, error, reload } = useApi<Proposal>(`/v1/proposals/${enc(id)}`)
  const [body, setBodyState] = useState<string | null>(drafts.get(id) ?? null)
  const setBody = (text: string) => {
    drafts.set(id, text)
    setBodyState(text)
  }
  const [drop, setDrop] = useState<Set<string>>(new Set())
  const [seen, setSeen] = useState<Set<string>>(new Set())
  const [viewed, setViewed] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  // The list of files. Each file's diff is asked for on its own (?path=)
  // as it nears the screen: the whole diff is cut at 1 MB, and a file past
  // the cut would read as having no changes, and count as seen.
  const diff = useApi<Diff>(fetched?.push ? `/v1/proposals/${enc(id)}/diff` : null, [fetched?.push?.head])
  const files = diff.data?.files ?? []
  const tree = useMemo(() => treeOf(files), [diff.data])
  const order = tree.flatMap(r => ('file' in r ? [r.file] : []))
  // Files folded shut, by hand or by ticking Viewed. One shut before its end
  // was on screen isn't seen.
  const [shut, setShut] = useState<Set<string>>(new Set())
  const [layout, setLayoutState] = useState<Layout>(savedLayout)
  const setLayout = (l: Layout) => {
    saveLayout(l)
    setLayoutState(l)
  }
  // The scroller the files sit in: what their observers watch.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [diffBox, setDiffBox] = useState<HTMLElement | null>(null)
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    if (!diffBox) return
    const ro = new ResizeObserver(() => setNarrow(diffBox.clientWidth > 0 && diffBox.clientWidth < SPLIT_MIN))
    ro.observe(diffBox)
    return () => ro.disconnect()
  }, [diffBox])
  // The file at the top of the scroller, lit in the tree.
  const [atTop, setAtTop] = useState<string | null>(null)
  const frame = useRef(0)
  const onScroll = () => {
    if (frame.current || !scroller) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      const top = scroller.getBoundingClientRect().top
      let at: string | null = null
      for (const el of scroller.querySelectorAll<HTMLElement>('[data-diff-file]')) {
        if (el.getBoundingClientRect().top - top > 40) break
        at = el.dataset.diffFile ?? null
      }
      setAtTop(at)
    })
  }
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  const jump = (path: string) => {
    setShut(s => new Set([...s].filter(x => x !== path)))
    requestAnimationFrame(() => scroller?.querySelector(`[data-diff-file="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'start' }))
  }
  useEffect(() => {
    if (fetched && body === null) setBodyState(fetched.body ?? '')
  }, [fetched])
  // An open's commits are read against its base as it is now: back in the
  // window after pushing the base from a terminal, they're read again.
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
  // A new head is a new diff: what was seen of the old one doesn't count.
  const head = fetched?.push?.head ?? ''
  useEffect(() => {
    const m = marks.get(id)
    const kept = m && m.head === head ? m : null
    setSeen(kept?.seen ?? new Set())
    setViewed(kept?.viewed ?? new Set())
    setShut(new Set(kept?.viewed ?? []))
  }, [head])
  useEffect(() => {
    if (head) marks.set(id, { head, seen, viewed })
  }, [seen, viewed])
  // The marks dominusd keeps, once a head: ticked and folded. Read again
  // later, they'd fold back a file opened since. The list for the old head
  // stays up while the new one loads, so it's taken only once it's this head's.
  const synced = useRef('')
  useEffect(() => {
    if (!diff.data || diff.data.to !== head || synced.current === head) return
    synced.current = head
    const kept = diff.data.files.filter(f => f.viewed).map(f => f.path)
    setViewed(v => new Set([...v, ...kept]))
    setShut(s => new Set([...s, ...kept]))
  }, [diff.data, head])
  // Viewed folds the file, as in Changes and on GitHub. Folded while its
  // header was stuck at the top, the file goes back to where it starts, so
  // the next one is in view rather than wherever the shorter page lands.
  const markViewed = (path: string, on: boolean) => {
    setViewed(v => (on ? new Set([...v, path]) : new Set([...v].filter(x => x !== path))))
    setShut(s => (on ? new Set([...s, path]) : new Set([...s].filter(x => x !== path))))
    // Kept with the agent's Changes marks. Not kept, it still counts here.
    void call('PUT', `/v1/proposals/${enc(id)}/viewed`, { path, viewed: on }).then(r => {
      const m = messageOf(r)
      if (!m.isOk) say({ isOk: false, message: `${splitPath(path)[1]} is ${on ? 'viewed' : 'unticked'} here only: ${m.message}` })
    })
    if (!on || !scroller) return
    requestAnimationFrame(() => {
      const el = scroller.querySelector(`[data-diff-file="${CSS.escape(path)}"]`)
      if (el && el.getBoundingClientRect().top < scroller.getBoundingClientRect().top) el.scrollIntoView({ block: 'start' })
    })
  }
  // All viewed ticks every file at once, scrolled through or not, and folds
  // them all; unticked, they all open again. One request for them all.
  const markAllViewed = (on: boolean) => {
    const paths = files.filter(f => viewed.has(f.path) !== on).map(f => f.path)
    if (!paths.length) return
    const change = (s: Set<string>) => (on ? new Set([...s, ...paths]) : new Set([...s].filter(x => !paths.includes(x))))
    setViewed(change)
    setShut(change)
    void call('PUT', `/v1/proposals/${enc(id)}/viewed`, { paths, viewed: on }).then(r => {
      const m = messageOf(r)
      if (!m.isOk) say({ isOk: false, message: `The files are ${on ? 'viewed' : 'unticked'} here only: ${m.message}` })
    })
  }
  // Only a pending push drops commits: Approve on a failed one tries it
  // again, so what was unticked before it failed goes.
  useEffect(() => {
    setDrop(new Set())
  }, [fetched?.status])
  if (error) return <Empty>{error}</Empty>
  if (!fetched) return <Empty>Reading the proposal…</Empty>
  // Running and status as the snapshot has them now: a killed approval stops
  // counting as running there (its process is gone) without the file
  // changing, which is all that would fetch this again.
  const now = list.find(x => x.id === id)
  const p = now ? { ...fetched, isRunning: now.isRunning, status: now.status } : fetched
  const i = list.findIndex(x => x.id === id)
  const agent = snapshot?.agents.find(a => a.id === p.agentId)
  // A push unlocks once its diff has loaded and every file of it is ticked
  // Viewed, which a file can be once it's been on screen to its end, or
  // with All viewed. While the diff loads, or when it can't, nothing has
  // been viewed.
  const allViewed = !p.push || (!!diff.data && !diff.error && files.every(f => viewed.has(f.path)))
  const failed = p.status === 'failed'
  // One request at a time, however fast the clicks: state alone lets a
  // second through before it re-renders.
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
    if (always && !(await ask(`Approve this and every ${p.kind} like it from now on?${p.alwaysSetting ? ` (Settings: ${p.alwaysSetting})` : ''}`, 'Approve always'))) return
    await settle(() => act('POST', `/v1/proposals/${enc(id)}/approve`, { ...(p.isEditable && body !== null && body !== p.body ? { body } : {}), ...(drop.size && p.status === 'pending' ? { drop: [...drop] } : {}), always }))
  }
  // Reject and Dismiss.
  const decide = (method: string, path: string) => settle(() => act(method, path))
  // On to the next one, only if you're still here: an approval can take
  // minutes, and you may have gone to a terminal meanwhile.
  const next = () => {
    drafts.delete(id)
    marks.delete(id)
    if (currentNav().route.screen !== 'approvals' || currentNav().route.id !== id) return
    const after = list[i + 1] ?? list[i - 1]
    go({ screen: 'approvals', id: after && after.id !== id ? after.id : undefined })
  }
  const where = p.pr ? `${forgeOf(p.pr)} ${p.pr.repo ?? p.pr.project ?? ''} ${prRef(p.pr)}`.trim() : (agent?.title ?? '')
  return (
    <section aria-label="Proposal" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <header class="head" style={{ gap: 10, padding: '18px 22px 12px', borderBottom: '1px solid #1d2120' }}>
        <span class="glyph-box" style={{ width: 30, height: 30, borderRadius: 8, background: failed ? 'rgba(242, 100, 126, 0.14)' : 'rgba(255, 160, 77, 0.14)', color: failed ? 'var(--red)' : 'var(--peach)' }}>
          {failed ? '✗' : (GLYPH[p.kind] ?? '▲')}
        </span>
        <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
          <h2 style={{ fontSize: 17, lineHeight: '22px' }} data-testid="proposal-title">
            {p.title}
          </h2>
          <span class="sub" style={{ fontSize: 12 }}>
            {[where, p.kind, `proposed ${ago(p.at)} ago`, list.length > 1 ? `${i + 1} of ${list.length}` : ''].filter(Boolean).join(' · ')}
          </span>
        </span>
        <button type="button" class="b b-line" aria-label="Previous proposal" disabled={i <= 0} onClick={() => go({ screen: 'approvals', id: list[i - 1]?.id })}>
          ←
        </button>
        <button type="button" class="b b-line" aria-label="Next proposal" disabled={i >= list.length - 1} onClick={() => go({ screen: 'approvals', id: list[i + 1]?.id })}>
          →
        </button>
      </header>
      {/* The actions sit above what they act on, so Reject is in view without
          scrolling past a long body or diff. */}
      <div role="toolbar" aria-label="Actions" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 22px', borderBottom: '1px solid var(--surface0)', background: 'var(--mantle)' }}>
        <span class="sub" style={{ fontSize: 12, flex: '1 1 260px' }}>
          {p.push && !diff.data ? (
            <span style={{ color: 'var(--yellow)' }}>{diff.error ? 'The diff could not be read, so this can’t be approved.' : 'Reading the diff… Approve unlocks once all of it has been on screen.'}</span>
          ) : p.push && files.length ? (
            <>
              <span style={{ color: allViewed ? 'var(--green)' : 'var(--yellow)' }}>
                {files.filter(f => viewed.has(f.path)).length} of {files.length} files viewed.
              </span>{' '}
              {allViewed ? '' : 'Approve unlocks once every file is ticked Viewed.'}
            </>
          ) : (
            ''
          )}
        </span>
        {agent && (
          <button type="button" class="b b-line" onClick={() => openAgent(agent)}>
            Go to session
          </button>
        )}
        {/* A comment's card links its own line instead. */}
        {p.pr?.url && !p.comment && (
          <button type="button" class="b b-line" onClick={() => void D().open.url(p.pr?.url as string).then(opened)}>
            {p.pr.isPipeline ? 'Pipeline ↗' : 'PR ↗'}
          </button>
        )}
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
            Reject
          </button>
        )}
        {p.canAlways && !p.notice && (
          <button type="button" class="b b-line" disabled={busy || p.isRunning || !allViewed} onClick={() => void approve(true)}>
            Approve always
          </button>
        )}
        {!p.notice && (
        <button type="button" class="b b-fill" disabled={busy || p.isRunning || !allViewed || (p.status === 'pending' && p.push !== null && p.push.commits.length > 0 && drop.size === p.push.commits.length)} onClick={() => void approve(false)}>
          {p.isRunning || busy ? 'Running…' : failed ? 'Try again' : (VERB[p.kind] ?? 'Approve')}
        </button>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {p.push && order.length > 1 && (
          <nav class="cd-files ap-tree" aria-label="Changed files">
            {tree.map(r => ('dir' in r ? <DirRow key={`d:${r.dir}`} dir={r.dir} /> : <FileRow key={r.file.path} f={r.file} inDir={r.inDir} on={r.file.path === atTop} isDone={viewed.has(r.file.path)} pick={() => jump(r.file.path)} />))}
          </nav>
        )}
        <div ref={setScroller} onScroll={onScroll} class="stack" style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: '16px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {failed && <div class="banner">This failed: {p.result?.message ?? 'no reason given'}. Approve tries it again; Dismiss drops it.</div>}
          {p.briefing && (
            <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--mantle)', border: '1px solid var(--surface0)' }}>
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
              <div class="quote" style={{ color: 'var(--subtext0)', whiteSpace: 'pre-wrap' }}>
                {p.thread.body}
              </div>
            </div>
          )}
          {p.comment && <Place comment={p.comment} cwd={agent?.cwd} mr={isGitlab(p.pr ?? {}) ? 'MR' : 'PR'} body={body ?? ''} isEditable={p.isEditable} setBody={setBody} />}
          {p.open && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span class="lbl">{isGitlab(p.pr ?? {}) ? 'MR' : 'PR'} into {p.open.base}</span>
              <b data-testid="open-title">{p.open.title}</b>
            </div>
          )}
          {p.body !== null && !p.comment && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span class="lbl">{p.isEditable ? 'What it will post · edit it first if you like' : 'What it will post'}</span>
              <textarea class="textarea" aria-label="Body" rows={6} readOnly={!p.isEditable} value={body ?? ''} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} />
            </label>
          )}
          {p.kind === 'jira' && p.images.length > 0 && <Shots id={id} paths={p.images} />}
          {p.context && <Context text={p.context} pr={p.pr} sha={p.comment?.sha} />}
          {p.notice && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="notice">
              <div class="banner">{p.notice.category === 'released' ? 'The fix is a code change in code already merged or being released, so nothing was committed or pushed.' : 'This isn’t a code problem: something outside the repo needs changing.'} Dismiss it once you have read it.</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span class="lbl">Cause</span>
                <code class="mono" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--crust)', fontSize: 11.5, lineHeight: '17px', whiteSpace: 'pre-wrap' }}>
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
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
                <section aria-label="Commits" style={{ flex: '1 1 360px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <h3 style={{ fontSize: 13 }}>
                    Commits{' '}
                    {!p.open && (
                      <span class="sub" style={{ fontWeight: 400 }}>
                        · untick one to drop it; the babysitter rebuilds and proposes again
                      </span>
                    )}
                  </h3>
                  {p.push.commits.map(c => (
                    <label key={c.sha} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 8, background: 'var(--mantle)', border: '1px solid #1d2120' }}>
                      <input type="checkbox" aria-label={`Keep ${c.sha.slice(0, 7)}`} checked={!drop.has(c.sha)} disabled={p.status !== 'pending' || p.open !== null} onChange={e => setDrop(d => ((e.target as HTMLInputElement).checked ? new Set([...d].filter(x => x !== c.sha)) : new Set([...d, c.sha])))} style={{ width: 16, height: 16, accentColor: 'var(--patina)' }} />
                      <span class="mono" style={{ fontSize: 11.5, color: 'var(--yellow)' }}>
                        {c.sha.slice(0, 7)}
                      </span>
                      <span class="ellipsis grow">{c.subject}</span>
                      <span class="mono" style={{ fontSize: 11 }}>
                        <span style={{ color: 'var(--green)' }}>+{c.added ?? 0}</span> <span style={{ color: 'var(--red)' }}>−{c.removed ?? 0}</span>
                      </span>
                    </label>
                  ))}
                </section>
                <section aria-label="Command" style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <h3 style={{ fontSize: 13 }}>Command</h3>
                  <code class="mono" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--crust)', fontSize: 11.5, lineHeight: '17px', color: 'var(--subtext0)', whiteSpace: 'pre-wrap' }}>
                    {p.push.command || `git push --force-with-lease=${p.push.branch}:${p.push.lease} ${p.push.remote || 'origin'} ${p.push.head || 'HEAD'}:refs/heads/${p.push.branch}`}
                  </code>
                </section>
              </div>
              <section ref={setDiffBox} aria-label="Diff" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                  <h3 style={{ fontSize: 13 }}>
                    Files changed{' '}
                    <span class="sub" style={{ fontWeight: 400 }}>
                      · {files.length} {files.length === 1 ? 'file' : 'files'} <b class="mono" style={{ color: 'var(--green)' }}>+{files.reduce((n, f) => n + (f.add ?? 0), 0)}</b> <b class="mono" style={{ color: 'var(--red)' }}>−{files.reduce((n, f) => n + (f.del ?? 0), 0)}</b>
                    </span>
                  </h3>
                  <span class="grow" />
                  {diff.error && <span class="sub">{diff.error}</span>}
                  {files.length > 1 && (
                    <>
                      <AllViewed done={files.filter(f => viewed.has(f.path)).length} total={files.length} set={markAllViewed} />
                      <button type="button" class="b b-line" onClick={() => setShut(shut.size ? new Set() : new Set(files.map(f => f.path)))}>
                        {shut.size ? 'Expand all' : 'Collapse all'}
                      </button>
                    </>
                  )}
                  <LayoutSeg layout={layout} narrow={narrow} setLayout={setLayout} />
                </div>
                {order.map(f => (
                  <FileDiff
                    key={`${p.push?.head}:${diff.data?.from}:${f.path}`}
                    id={id}
                    head={p.push?.head ?? ''}
                    f={f}
                    layout={narrow ? 'inline' : layout}
                    root={scroller}
                    isShut={shut.has(f.path)}
                    toggle={() => setShut(s => (s.has(f.path) ? new Set([...s].filter(x => x !== f.path)) : new Set([...s, f.path])))}
                    isSeen={seen.has(f.path)}
                    onSeen={() => setSeen(s => (s.has(f.path) ? s : new Set([...s, f.path])))}
                    isViewed={viewed.has(f.path)}
                    setViewed={on => markViewed(f.path, on)}
                  />
                ))}
              </section>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

type Shot = { url: string | null; name: string; why?: string }

// A Jira comment's screenshots, as thumbnails in the order they're attached:
// dominusd's own copies, which approving it uploads. A click opens one full
// size, to step through the rest.
function Shots({ id, paths }: { id: string; paths: string[] }) {
  const [shots, setShots] = useState<Shot[]>(() => paths.map(path => ({ url: null, name: path.split('/').pop() ?? path })))
  const [open, setOpen] = useState<number | null>(null)
  const key = paths.join('\n')
  useEffect(() => {
    const made: string[] = []
    let gone = false
    setShots(paths.map(path => ({ url: null, name: path.split('/').pop() ?? path })))
    paths.forEach((_, n) => {
      void call<Uint8Array>('GET', `/v1/proposals/${enc(id)}/images/${n}`).then(r => {
        if (gone) return
        const why = r.status === 404 ? 'The screenshot is gone.' : r.status !== 200 || !(r.body instanceof Uint8Array) ? messageOf(r).message || 'The screenshot couldn’t be read.' : ''
        const url = why ? null : URL.createObjectURL(new Blob([r.body as Uint8Array<ArrayBuffer>], { type: r.type || 'image/png' }))
        if (url) made.push(url)
        setShots(list => list.map((s, i) => (i === n ? { ...s, url, why } : s)))
      })
    })
    return () => {
      gone = true
      made.forEach(u => URL.revokeObjectURL(u))
    }
  }, [id, key])
  return (
    <section aria-label="Screenshots" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span class="lbl">
        Screenshots it will attach · {shots.length}
      </span>
      <div class="thumbs" data-testid="shots">
        {shots.map((s, n) => (
          <div key={n} class="thumb">
            <button type="button" class="thumb-open" aria-label={`Open screenshot ${n + 1}: ${s.name}`} title={s.why || s.name} onClick={() => setOpen(n)}>
              {s.url ? <img src={s.url} alt="" /> : <span class="sub" style={{ fontSize: 11 }}>{s.why ? '✗' : '…'}</span>}
            </button>
          </div>
        ))}
      </div>
      {open !== null && shots[open] && <ShotView shots={shots} n={open} go={setOpen} close={() => setOpen(null)} />}
    </section>
  )
}

// One screenshot full size over the screen, ← and → (the buttons or the
// keys) to the one before or after, Escape to close.
function ShotView({ shots, n, go: to, close }: { shots: Shot[]; n: number; go: (n: number) => void; close: () => void }) {
  const s = shots[n]
  const prev = n > 0 ? n - 1 : null
  const next = n < shots.length - 1 ? n + 1 : null
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = e.key === 'ArrowLeft' ? prev : e.key === 'ArrowRight' ? next : undefined
      if (at === undefined) return
      e.preventDefault()
      if (at !== null) to(at)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prev, next])
  return createPortal(
    <>
      <Scrim close={close} style={{ zIndex: '40' }} />
      <div role="dialog" aria-modal="true" aria-label={`Screenshot ${n + 1} of ${shots.length}`} class="dialog" style={{ top: '50%', transform: 'translate(-50%, -50%)', maxWidth: '92vw', maxHeight: '92vh', zIndex: 41 }}>
        <header style={{ gap: 8 }}>
          <h2 style={{ fontSize: 14, flex: 1 }}>
            {n + 1} of {shots.length} <span class="sub mono" style={{ fontSize: 11.5, fontWeight: 400 }}>{s.name}</span>
          </h2>
          <button type="button" class="b b-line" aria-label="Previous screenshot" disabled={prev === null} onClick={() => prev !== null && to(prev)}>
            ←
          </button>
          <button type="button" class="b b-line" aria-label="Next screenshot" disabled={next === null} onClick={() => next !== null && to(next)}>
            →
          </button>
          <button type="button" class="icon-btn" aria-label="Close" ref={autoFocus} onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        {s.url ? (
          <img src={s.url} alt={s.name} data-testid="shot-image" style={{ display: 'block', minHeight: 0, maxWidth: '92vw', maxHeight: 'calc(92vh - 57px)', objectFit: 'contain', background: 'var(--crust)' }} />
        ) : (
          <span class="sub" style={{ padding: 22 }}>
            {s.why || 'Reading the screenshot…'}
          </span>
        )}
      </div>
    </>,
    document.body,
  )
}

type ContextLine = { old: number | null; new: number | null; kind: 'add' | 'del' | ''; text: string; at?: boolean }
type Comment = { path: string; line: number; side?: string; sha?: string; url?: string | null; around?: ContextLine[] }

// Where a review comment goes: the diff lines around its line, the comment
// drawn under that line as the PR will show it (edited there), and the file
// and the line to open, so it's plain what those open.
function Place({ comment: c, cwd, mr, body, isEditable, setBody }: { comment: Comment; cwd?: string; mr: string; body: string; isEditable: boolean; setBody: (text: string) => void }) {
  const lines = c.around ?? []
  const at = lines.findIndex(l => l.at)
  const row = (l: ContextLine, i: number) => (
    <span key={i} class={`ln ${l.kind}`} style={l.at ? { boxShadow: 'inset 3px 0 var(--patina)' } : undefined}>
      <span class="n">{l.old ?? ''}</span>
      <span class="n">{l.new ?? ''}</span>
      <span style={{ width: 14, flexShrink: 0 }}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
      <span>{l.text}</span>
    </span>
  )
  return (
    <section aria-label="Where it goes" data-testid="comment-place" style={{ display: 'flex', flexDirection: 'column', borderRadius: 12, border: '1px solid var(--surface0)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 8px 8px 12px', background: 'var(--mantle)', borderBottom: '1px solid var(--surface0)' }}>
        <span class="lbl">Where it goes</span>
        <span class="mono ellipsis grow" style={{ fontSize: 12 }}>
          {c.path} · line {c.line}
          {c.side === 'LEFT' ? ' of the old file' : ''}
        </span>
        {/* The file in the proposing session's checkout: with the session
            gone there's no knowing which checkout it read. */}
        <button type="button" class="b b-line" disabled={!cwd} title={cwd ? undefined : 'Its session is gone, so there is no checkout to open'} onClick={() => cwd && void D().open.file(`${cwd.replace(/\/+$/, '')}/${c.path}`, c.line).then(opened)}>
          Open file in editor
        </button>
        {c.url && (
          <button type="button" class="b b-line" onClick={() => void D().open.url(c.url as string).then(opened)}>
            Open line in {mr} ↗
          </button>
        )}
      </div>
      <div class="diff" style={{ display: 'flex', flexDirection: 'column', padding: '6px 0' }}>
        {lines.slice(0, at + 1).map(row)}
        <div style={{ margin: lines.length ? '6px 12px 8px 102px' : '6px 12px', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--patina)', background: 'var(--base)', display: 'flex', flexDirection: 'column', gap: 8, fontFamily: 'var(--font-ui)', whiteSpace: 'normal' }}>
          <span class="sub" style={{ fontSize: 12 }}>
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

// One file of the push, folded shut on a click of its header. Its diff is
// read once it nears the screen, and it counts as seen once its end has
// been on screen: a file that's never been scrolled through hasn't been
// read, and can't be ticked Viewed.
function FileDiff({ id, head, f, layout, root, isShut, toggle, isSeen, onSeen, isViewed, setViewed }: { id: string; head: string; f: DiffFile; layout: Layout; root: HTMLElement | null; isShut: boolean; toggle: () => void; isSeen: boolean; onSeen: () => void; isViewed: boolean; setViewed: (on: boolean) => void }) {
  const box = useRef<HTMLElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const [isNear, setNear] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el || !root || isNear) return
    const io = new IntersectionObserver(es => es.some(e => e.isIntersecting) && setNear(true), { root, rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [root, isNear])
  const url = `/v1/proposals/${enc(id)}/diff?path=${encodeURIComponent(f.path)}`
  const d = useApi<Diff>(isNear ? url : null, [head])
  // Coloured as the Changes tab colours it, from the whole file.
  const whole = useApi<Diff>(isNear && !f.binary ? `${url}&full=true` : null, [head])
  const colours = useColours(f.path, whole.data?.diff, `${head}:${f.path}`)
  const parsed = useMemo(() => parseHunks(d.data?.diff ?? ''), [d.data?.diff])
  const rows = useMemo(() => (layout === 'split' ? splitRows(parsed) : inlineRows(parsed)), [parsed, layout])
  const isRead = Boolean(d.data) && !d.error
  useEffect(() => {
    const el = end.current
    if (!el || !root || !isRead || isShut || isSeen) return
    const io = new IntersectionObserver(es => es.some(e => e.isIntersecting) && onSeen(), { root })
    io.observe(el)
    return () => io.disconnect()
  }, [root, isRead, isShut, isSeen])
  const [dir, name] = splitPath(f.path)
  const [, color, statusName] = statusOf(f)
  return (
    <section ref={box} class="ap-file" data-diff-file={f.path} aria-label={f.path}>
      <div class="cd-head ap-fhead">
        <button type="button" class="ap-fold" aria-expanded={!isShut} onClick={toggle} title={f.old ? `${f.old} → ${f.path}` : f.path}>
          <span class="sub" style={{ width: 12 }}>
            {isShut ? '▸' : '▾'}
          </span>
          <span class="mono ellipsis" style={{ fontSize: 12.5 }}>
            <span class="muted">{dir}</span>
            <b>{name}</b>
          </span>
        </button>
        <span class="chip" style={{ color, fontFamily: 'var(--font-ui)' }}>
          {statusName}
        </span>
        <span class="mono" style={{ fontWeight: 700, fontSize: 12 }}>
          <span style={{ color: 'var(--green)' }}>+{f.add ?? 0}</span> <span style={{ color: 'var(--red)' }}>−{f.del ?? 0}</span>
        </span>
        <span class="grow" />
        <label class="cd-check" title={isSeen || isViewed ? undefined : 'Scroll to the end of the file first'}>
          <input type="checkbox" checked={isViewed} disabled={!isSeen && !isViewed} onChange={e => setViewed((e.target as HTMLInputElement).checked)} />
          Viewed
        </label>
      </div>
      {!isShut && (
        <div class="cd-scroll" data-testid="diff">
          {d.error && !d.data ? (
            <div class="empty">{d.error}</div>
          ) : !d.data ? (
            <div class="empty">Reading the diff…</div>
          ) : parsed.isBinary || f.binary ? (
            <div class="empty">A binary file: it changed, and there's no text to show.</div>
          ) : !parsed.hunks.length ? (
            <div class="empty">{f.old ? `Renamed from ${f.old}, nothing in it changed.` : 'No text changes in this file.'}</div>
          ) : (
            <DiffRows rows={rows} colours={colours} />
          )}
          {d.data?.isCut && <div class="empty">This file's diff was cut at 1 MB.</div>}
          {isRead && <div ref={end} class="ap-end" />}
        </div>
      )}
    </section>
  )
}

const openLink = (url: string) => void D().open.url(url).then(opened)

// Why the agent makes the comment, for you alone: never posted. The code
// it names opens on the forge at the commit the comment was read on.
function Context({ text, pr, sha }: { text: string; pr: Proposal['pr']; sha?: string }) {
  const parts = useMemo(() => pieces(text, (path, start, end) => codeUrl(pr, sha, path, start, end)), [text, pr?.url, sha])
  return (
    <div data-testid="comment-context" style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--mantle)', border: '1px solid var(--surface0)' }}>
      <span class="lbl">Why</span>
      <div style={{ marginTop: 4, whiteSpace: 'pre-wrap', lineHeight: '20px' }}>
        {parts.map((x, i) =>
          x.url ? (
            <a
              key={i}
              href={x.url}
              class={x.isCode ? 'mono' : undefined}
              title={x.url}
              style={{ color: 'var(--blue)', fontSize: x.isCode ? 12 : undefined, cursor: 'pointer' }}
              onClick={e => {
                e.preventDefault()
                openLink(x.url as string)
              }}
            >
              {x.text}
            </a>
          ) : x.isCode ? (
            <code key={i} class="mono" style={{ fontSize: 12 }}>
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
