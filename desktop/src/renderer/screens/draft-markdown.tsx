import { type ComponentChildren, createContext } from 'preact'
import { useContext, useEffect, useMemo, useState } from 'preact/hooks'
import { D, call, enc, opened } from '../api.ts'
import { forgeMarkdown } from '../forgehtml.ts'
import { type Inline, type Tree, listTree } from '../markdown.ts'
import { type Mark, type MarkedBlock, type MarkedItem, type MarkedRow, diffMarkdown } from '../markdowndiff.ts'
import type { Draft } from './draft-model.ts'

function useImage(src: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!src) return
    let made = ''
    let gone = false
    void call<Uint8Array>('GET', src).then(r => {
      if (gone || r.status !== 200 || !(r.body instanceof Uint8Array)) return
      made = URL.createObjectURL(new Blob([r.body as Uint8Array<ArrayBuffer>], { type: r.type || 'image/png' }))
      setUrl(made)
    })
    return () => {
      gone = true
      if (made) URL.revokeObjectURL(made)
    }
  }, [src])
  return url
}

function DraftImage({ d, at, alt }: { d: Draft; at: string; alt: string }) {
  const n = at.startsWith('#') ? Number(at.slice(1)) - 1 : d.images.findIndex(p => p === at || p.split('/').pop() === at.split('/').pop())
  const url = useImage(n >= 0 && n < d.images.length ? `/v1/tickets/drafts/${enc(d.id)}/images/${n}` : null)
  if (!url) return <span class="pill">{alt || at}</span>
  return <img src={url} alt={alt} style={{ display: 'block', maxWidth: '100%', maxHeight: 320, borderRadius: 'var(--radius-sm)', margin: '4px 0' }} />
}

function Inlines({ list, d }: { list: Inline[]; d?: Draft }) {
  return (
    <>
      {list.map((x, i) =>
        x.t === 'text' ? (
          x.v
        ) : x.t === 'code' ? (
          <code key={i}>{x.v}</code>
        ) : x.t === 'b' ? (
          <b key={i}>
            <Inlines list={x.c} d={d} />
          </b>
        ) : x.t === 'i' ? (
          <i key={i}>
            <Inlines list={x.c} d={d} />
          </i>
        ) : x.t === 'a' ? (
          <a
            key={i}
            href={x.href}
            onClick={e => {
              e.preventDefault()
              void D().open.url(x.href).then(opened)
            }}
          >
            <Inlines list={x.c} d={d} />
          </a>
        ) : d ? (
          <DraftImage key={i} d={d} at={x.ref} alt={x.alt} />
        ) : (
          x.alt
        ),
      )}
    </>
  )
}

export const diffClass = (mark?: Mark): string | undefined => (mark ? `diff-${mark}` : undefined)

const HasBoxes = createContext(false)
const BOX = /^\[([ xX])\]\s+/

function boxed(list: Inline[]): { isDone: boolean; rest: Inline[] } | null {
  const [first, ...more] = list
  const box = first?.t === 'text' ? BOX.exec(first.v) : null
  return first?.t === 'text' && box ? { isDone: box[1] !== ' ', rest: [{ t: 'text', v: first.v.slice(box[0].length) }, ...more] } : null
}

function Lists({ trees, d }: { trees: Tree<MarkedItem>[]; d?: Draft }) {
  const hasBoxes = useContext(HasBoxes)
  return (
    <>
      {trees.map((tree, i) => {
        const items = tree.items.map(({ item, sub }, k) => {
          const box = hasBoxes ? boxed(item.c) : null
          return (
            <li key={k} class={box ? 'boxed' : undefined}>
              {box && <span role="img" aria-label={box.isDone ? 'Done' : 'Not done'} class={`tick${box.isDone ? ' on' : ''}`} />}
              <span class={diffClass(item.mark)}>
                <Inlines list={box?.rest ?? item.c} d={d} />
              </span>
              {sub.length > 0 && <Lists trees={sub} d={d} />}
            </li>
          )
        })
        return tree.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
      })}
    </>
  )
}

function Rows({ rows, d }: { rows: MarkedRow[]; d?: Draft }) {
  return (
    <>
      {rows.map((r, k) => (
        <tr key={k} class={diffClass(r.mark)}>
          {r.cells.map((c, j) => {
            const Cell = r.isHead ? 'th' : 'td'
            return (
              <Cell key={j}>
                <Inlines list={c} d={d} />
              </Cell>
            )
          })}
        </tr>
      ))}
    </>
  )
}

function Blocks({ blocks, d }: { blocks: MarkedBlock[]; d?: Draft }) {
  const shown: ComponentChildren[] = blocks.map((b, i) => {
    if (b.t === 'h') {
      const H = `h${Math.min(6, b.level + 1)}` as 'h2'
      return (
        <H key={i} class={diffClass(b.mark)}>
          <Inlines list={b.c} d={d} />
        </H>
      )
    }
    if (b.t === 'p')
      return (
        <p key={i} class={diffClass(b.mark)}>
          {b.lines.map((l, k) => (
            <span key={k}>
              {k > 0 && <br />}
              <Inlines list={l} d={d} />
            </span>
          ))}
        </p>
      )
    if (b.t === 'list') return <Lists key={i} trees={listTree(b.items)} d={d} />
    if (b.t === 'quote')
      return (
        <blockquote key={i} class={diffClass(b.mark)}>
          <Blocks blocks={diffMarkdown(b.v, b.v).blocks} d={d} />
        </blockquote>
      )
    if (b.t === 'code')
      return (
        <pre key={i} class={diffClass(b.mark)}>
          <code>{b.v}</code>
        </pre>
      )
    const heads = b.rows.filter(r => r.isHead)
    return (
      <table key={i}>
        {heads.length > 0 && (
          <thead>
            <Rows rows={heads} d={d} />
          </thead>
        )}
        <tbody>
          <Rows rows={b.rows.filter(r => !r.isHead)} d={d} />
        </tbody>
      </table>
    )
  })
  return <>{shown}</>
}

export function Markdown({ blocks, d, label = 'Ticket body' }: { blocks: MarkedBlock[]; d?: Draft; label?: string }) {
  return (
    <article class="md" aria-label={label}>
      <Blocks blocks={blocks} d={d} />
    </article>
  )
}

export function ForgeComment({ body, label = 'Comment' }: { body: string; label?: string }) {
  const shown = useMemo(() => {
    const md = forgeMarkdown(body)
    return diffMarkdown(md, md).blocks
  }, [body])
  return <Markdown blocks={shown} label={label} />
}

export function TicketMarkdown({ body, label }: { body: string; label: string }) {
  const shown = useMemo(() => diffMarkdown(body, body).blocks, [body])
  return (
    <HasBoxes.Provider value>
      <Markdown blocks={shown} label={label} />
    </HasBoxes.Provider>
  )
}
