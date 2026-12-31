import { type ComponentChildren, createContext } from 'preact'
import { useContext, useEffect, useMemo, useState } from 'preact/hooks'
import { call } from '../api.ts'
import { urlOf } from '../endpoints.ts'
import { forgeMarkdown } from '../forgehtml.ts'
import { type Inline, type Tree, listTree } from '../markdown.ts'
import { type Mark, type MarkedBlock, type MarkedItem, type MarkedRow, diffMarkdown } from '../markdowndiff.ts'
import { Tag } from '../parts.tsx'
import { pieces } from '../refs.ts'
import type { Draft } from './draft-model.ts'
import { linkClicks } from './worklinks.ts'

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
  const url = useImage(n >= 0 && n < d.images.length ? urlOf('GET /v1/tickets/drafts/{draftId}/images/{n}', { draftId: d.id, n: String(n) }) : null)
  if (!url) return <Tag>{alt || at}</Tag>
  return <img src={url} alt={alt} class="draft-image" />
}

type ToCode = (path: string, start: number, end?: number) => string | null
const CodeRefs = createContext<ToCode | null>(null)

function Link({ href, isCode, children }: { href: string; isCode?: boolean; children: ComponentChildren }) {
  return (
    <a href={href} class={isCode ? 'mono' : undefined} title={href} {...linkClicks(href)}>
      {children}
    </a>
  )
}

function CodeRef({ text, isCode }: { text: string; isCode?: boolean }) {
  const toCode = useContext(CodeRefs)
  const parts = toCode ? pieces(isCode ? `\`${text}\`` : text, toCode) : [{ text, isCode }]
  return (
    <>
      {parts.map((x, i) =>
        x.url ? (
          <Link key={i} href={x.url} isCode={x.isCode}>
            {x.text}
          </Link>
        ) : x.isCode ? (
          <code key={i}>{x.text}</code>
        ) : (
          x.text
        ),
      )}
    </>
  )
}

const fileName = (ref: string): string => ref.split('/').pop() || ref

function Inlines({ list, d }: { list: Inline[]; d?: Draft }) {
  return (
    <>
      {list.map((x, i) =>
        x.t === 'text' || x.t === 'code' ? (
          <CodeRef key={i} text={x.v} isCode={x.t === 'code'} />
        ) : x.t === 's' ? (
          <s key={i}>
            <Inlines list={x.c} d={d} />
          </s>
        ) : x.t === 'b' ? (
          <b key={i}>
            <Inlines list={x.c} d={d} />
          </b>
        ) : x.t === 'i' ? (
          <i key={i}>
            <Inlines list={x.c} d={d} />
          </i>
        ) : x.t === 'a' ? (
          <Link key={i} href={x.href}>
            <CodeRefs.Provider value={null}>
              <Inlines list={x.c} d={d} />
            </CodeRefs.Provider>
          </Link>
        ) : d ? (
          <DraftImage key={i} d={d} at={x.ref} alt={x.alt} />
        ) : /^https?:/.test(x.ref) ? (
          <Link key={i} href={x.ref}>
            {x.alt || 'Image'}
          </Link>
        ) : (
          <Tag key={i}>{x.alt || fileName(x.ref)}</Tag>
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
        return tree.ordered ? <ol key={i} start={tree.items[0]?.item.n}>{items}</ol> : <ul key={i}>{items}</ul>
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
    if (b.t === 'hr') return <hr key={i} class={diffClass(b.mark)} />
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

type Shown = { body: string; label: string }

const asIs = (text: string): string => text

function WithBoxes({ was, body, label, read }: Shown & { was: string; read: (text: string) => string }) {
  const shown = useMemo(() => diffMarkdown(read(was), read(body)).blocks, [was, body, read])
  if (!shown.length) return <span class="sub">Only hidden HTML, so nothing shows once it’s posted.</span>
  return (
    <HasBoxes.Provider value>
      <Markdown blocks={shown} label={label} />
    </HasBoxes.Provider>
  )
}

export const ForgeText = ({ was, body, label }: Shown & { was?: string | null }) => <WithBoxes was={was ?? body} body={body} label={label} read={forgeMarkdown} />

export const TicketMarkdown = ({ body, label }: Shown) => <WithBoxes was={body} body={body} label={label} read={asIs} />

export const Prose = ({ toCode = null, ...shown }: Shown & { toCode?: ToCode | null }) => (
  <CodeRefs.Provider value={toCode}>
    <TicketMarkdown {...shown} />
  </CodeRefs.Provider>
)
