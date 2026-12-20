import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, D, Screen, act, ask, call, enc, go, messageOf, openAgent, opened, say, useApi, useLive, useNav, useOnce } from '../api.ts'
import { type Kind, drawSource, pngOf } from '../drawing.ts'
import { Banner, Stepper } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Tone } from '../states.ts'
import { Empty, ICON, Icon } from '../ui.tsx'
import { nameOf } from './board.tsx'
import { PopPageButton } from './popout.tsx'

export type Diagram = { id: string; title: string; width?: number; height?: number; kind?: Kind; path?: string }
export type DrawnIn = { id: string; title: string; isOpen: boolean; isInHistory: boolean; diagrams: Diagram[] }
type Group = DrawnIn & { name: string; agent?: Agent }
type Item = { group: Group; d: Diagram }

const pathOf = (session: string, d: Diagram): string => `/v1/agents/${enc(session)}/diagrams/${enc(d.id)}`
const show = (x: Item) => go({ screen: Screen.Diagrams, agentId: x.group.id, id: x.d.id })

async function remove(session: string, d: Diagram): Promise<void> {
  if (await ask(`Remove “${d.title}” for good?`, 'Remove', true)) await act('DELETE', pathOf(session, d))
}

export function Diagrams() {
  const { snapshot } = useLive()
  const { route } = useNav()
  const { data, error } = useApi<{ sessions: DrawnIn[] }>('/v1/diagrams')
  if (!data) return error ? <ReadError what="the diagrams" why={error} /> : <Empty>Reading the diagrams…</Empty>
  const all = data.sessions.map((s): Group => {
    const agent = snapshot?.agents.find(a => a.id === s.id)
    return { ...s, agent, name: agent ? nameOf(agent) : s.title }
  })
  const flat = all.flatMap(group => group.diagrams.map((d): Item => ({ group, d })))
  const drawn = all.filter(g => g.diagrams.length)
  const start = route.agentId ?? (drawn.find(g => g.isOpen) ?? drawn[0])?.id
  const inSession = flat.filter(x => x.group.id === start)
  const cur = flat.find(x => x.d.id === route.id && (!route.agentId || x.group.id === route.agentId)) ?? inSession[inSession.length - 1] ?? flat[0]
  const i = cur ? flat.indexOf(cur) : -1
  return (
    <div class="page">
      <aside class="side dia-side" aria-label="Diagrams">
        <span class="side-title">
          <h1>Diagrams</h1>
          <PopPageButton page="diagrams" />
        </span>
        {all.map(g => (
          <div key={g.id} class="side-group" data-session={g.id}>
            <span class="side-label dia-group">
              <span class="ellipsis grow" title={g.name}>
                {g.name}
              </span>
              {!g.isOpen && <span class="dia-closed">Closed</span>}
            </span>
            {g.diagrams.map(d => {
              const on = cur?.d.id === d.id && cur.group.id === g.id
              return (
                <div key={d.id} class="x-row has-x">
                  <button type="button" class={`link side-row line${on ? ' sel' : ''}`} data-diagram={d.id} aria-current={on ? 'page' : undefined} onClick={() => show({ group: g, d })}>
                    <b class="ellipsis">{d.title}</b>
                  </button>
                  <button type="button" class="icon-btn row-x" aria-label={`Remove ${d.title}`} title="Remove this diagram for good" onClick={() => void remove(g.id, d)}>
                    <Icon d={ICON.close} size={12} width={2.2} />
                  </button>
                </div>
              )
            })}
          </div>
        ))}
      </aside>
      {cur ? <Viewer key={`${cur.group.id}/${cur.d.id}`} group={cur.group} d={cur.d} prev={flat[i - 1]} next={flat[i + 1]} n={i + 1} of={flat.length} /> : <Empty>Diagrams agents draw show here.</Empty>}
    </div>
  )
}

function Viewer({ group, d, prev, next, n, of }: { group: Group; d: Diagram; prev?: Item; next?: Item; n: number; of: number }) {
  const [zoom, setZoom] = useState<Zoom>('fit')
  const { agent } = group
  return (
    <section aria-label={d.title} class="dia">
      <header class="head">
        <span class="dia-title">
          <h2 class="pane-title">{d.title}</h2>
          <span class="sub">{group.name}</span>
        </span>
        <Stepper prev={{ label: 'Previous diagram', disabled: !prev, onClick: () => prev && show(prev) }} next={{ label: 'Next diagram', disabled: !next, onClick: () => next && show(next) }} at={n} of={of} />
        <span class="grow" />
        <ZoomControls zoom={zoom} setZoom={setZoom} />
        <PictureActions session={group.id} d={d} />
        {(agent || group.isInHistory) && (
          <button type="button" class="b b-line" onClick={() => void (agent ? openAgent(agent) : go({ screen: Screen.Session, agentId: group.id }))}>
            Go to session
          </button>
        )}
      </header>
      <Canvas session={group.id} d={d} zoom={zoom} pad={22} />
    </section>
  )
}

function PictureActions({ session, d }: { session: string; d: Diagram }) {
  const [isCopying, once] = useOnce()
  const copy = () =>
    once(async () => {
      try {
        const why = await D().clipboard.image(await pngOf((await pictureOf(session, d)).blob))
        say(why ? { isOk: false, message: `Couldn’t copy the diagram: ${why}` } : { isOk: true, message: 'Copied the diagram' })
      } catch (err) {
        say({ isOk: false, message: `Couldn’t copy the diagram: ${err instanceof Error ? err.message : String(err)}` })
      }
    })
  const { path } = d
  return (
    <>
      <button type="button" class="b b-line" aria-label="Copy image" title="Copy image" disabled={isCopying} onClick={() => void copy()}>
        <Icon d={ICON.copy} size={14} width={2} />
      </button>
      <button type="button" class="b b-line" aria-label="Open folder" title={path ? 'Open the folder this diagram is in' : 'The image is gone'} disabled={!path} onClick={() => path && void D().open.reveal(path).then(opened)}>
        <Icon d={ICON.folder} size={14} width={2} />
      </button>
    </>
  )
}

