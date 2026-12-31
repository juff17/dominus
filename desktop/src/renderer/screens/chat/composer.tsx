import { useMemo, useRef, useState } from 'preact/hooks'
import type { Agent } from '../../api.ts'
import { Button, IconButton } from '../../button.tsx'
import { PromptBox, SubmitOn } from '../../dictation/promptbox.tsx'
import { useAdjust, useDom } from '../../effects.ts'
import { useGot } from '../../endpoints.ts'
import { ICON, Icon } from '../../icons.tsx'
import { Tag } from '../../parts.tsx'
import { ImageFor, type Pasted, Thumbs, usePasted } from '../../ui.tsx'
import { isTyping } from '../terminal.tsx'
import { type Found, findCommands, hintFor, piecesOf, slashIn } from './commands.ts'
import { modeName } from './model.ts'
import { Said, addToDraft, useDraft } from './talk.ts'

const MOST_SHOWN = 60

function CommandList({ id, found, isReading, isPartial, at, query, onPick, onAt }: { id: string; found: readonly Found[]; isReading: boolean; isPartial: boolean; at: number; query: string; onPick: (c: Found) => void; onAt: (i: number) => void }) {
  const list = useRef<HTMLDivElement>(null)
  useDom(list, el => el.children[at]?.scrollIntoView({ block: 'nearest' }), [at, query])
  return (
    <div class="menu chat-commands">
      <div ref={list} id={id} class="chat-command-rows" role="listbox" aria-label="Skills and commands">
        {found.slice(0, MOST_SHOWN).map((c, i) => (
          <button type="button" key={c.name} id={`${id}-${i}`} class="menu-opt chat-command" role="option" tabIndex={-1} aria-selected={i === at} title={c.what || undefined} onMouseDown={e => e.preventDefault()} onMouseMove={() => onAt(i)} onClick={() => onPick(c)}>
            <span class="mono ellipsis">
              /{piecesOf(c.name, c.at).map((p, k) => (p.isHit ? <b key={k}>{p.text}</b> : p.text))}
              {c.args && <span class="sub"> {c.args}</span>}
            </span>
            <span class="sub ellipsis">{c.what}</span>
            {c.from && <Tag>{c.from}</Tag>}
          </button>
        ))}
        {isReading && <span class="empty small">Reading the skills…</span>}
        {!isReading && !found.length && <span class="empty small">No skill or command matches /{query}. Enter sends it as it is.</span>}
      </div>
      <div class="key-hints">
        <span class="grow">{isPartial ? 'Claude Code didn’t answer, so this lists only installed skills' : '↑↓ move · Tab or Enter picks · Esc closes'}</span>
        <span>{found.length === 1 ? '1 match' : `${found.length} matches`}</span>
      </div>
    </div>
  )
}

type ComposerProps = { a: Agent; isShown: boolean; isBusy: boolean; mode: string; placeholder: string; onSend: (text: string, images: readonly Pasted[]) => Promise<Said>; onStop: () => void }

export function Composer({ a, isShown, isBusy, mode, placeholder, onSend, onStop }: ComposerProps) {
  const [text, setText] = useDraft(a.id)
  const { images, paste, add, remove } = usePasted(ImageFor.Agent)
  const [adding, setAdding] = useState(0)
  const uploads = (work: Promise<unknown>) => {
    setAdding(n => n + 1)
    void work.finally(() => setAdding(n => n - 1))
  }
  const { data, reload } = useGot('GET /v1/agents/{agentId}/commands', { agentId: a.id })
  const [at, setAt] = useState(0)
  const [isShut, setShut] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const query = slashIn(text)
  const all = data?.commands ?? []
  const found = useMemo(() => (query === null ? [] : findCommands(all, query)), [data, query])
  const isListed = query !== null && !isShut && (!data || all.length > 0)
  const shown = Math.min(found.length, MOST_SHOWN)
  const hint = hintFor(all, text)
  const listId = `commands-${a.id}`
  useAdjust(() => {
    setAt(0)
    if (query === null) setShut(false)
  }, [query])
  useAdjust(() => {
    if (query !== null && data?.isPartial) reload()
  }, [query === null])
  useDom(
    box,
    el => {
      if (isShown && !document.querySelector('.scrim') && !isTyping()) el.focus()
    },
    [isShown],
  )
  const pick = (c: Found) => {
    setText(`/${c.name} `)
    box.current?.focus()
  }
  const submit = () => {
    const sent = text.trim()
    if (!sent || adding) return
    setText('')
    void onSend(sent, images).then(how => {
      if (how !== Said.Refused) for (const i of images) remove(i.n)
      else addToDraft(a.id, sent, true)
    })
  }
  const onKey = (e: KeyboardEvent): boolean => {
    if (e.isComposing) return false
    if (isListed && e.key === 'Escape') {
      e.stopPropagation()
      setShut(true)
      return true
    }
    if (isListed && shown > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        setAt((at + (e.key === 'ArrowDown' ? 1 : shown - 1)) % shown)
        return true
      }
      const isExact = `/${found[at].name}` === text
      if (e.key === 'Tab' && !e.shiftKey) {
        pick(found[at])
        return true
      }
      if (e.key === 'Enter' && !e.shiftKey && !isExact) {
        pick(found[at])
        return true
      }
    }
    if (e.key === 'Escape' && isBusy) {
      e.stopPropagation()
      onStop()
      return true
    }
    return false
  }
  return (
    <div class="chat-box">
      {isListed && <CommandList id={listId} found={found} isReading={!data} isPartial={data?.isPartial ?? false} at={at} query={query} onPick={pick} onAt={setAt} />}
      <Thumbs images={images} remove={remove} />
      <input ref={files} type="file" accept="image/*" multiple hidden aria-label="Images to attach" onChange={e => {
        const input = e.target as HTMLInputElement
        uploads(add([...(input.files ?? [])]))
        input.value = ''
      }} />
      <PromptBox
        label={`Message ${a.title}`}
        placeholder={placeholder || (data && !all.length ? `Message ${a.title}` : `Message ${a.title}, or type / for skills`)}
        value={text}
        onChange={setText}
        box={box}
        submitOn={SubmitOn.Enter}
        onSubmit={submit}
        onKey={onKey}
        onPaste={e => uploads(paste(e))}
        foot={(mic, wave) => (
          <div class="chat-acts">
            <IconButton icon={ICON.clip} label="Attach an image" onClick={() => files.current?.click()} />
            {wave || <span class="sub small grow">{modeName(mode)}</span>}
            {mic}
            {isBusy && !wave && !text.trim() && (
              <Button class="chat-send" aria-label="Stop this turn" title="Stop this turn (Esc)" onClick={onStop}>
                <Icon d={ICON.stop} size={13} width={2.2} />
              </Button>
            )}
            {(wave || text.trim()) && (
              <Button kind="main" class="chat-send" aria-label="Send" title="Send (Enter)" disabled={!text.trim() || adding > 0} onClick={submit}>
                <Icon d={ICON.stepUp} size={15} width={2} />
              </Button>
            )}
          </div>
        )}
      >
        {hint && (
          <span class="chat-hint" aria-hidden="true">
            <i>{text}</i>
            {hint}
          </span>
        )}
      </PromptBox>
    </div>
  )
}
