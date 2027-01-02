import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, D, Screen, ask, go, messageOf, openAgent, opened, say, useLive, useNav, useOnce } from '../api.ts'
import { agentAt } from '../agentids.ts'
import type { Diagram, DiagramSession } from '../../../../backend/services/workspace/diagrams/api.ts'
import { actOn, send, useGotCurrent } from '../endpoints.ts'
import { drawSource, pngOf } from '../drawing.ts'
import { useDom, useRetry } from '../effects.ts'
import { withFont } from '../fonts.ts'
import { Banner, Row, Stepper } from '../parts.tsx'
import { type ImageFile, pictures } from '../pictures.ts'
import { ReadError } from '../readerror.tsx'
import { Tone } from '../states.ts'
import { ICON } from '../icons.tsx'
import { Empty } from '../ui.tsx'
import { nameOf } from './board.tsx'
import { PopPageButton } from './popout.tsx'
import { Button, IconButton } from '../button.tsx'
import { PageTools } from '../pagetools.tsx'

type Group = DiagramSession & { name: string; agent?: Agent }
type Item = { group: Group; d: Diagram }

const placeOf = (session: string, d: Diagram) => ({ agentId: session, diagramId: d.id })
const show = (x: Item) => go({ screen: Screen.Diagrams, agentId: x.group.id, id: x.d.id })

async function remove(session: string, d: Diagram): Promise<void> {
  if (await ask(`Remove “${d.title}” for good?`, 'Remove', true)) await actOn('DELETE /v1/agents/{agentId}/diagrams/{diagramId}', placeOf(session, d))
}

export function Diagrams() {
  const { snapshot } = useLive()
  const { route } = useNav()
  const { data, error } = useGotCurrent('GET /v1/diagrams')
  if (!data) return error ? <ReadError what="the diagrams" why={error} /> : <Empty>Reading the diagrams…</Empty>
  const all = data.sessions.map((s): Group => {
    const agent = snapshot?.agents.find(a => a.id === s.id)
    return { ...s, agent, name: agent ? nameOf(agent) : s.title }
  })
  const flat = all.flatMap(group => group.diagrams.map((d): Item => ({ group, d })))
  const drawn = all.filter(g => g.diagrams.length)
  const here = agentAt(snapshot?.agents ?? [], route.agentId)?.id ?? route.agentId
  const start = here ?? (drawn.find(g => g.isOpen) ?? drawn[0])?.id
  const inSession = flat.filter(x => x.group.id === start)
  const cur = flat.find(x => x.d.id === route.id && (!here || x.group.id === here)) ?? inSession[inSession.length - 1] ?? flat[0]
  const i = cur ? flat.indexOf(cur) : -1
  return (
    <div class="page">
      <aside class="side dia-side" aria-label="Diagrams">
        <PageTools>
          <span class="grow" />
          <PopPageButton page="diagrams" />
        </PageTools>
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
                  <Row isLine isOn={on} data-diagram={d.id} onClick={() => show({ group: g, d })}>
                    <b class="ellipsis">{d.title}</b>
                  </Row>
                  <IconButton icon={ICON.close} isSmall class="row-x" label={`Remove ${d.title}`} title="Remove this diagram for good" onClick={() => void remove(g.id, d)} />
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
          <Button onClick={() => void (agent ? openAgent(agent) : go({ screen: Screen.Session, agentId: group.id }))}>
            Go to session
          </Button>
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
      <Button icon={ICON.copy} aria-label="Copy image" title="Copy image" disabled={isCopying} onClick={() => void copy()} />
      <Button icon={ICON.folder} aria-label="Open folder" title={path ? 'Open the folder this diagram is in' : 'The image is gone'} disabled={!path} onClick={() => path && void D().open.reveal(path).then(opened)} />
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
            <Row key={x.id} isLine isOn={k === i} data-diagram={x.id} title={x.title} onClick={() => pick(k)}>
              <b class="ellipsis">{x.title}</b>
            </Row>
          ))}
        </div>
        <ZoomControls zoom={zoom} setZoom={setZoom} />
        <PictureActions session={agent.id} d={d} />
        <Button title="Open it in Diagrams" onClick={() => go({ screen: Screen.Diagrams, agentId: agent.id, id: d.id })}>
          Full view
        </Button>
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
      <Button icon={ICON.minus} aria-label="Zoom out" onClick={() => step(-0.25)} />
      <span class="sub mono dia-zoom">{pct ? `${pct}%` : 'fit'}</span>
      <Button icon={ICON.plus} aria-label="Zoom in" onClick={() => step(0.25)} />
      <Button onClick={() => setZoom('fit')}>
        Fit
      </Button>
    </>
  )
}