export function SessionDiagrams({ agent, list }: { agent: Agent; list: Diagram[] }) {
  const [id, setId] = useState<string | null>(null)
  const [zoom, setZoom] = useState<Zoom>('fit')
  const strip = useRef<HTMLDivElement>(null)
  const i = Math.max(0, id ? list.findIndex(x => x.id === id) : list.length - 1)
  const d = list[i]
  useEffect(() => {
    strip.current?.querySelector('[aria-current=page]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [d?.id])
  if (!d) return <Empty>{`${nameOf(agent)} hasn’t drawn a diagram.`}</Empty>
  const pick = (to: number) => {
    const x = list[to]
    if (!x) return
    setId(x.id)
    setZoom('fit')
  }
  return (
    <section aria-label="Session diagrams" class="dia in-session">
      <header class="head">
        <Stepper prev={{ label: 'Previous diagram', disabled: i === 0, onClick: () => pick(i - 1) }} next={{ label: 'Next diagram', disabled: i === list.length - 1, onClick: () => pick(i + 1) }} at={i + 1} of={list.length} />
        <div ref={strip} class="dia-strip">
          {list.map((x, k) => (
            <button key={x.id} type="button" class={`link side-row line${k === i ? ' sel' : ''}`} data-diagram={x.id} aria-current={k === i ? 'page' : undefined} title={x.title} onClick={() => pick(k)}>
              <b class="ellipsis">{x.title}</b>
            </button>
          ))}
        </div>
        <ZoomControls zoom={zoom} setZoom={setZoom} />
        <PictureActions session={agent.id} d={d} />
        <button type="button" class="b b-line" title="Open it in Diagrams" onClick={() => go({ screen: Screen.Diagrams, agentId: agent.id, id: d.id })}>
          Full view
        </button>
      </header>
      <Canvas key={d.id} session={agent.id} d={d} zoom={zoom} pad={14} />
    </section>
  )
}

type Zoom = number | 'fit'

function ZoomControls({ zoom, setZoom }: { zoom: Zoom; setZoom: (z: Zoom | ((z: Zoom) => Zoom)) => void }) {
  const pct = zoom === 'fit' ? null : Math.round(zoom * 100)
  const step = (by: number) => setZoom(z => Math.max(0.25, Math.min(4, (z === 'fit' ? 1 : z) + by)))
  return (
    <>
      <button type="button" class="b b-line" aria-label="Zoom out" onClick={() => step(-0.25)}>
        <Icon d={ICON.minus} size={14} width={2} />
      </button>
      <span class="sub mono dia-zoom">{pct ? `${pct}%` : 'fit'}</span>
      <button type="button" class="b b-line" aria-label="Zoom in" onClick={() => step(0.25)}>
        <Icon d={ICON.plus} size={14} width={2} />
      </button>
      <button type="button" class="b b-line" onClick={() => setZoom('fit')}>
        Fit
      </button>
    </>
  )
}

async function pictureOf(session: string, d: Diagram): Promise<{ blob: Blob; width?: number }> {
  const base = pathOf(session, d)
  let drawErr = ''
  if (d.kind) {
    const src = await call<{ kind: Kind; source: string }>('GET', `${base}/source`)
    if (src.status === 200) {
      try {
        const picture = await drawSource(src.body.kind, src.body.source)
        return { blob: new Blob([picture.svg], { type: 'image/svg+xml' }), width: picture.width }
      } catch (err) {
        drawErr = `Couldn’t draw it: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }
  const r = await call<Uint8Array>('GET', `${base}/image`)
  if (r.status === 200 && r.body instanceof Uint8Array) return { blob: new Blob([r.body as Uint8Array<ArrayBuffer>], { type: r.type || 'image/png' }) }
  throw new Error(drawErr || (r.status === 404 ? 'The image is gone.' : messageOf(r).message || 'The image couldn’t be read.'))
}

export function Canvas({ session, d, zoom, pad }: { session: string; d: Diagram; zoom: Zoom; pad: number }) {
  const [url, setUrl] = useState<string | null>(null)
  const [width, setWidth] = useState(d.width ?? 800)
  const [why, setWhy] = useState('')
  useEffect(() => {
    let made = ''
    let gone = false
    pictureOf(session, d).then(
      picture => {
        if (gone) return
        if (picture.width) setWidth(picture.width)
        made = URL.createObjectURL(picture.blob)
        setUrl(made)
      },
      (err: unknown) => !gone && setWhy(err instanceof Error ? err.message : String(err)),
    )
    return () => {
      gone = true
      if (made) URL.revokeObjectURL(made)
    }
  }, [session, d.id, d.kind])
  return (
    <div class={`dia-canvas${zoom === 'fit' ? ' fit' : ''}`} style={{ padding: pad }}>
      {why && <Banner tone={Tone.Danger}>{why}</Banner>}
      {!why && !url && <span class="sub">Reading the diagram…</span>}
      {url && <img src={url} alt={d.title} data-testid="diagram-image" style={zoom === 'fit' ? { maxWidth: '100%', maxHeight: '100%' } : { width: width * zoom }} />}
    </div>
  )
}
