// Approvals: what agents propose to do under your name, read in full
// before it runs. A push's diff must all have been on screen first.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { D, type ProposalSummary, act, ago, ask, currentNav, enc, go, openAgent, opened, useApi, useLive, usePinned } from '../api.ts'
import { Empty } from '../ui.tsx'
import { codeUrl, pieces } from '../refs.ts'

type Commit = { sha: string; subject?: string; added?: number; removed?: number }
type Proposal = ProposalSummary & {
  pr: { url?: string; repo?: string; project?: string; forge?: string; number?: string | number; ref?: string } | null
  body: string | null
  briefing: string | null
  thread: { author?: string; body?: string; where?: string; url?: string } | null
  // url: its line in the PR's diff on the web; around: the diff lines
  // around it, when they could be read as it was proposed.
  comment: Comment | null
  // A comment's reason, for you alone: never posted.
  context: string | null
  alwaysSetting: string | null
  push: { local?: string; branch: string; remote?: string; command?: string; worktree?: string; lease: string; head: string; commits: Commit[]; removes?: Commit[]; checks?: { ok: boolean; name: string }[] } | null
  // A new PR or MR: its push is in `push`, from where the branch left `base`.
  open: { title: string; base: string; from: string } | null
  job: { name?: string; stage?: string; reason?: string } | null
  onto: string | null
}
type DiffFile = { path: string; old?: string; status: string; add?: number; del?: number; binary?: boolean }
type Diff = { from: string; to: string; files: DiffFile[]; diff: string; isCut: boolean }