const MOST_KEPT = { entries: 50, size: 32_000_000 }

const drawings = pictures(MOST_KEPT, async (kind, source) => {
  const { svg, width } = await drawSource(kind, source)
  return { blob: new Blob([withFont(svg)], { type: 'image/svg+xml' }), width }
})
const keyOf = (session: string, d: Diagram): string => `${session}/${d.id}`

async function pictureOf(session: string, d: Diagram, onDrawing = () => {}): Promise<ImageFile> {
  const at = placeOf(session, d)
  const key = keyOf(session, d)
  let drawErr = ''
  if (d.kind) {
    const src = await send('GET /v1/agents/{agentId}/diagrams/{diagramId}/source', at)
    const last = src.status === 0 && drawings.last(key)
    if (last) return last
    if (src.status === 200) {
      try {
        const made = drawings.of(key, src.body.kind, src.body.source)
        if (!drawings.last(key)) onDrawing()
        return await made
      } catch (err) {
        drawErr = `Couldn’t draw it: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }
  const r = await send('GET /v1/agents/{agentId}/diagrams/{diagramId}/image', at)
  if (r.status === 200 && r.body instanceof Uint8Array) return { blob: new Blob([r.body as Uint8Array<ArrayBuffer>], { type: r.type || 'image/png' }) }
  throw new Error(drawErr || (r.status === 404 ? 'The image is gone.' : messageOf(r).message || 'The image couldn’t be read.'))
}

export function Canvas({ session, d, zoom, pad }: { session: string; d: Diagram; zoom: Zoom; pad: number }) {
  const { isUp } = useLive()
  const [picture, setPicture] = useState(() => drawings.last(keyOf(session, d)))
  const [why, setWhy] = useState('')
  const [n, setN] = useState(0)
  const img = useRef<HTMLImageElement>(null)
  useEffect(() => {
    let gone = false
    setWhy('')
    setPicture(drawings.last(keyOf(session, d)))
    pictureOf(session, d, () => !gone && setPicture(null)).then(
      now => !gone && setPicture(now),
      (err: unknown) => {
        if (gone) return
        setPicture(null)
        setWhy(err instanceof Error ? err.message : String(err))
      },
    )
    return () => {
      gone = true
    }
  }, [session, d.id, d.kind, n])
  useDom(
    img,
    el => {
      if (!picture) return
      const { url, leave } = drawings.show(picture)
      el.src = url
      return leave
    },
    [picture],
  )
  useRetry(isUp, why !== '', () => setN(x => x + 1))
  return (
    <div class={`dia-canvas${zoom === 'fit' ? ' fit' : ''}`} style={{ padding: pad }}>
      {why && <Banner tone={Tone.Danger}>{why}</Banner>}
      {!why && !picture && <span class="sub">Reading the diagram…</span>}
      {picture && <img ref={img} alt={d.title} data-testid="diagram-image" style={zoom === 'fit' ? { maxWidth: '100%', maxHeight: '100%' } : { width: (picture.width ?? d.width ?? 800) * zoom }} />}
    </div>
  )
}
