import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { D, call, enc, opened } from '../api.ts'
import { type Block, type Inline, type Tree, blocks, listTree, unitKey } from '../markdown.ts'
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
  return <img src={url} alt={alt} style={{ display: 'block', maxWidth: '100%', maxHeight: 320, borderRadius: 6, margin: '4px 0' }} />
}

function Inlines({ list, d }: { list: Inline[]; d: Draft }) {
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
        ) : (
          <DraftImage key={i} d={d} at={x.ref} alt={x.alt} />
        ),
      )}
    </>
  )
}

type Mark = (unit: Parameters<typeof unitKey>[0]) => { 'data-changed'?: true }

function Lists({ trees, d, mark }: { trees: Tree[]; d: Draft; mark: Mark }) {
  return (
    <>
      {trees.map((tree, i) => {
        const items = tree.items.map((it, k) => (
          <li key={k}>
            <span {...mark(it.c)}>
              <Inlines list={it.c} d={d} />
            </span>
            {it.sub.length > 0 && <Lists trees={it.sub} d={d} mark={mark} />}
          </li>
        ))
        return tree.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
      })}
    </>
  )
}

export function Markdown({ text, d, before }: { text: string; d: Draft; before?: Set<string> | null }) {
  const mark: Mark = unit => (before && !before.has(unitKey(unit)) ? { 'data-changed': true } : {})
  const shown: ComponentChildren[] = blocks(text).map((b: Block, i) => {
    if (b.t === 'h') {
      const H = `h${Math.min(6, b.level + 1)}` as 'h2'
      return (
        <H key={i} {...mark(b)}>
          <Inlines list={b.c} d={d} />
        </H>
      )
    }
    if (b.t === 'p')
      return (
        <p key={i} {...mark(b)}>
          {b.lines.map((l, k) => (
            <span key={k}>
              {k > 0 && <br />}
              <Inlines list={l} d={d} />
            </span>
          ))}
        </p>
      )
    if (b.t === 'list') return <Lists key={i} trees={listTree(b.items)} d={d} mark={mark} />
    if (b.t === 'code')
      return (
        <pre key={i} {...mark(b)}>
          <code>{b.v}</code>
        </pre>
      )
    return (
      <table key={i}>
        {b.head && (
          <thead>
            <tr {...mark(b.head)}>
              {b.head.map((c, k) => (
                <th key={k}>
                  <Inlines list={c} d={d} />
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {b.rows.map((r, k) => (
            <tr key={k} {...mark(r)}>
              {r.map((c, j) => (
                <td key={j}>
                  <Inlines list={c} d={d} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )
  })
  return (
    <article class="md" aria-label="Ticket body">
      {shown}
    </article>
  )
}