const GLYPH: Record<string, string> = { push: '↑', open: '↑', reply: '↩', comment: '✎', jira: '✎', retry: '↻', manual: '▶', deploy: '▶', move: '⇢' }
const VERB: Record<string, string> = { push: 'Push', open: 'Push and open', reply: 'Post', comment: 'Post', jira: 'Post', retry: 'Retry', manual: 'Run', deploy: 'Deploy', move: 'Move' }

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
              return (
                <button type="button" key={p.id} class={`link row ${on ? 'sel' : ''}`} data-proposal={p.id} aria-current={on ? 'page' : undefined} onClick={() => go({ screen: 'approvals', id: p.id })} style={{ display: 'flex', gap: 10, padding: 8, borderRadius: 8 }}>
                  <span class="glyph-box" style={{ background: bad ? 'rgba(242, 100, 126, 0.14)' : 'rgba(255, 160, 77, 0.14)', color: bad ? 'var(--red)' : 'var(--peach)' }}>
                    {bad ? '✗' : (GLYPH[p.kind] ?? '▲')}
                  </span>
                  <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <span class="ellipsis" style={{ fontWeight: 600 }}>
                      {p.title}
                    </span>
                    <span class="ellipsis sub" style={{ fontSize: 11.5 }}>
                      {bad ? (p.result?.message ?? 'failed') : p.isRunning ? 'running…' : p.kind}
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
        {!list.length && <Empty>Nothing is waiting for you.</Empty>}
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

function Detail({ id, list }: { id: string; list: ProposalSummary[] }) {
  const { snapshot } = useLive()
  const { data: fetched, error } = useApi<Proposal>(`/v1/proposals/${enc(id)}`)
  const [body, setBodyState] = useState<string | null>(drafts.get(id) ?? null)
  const setBody = (text: string) => {
    drafts.set(id, text)
    setBodyState(text)
  }
  const [drop, setDrop] = useState<Set<string>>(new Set())
  const [seen, setSeen] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const diff = useApi<Diff>(fetched?.push ? `/v1/proposals/${enc(id)}/diff` : null, [fetched?.push?.head])
  const files = diff.data?.files ?? []
  const [file, setFile] = useState<string | null>(null)
  // The file on screen is asked for on its own (?path=): the whole diff is cut at 1 MB, and a file past the cut would read as having
  // no changes, and count as seen.
  const one = useApi<Diff>(fetched?.push && file ? `/v1/proposals/${enc(id)}/diff?path=${encodeURIComponent(file)}` : null, [fetched?.push?.head])
  useEffect(() => {
    if (fetched && body === null) setBodyState(fetched.body ?? '')
  }, [fetched])
  useEffect(() => {
    if (files.length && !file) setFile(files[0].path)
  }, [diff.data])
  // Seen once its own diff, of this head, is on screen: not when it's
  // picked, and not while the old head's diff is still up as it loads.
  useEffect(() => {
    if (file && one.data && !one.error && !one.isLoading) setSeen(s => new Set([...s, file]))
  }, [one.data, one.isLoading])
  // A new head is a new diff: what was seen of the old one doesn't count.
  useEffect(() => {
    setSeen(new Set())
    setFile(null)
  }, [fetched?.push?.head])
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
  // A push unlocks once its diff has loaded and every file of it has been
  // on screen. While the diff loads, or when it can't, nothing has been seen.
  const allSeen = !p.push || (!!diff.data && !diff.error && files.every(f => seen.has(f.path)))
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
              <span style={{ color: allSeen ? 'var(--green)' : 'var(--yellow)' }}>
                {files.filter(f => seen.has(f.path)).length} of {files.length} files seen.
              </span>{' '}
              {allSeen ? '' : 'Approve unlocks once all of it has been on screen.'}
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
            PR ↗
          </button>
        )}
        {failed ? (
          <button type="button" class="b b-line" disabled={busy} onClick={() => void decide('DELETE', `/v1/proposals/${enc(id)}`)}>
            Dismiss
          </button>
        ) : (
          <button type="button" class="b b-line" disabled={busy || p.isRunning} onClick={() => void decide('POST', `/v1/proposals/${enc(id)}/reject`)}>
            Reject
          </button>
        )}
        {p.canAlways && (
          <button type="button" class="b b-line" disabled={busy || p.isRunning || !allSeen} onClick={() => void approve(true)}>
            Approve always
          </button>
        )}
        <button type="button" class="b b-fill" disabled={busy || p.isRunning || !allSeen || (p.status === 'pending' && p.push !== null && p.push.commits.length > 0 && drop.size === p.push.commits.length)} onClick={() => void approve(false)}>
          {p.isRunning || busy ? 'Running…' : failed ? 'Try again' : (VERB[p.kind] ?? 'Approve')}
        </button>
      </div>
      <div class="stack" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '16px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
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
        {p.context && <Context text={p.context} pr={p.pr} sha={p.comment?.sha} />}
        {p.job && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span class="lbl">Job</span>
            <span>
              <b>{p.job.name}</b>
              {p.job.stage ? <span class="sub"> · stage {p.job.stage}</span> : null}
              {p.job.reason ? <span class="sub"> · {p.job.reason}</span> : null}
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
              <section aria-label="Checks" style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <h3 style={{ fontSize: 13 }}>Before it runs</h3>
                {(p.push.checks ?? []).map(c => (
                  <span key={c.name} style={{ display: 'flex', gap: 8 }}>
                    <span style={{ color: c.ok ? 'var(--green)' : 'var(--red)' }}>{c.ok ? '✓' : '✗'}</span>
                    {c.name}
                  </span>
                ))}
                <span style={{ display: 'flex', gap: 8 }}>
                  <span class="sub">○</span>
                  {p.push.lease ? `Remote checked against the lease, ${p.push.lease.slice(0, 7)}` : `Refused if ${p.push.branch} appears on the remote first`}
                </span>
                {p.open && (
                  <span style={{ display: 'flex', gap: 8 }}>
                    <span class="sub">○</span>
                    Then opens the {isGitlab(p.pr ?? {}) ? 'MR' : 'PR'} into {p.open.base}, unless one is open already
                  </span>
                )}
                <span style={{ display: 'flex', gap: 8 }}>
                  <span class="sub">○</span>
                  {p.push.removes?.length ? `Takes ${p.push.removes.length} commit${p.push.removes.length > 1 ? 's' : ''} off the remote` : 'Takes nothing off the remote'}
                </span>
                <code class="mono" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--crust)', fontSize: 11.5, lineHeight: '17px', color: 'var(--subtext0)', whiteSpace: 'pre-wrap' }}>
                  {p.push.command || `git push --force-with-lease=${p.push.branch}:${p.push.lease} ${p.push.remote || 'origin'} ${p.push.head || 'HEAD'}:refs/heads/${p.push.branch}`}
                </code>
              </section>
            </div>
            <section aria-label="Diff" style={{ display: 'flex', flexDirection: 'column', borderRadius: 12, border: '1px solid var(--surface0)', overflow: 'hidden' }}>
              <div style={{ display: 'flex', gap: 6, padding: 8, background: 'var(--mantle)', borderBottom: '1px solid var(--surface0)', flexWrap: 'wrap' }}>
                {files.map(f => {
                  const on = f.path === file
                  return (
                    <button type="button" key={f.path} aria-pressed={on} onClick={() => setFile(f.path)} class="mono" style={{ height: 28, padding: '0 10px', borderRadius: 7, border: `1px solid ${on ? 'var(--patina)' : 'var(--surface0)'}`, background: on ? '#1f2625' : 'transparent', fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 8 }}>
                      {seen.has(f.path) ? '✓' : '○'} {f.path} <span style={{ color: 'var(--green)' }}>+{f.add ?? 0}</span>
                      <span style={{ color: 'var(--red)' }}>−{f.del ?? 0}</span>
                    </button>
                  )
                })}
                {diff.error && <span class="sub">{diff.error}</span>}
              </div>
              {one.error && <span class="sub" style={{ padding: 8 }}>{one.error}</span>}
              {file && one.data && <SideBySide text={one.data.diff} path={file} />}
              {one.data?.isCut && <span class="sub" style={{ padding: 8 }}>This file's diff was cut at 1 MB.</span>}
            </section>
          </>
        )}
      </div>
    </section>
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

