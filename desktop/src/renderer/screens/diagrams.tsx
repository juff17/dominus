import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, act, call, enc, go, messageOf, openAgent, revOf, useLive, useNav } from '../api.ts'
import { type Kind, drawSource } from '../drawing.ts'
import { Empty, ICON, Icon } from '../ui.tsx'
import { nameOf } from './board.tsx'

export type Diagram = { id: string; title: string; width?: number; height?: number; kind?: Kind }
type ByAgent = { agent: Agent; diagrams: Diagram[] }

export function Diagrams() {
  const { snapshot } = useLive()
  const { route } = useNav()
  const [all, setAll] = useState<ByAgent[] | null>(null)
  const [failed, setFailed] = useState('')
  const ids = `${(snapshot?.agents ?? []).map(a => a.id).join(',')}|${revOf('/v1/agents/any/diagrams', snapshot?.revs)}`
  useEffect(() => {
    if (!snapshot) return
    let gone = false
    void Promise.all(
      snapshot.agents.map(async agent => {
        const r = await call<{ diagrams: Diagram[] }>('GET', `/v1/agents/${enc(agent.id)}/diagrams`)
        if (r.status !== 200 && r.status !== 404) return { agent, diagrams: [], err: messageOf(r).message || 'dominusd isn’t answering' }
        return { agent, diagrams: r.status === 200 ? r.body.diagrams : [], err: '' }
      }),
    ).then(list => {
      if (gone) return
      setFailed(list.find(x => x.err)?.err ?? '')
      setAll(list.filter(x => x.diagrams.length))
    })
    return () => {
      gone = true
    }
  }, [ids])
  if (!all) return <Empty>Reading diagrams…</Empty>
  if (failed && !all.length) return <Empty>{`Couldn’t read the diagrams: ${failed}`}</Empty>
  const flat = all.flatMap(g => g.diagrams.map(d => ({ agent: g.agent, d })))
  const inAgent = route.agentId ? flat.filter(x => x.agent.id === route.agentId) : flat
  const cur = flat.find(x => x.d.id === route.id && (!route.agentId || x.agent.id === route.agentId)) ?? inAgent[inAgent.length - 1] ?? flat[0]
  const i = cur ? flat.indexOf(cur) : -1
  return (
    <div class="page">
      <aside class="side" aria-label="Diagrams" style={{ width: 280, padding: '18px 12px' }}>
        <h1 style={{ margin: '0 6px 4px' }}>Diagrams</h1>
        {all.map(g => (
          <div key={g.agent.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span class="sub" style={{ padding: '8px 8px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
              {nameOf(g.agent).toUpperCase()}
            </span>
            {g.diagrams.map(d => {
              const on = cur?.d.id === d.id && cur.agent.id === g.agent.id
              return (
                <div key={d.id} class="x-row has-x">
                  <button type="button" class={`link row ${on ? 'sel' : ''}`} data-diagram={d.id} aria-current={on ? 'page' : undefined} onClick={() => go({ screen: 'diagrams', agentId: g.agent.id, id: d.id })} style={{ width: '100%', display: 'flex', flexDirection: 'column', padding: '7px 30px 7px 10px', borderRadius: 8 }}>
                    <span class="ellipsis" style={{ maxWidth: '100%', fontWeight: 600 }}>
                      {d.title}
                    </span>
                  </button>
                  <button type="button" class="icon-btn row-x" aria-label={`Remove ${d.title}`} title="Remove from the list (the picture is kept)" onClick={() => void act('DELETE', `/v1/agents/${enc(g.agent.id)}/diagrams/${enc(d.id)}`)}>
                    <Icon d={ICON.close} size={13} width={2} />
                  </button>
                </div>
              )
            })}
          </div>
        ))}
        {!all.length && <Empty>No agent has drawn a diagram yet.</Empty>}
      </aside>
      {cur ? <Viewer key={`${cur.agent.id}/${cur.d.id}`} agent={cur.agent} d={cur.d} prev={flat[i - 1]} next={flat[i + 1]} n={i + 1} of={flat.length} /> : <Empty>Diagrams agents draw show here.</Empty>}
    </div>
  )
}

function Viewer({ agent, d, prev, next, n, of }: { agent: Agent; d: Diagram; prev?: { agent: Agent; d: Diagram }; next?: { agent: Agent; d: Diagram }; n: number; of: number }) {
  const [zoom, setZoom] = useState<Zoom>('fit')
  return (
    <section aria-label={d.title} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <header class="head" style={{ gap: 8, padding: '18px 22px 12px', borderBottom: '1px solid #1d2120' }}>
        <span style={{ display: 'flex', flexDirection: 'column' }}>
          <h2 style={{ fontSize: 17 }}>{d.title}</h2>
          <span class="sub" style={{ fontSize: 12 }}>
            {nameOf(agent)} · {n} of {of}
          </span>
        </span>
        <button type="button" class="b b-line" aria-label="Previous diagram" disabled={!prev} onClick={() => prev && go({ screen: 'diagrams', agentId: prev.agent.id, id: prev.d.id })}>
          ←
        </button>
        <button type="button" class="b b-line" aria-label="Next diagram" disabled={!next} onClick={() => next && go({ screen: 'diagrams', agentId: next.agent.id, id: next.d.id })}>
          →
        </button>
        <span class="grow" />
        <ZoomControls zoom={zoom} setZoom={setZoom} />
        <button type="button" class="b b-line" onClick={() => openAgent(agent)}>
          Go to session
        </button>
      </header>
      <Canvas agent={agent} d={d} zoom={zoom} pad={22} />
    </section>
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
    <section aria-label="Session diagrams" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <header class="head" style={{ gap: 8, padding: '8px 18px', borderBottom: '1px solid #1d2120' }}>
        <button type="button" class="b b-line" aria-label="Previous diagram" disabled={i === 0} onClick={() => pick(i - 1)}>
          ←
        </button>
        <span class="sub mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
          {i + 1} of {list.length}
        </span>
        <button type="button" class="b b-line" aria-label="Next diagram" disabled={i === list.length - 1} onClick={() => pick(i + 1)}>
          →
        </button>
        <div ref={strip} style={{ flex: 1, minWidth: 0, display: 'flex', gap: 4, overflowX: 'auto', padding: '2px 0' }}>
          {list.map((x, k) => (
            <button key={x.id} type="button" class={`link row ${k === i ? 'sel' : ''}`} data-diagram={x.id} aria-current={k === i ? 'page' : undefined} title={x.title} onClick={() => pick(k)} style={{ flexShrink: 0, maxWidth: 220, padding: '4px 10px', borderRadius: 8 }}>
              <span class="ellipsis" style={{ display: 'block', fontWeight: 600 }}>
                {x.title}
              </span>
            </button>
          ))}
        </div>
        <ZoomControls zoom={zoom} setZoom={setZoom} />
        <button type="button" class="b b-line" title="Open it in Diagrams" onClick={() => go({ screen: 'diagrams', agentId: agent.id, id: d.id })}>
          Full view
        </button>
      </header>
      <Canvas key={d.id} agent={agent} d={d} zoom={zoom} pad={14} />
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
        −
      </button>
      <span class="sub mono" style={{ fontSize: 12, width: 44, textAlign: 'center' }}>
        {pct ? `${pct}%` : 'fit'}
      </span>
      <button type="button" class="b b-line" aria-label="Zoom in" onClick={() => step(0.25)}>
        +
      </button>
      <button type="button" class="b b-line" onClick={() => setZoom('fit')}>
        Fit
      </button>
    </>
  )
}

function Canvas({ agent, d, zoom, pad }: { agent: Agent; d: Diagram; zoom: Zoom; pad: number }) {
  const [url, setUrl] = useState<string | null>(null)
  const [width, setWidth] = useState(d.width ?? 800)
  const [why, setWhy] = useState('')
  useEffect(() => {
    let made = ''
    let gone = false
    const show = (blob: Blob) => {
      made = URL.createObjectURL(blob)
      setUrl(made)
    }
    const base = `/v1/agents/${enc(agent.id)}/diagrams/${enc(d.id)}`
    void (async () => {
      let drawErr = ''
      if (d.kind) {
        const src = await call<{ kind: Kind; source: string }>('GET', `${base}/source`)
        if (gone) return
        if (src.status === 200) {
          try {
            const picture = await drawSource(src.body.kind, src.body.source)
            if (gone) return
            setWidth(picture.width)
            return show(new Blob([picture.svg], { type: 'image/svg+xml' }))
          } catch (err) {
            drawErr = `Couldn’t draw it: ${err instanceof Error ? err.message : String(err)}`
          }
        }
      }
      const r = await call<Uint8Array>('GET', `${base}/image`)
      if (gone) return
      if (r.status === 200 && r.body instanceof Uint8Array) return show(new Blob([r.body as Uint8Array<ArrayBuffer>], { type: r.type || 'image/png' }))
      setWhy(drawErr || (r.status === 404 ? 'The image is gone.' : messageOf(r).message || 'The image couldn’t be read.'))
    })()
    return () => {
      gone = true
      if (made) URL.revokeObjectURL(made)
    }
  }, [agent.id, d.id, d.kind])
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: pad, display: 'flex', alignItems: zoom === 'fit' ? 'center' : 'flex-start', justifyContent: zoom === 'fit' ? 'center' : 'flex-start', background: 'var(--crust)' }}>
      {why && <span class="sub">{why}</span>}
      {url && <img src={url} alt={d.title} data-testid="diagram-image" style={zoom === 'fit' ? { maxWidth: '100%', maxHeight: '100%' } : { width: width * zoom }} />}
    </div>
  )
}