// One file of a unified diff, removed lines on the left and added ones on
// the right, each run of changes paired up row by row.
type Line = { n: number | ''; t: string; k: '' | 'add' | 'del' }
function SideBySide({ text, path }: { text: string; path: string }) {
  const rows = useMemo(() => {
    const parts = text.split(/^diff --git /m).filter(Boolean)
    // The text is this file's alone (asked for by path); a name git quotes
    // (non-ASCII) wouldn't match its header.
    const part = parts.length === 1 ? parts[0] : (parts.find(p => p.split('\n')[0].endsWith(` b/${path}`)) ?? '')
    const left: Line[] = []
    const right: Line[] = []
    let ln = 0
    let rn = 0
    let dels: Line[] = []
    let adds: Line[] = []
    const flush = () => {
      const n = Math.max(dels.length, adds.length)
      for (let i = 0; i < n; i++) {
        left.push(dels[i] ?? { n: '', t: '', k: '' })
        right.push(adds[i] ?? { n: '', t: '', k: '' })
      }
      dels = []
      adds = []
    }
    for (const line of part.split('\n')) {
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)
      if (h) {
        flush()
        if (left.length) {
          left.push({ n: '', t: '⋯', k: '' })
          right.push({ n: '', t: '⋯', k: '' })
        }
        ln = Number(h[1])
        rn = Number(h[2])
        continue
      }
      if (!ln && !rn) continue
      if (line.startsWith('-')) dels.push({ n: ln++, t: line.slice(1), k: 'del' })
      else if (line.startsWith('+')) adds.push({ n: rn++, t: line.slice(1), k: 'add' })
      else if (line.startsWith(' ')) {
        flush()
        left.push({ n: ln++, t: line.slice(1), k: '' })
        right.push({ n: rn++, t: line.slice(1), k: '' })
      }
    }
    flush()
    return { left, right }
  }, [text, path])
  if (!rows.left.length) return <Empty>No text changes in this file.</Empty>
  const col = (lines: Line[]) => (
    <div class="stack" style={{ display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'auto' }}>
      {lines.map((l, i) => (
        <span key={i} class={`ln ${l.k}`}>
          <span class="n">{l.n}</span>
          <span>{l.t}</span>
        </span>
      ))}
    </div>
  )
  return (
    <div class="diff" data-testid="diff">
      <div style={{ borderRight: '1px solid #1d2120', minWidth: 0 }}>{col(rows.left)}</div>
      {col(rows.right)}
    </div>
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
