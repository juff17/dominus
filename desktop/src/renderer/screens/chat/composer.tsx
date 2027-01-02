import { useMemo, useRef, useState } from 'preact/hooks'
import { modelName } from '../../../../../backend/settings/models.ts'
import { type Agent, State } from '../../api.ts'
import { Button } from '../../button.tsx'
import { PromptBox, SubmitOn } from '../../dictation/promptbox.tsx'
import { useAdjust, useDom, useSync, useWhileShown } from '../../effects.ts'
import { useGot } from '../../endpoints.ts'
import { ICON, Icon } from '../../icons.tsx'
import { Tag } from '../../parts.tsx'
import { type Pasted, forget } from '../../ui.tsx'
import { isTyping } from '../terminal.tsx'
import { type ModelPick, ModelPicker } from './modelpicker.tsx'
import { type Found, findCommands, hintFor, piecesOf, slashIn } from './commands.ts'
import { type SwitchMode, type Unsent, SWITCH_MODES, modeName, pickedUp } from './model.ts'
import { Said, addToDraft, useDraft, useDraftPictures } from './talk.ts'

const MOST_SHOWN = 60

function ModePicker({ mode, onPick }: { mode: string; onPick: (mode: SwitchMode) => Promise<void> }) {
  const [picked, setPicked] = useState('')
  const pickMode = (next: SwitchMode) => {
    setPicked(next)
    void onPick(next).finally(() => setPicked(''))
  }
  const isListed = (SWITCH_MODES as readonly string[]).includes(mode)
  return (
    <select class="chat-mode" aria-label="Permission mode" title="Permission mode" value={picked || mode} disabled={picked !== ''} onChange={e => pickMode((e.target as HTMLSelectElement).value as SwitchMode)}>
      {!isListed && (
        <option value={mode} disabled>
          {modeName(mode)}
        </option>
      )}
      {SWITCH_MODES.map(m => (
        <option key={m} value={m}>
          {modeName(m)}
        </option>
      ))}
    </select>
  )
}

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

type ComposerProps = { a: Agent; isShown: boolean; isBusy: boolean; mode: string; placeholder: string; onSend: (text: string, images: readonly Pasted[]) => Promise<Said>; onStop: () => Promise<Unsent | null>; onMode: (mode: SwitchMode) => Promise<void>; model: string; effort: string; onModel: (wanted: ModelPick) => Promise<void> }

export function Composer({ a, isShown, isBusy, mode, placeholder, onSend, onStop, onMode, model, effort, onModel }: ComposerProps) {
  const [text, setText] = useDraft(a.id)
  const pictures = useDraftPictures(a.id)
  const { data, reload } = useGot('GET /v1/agents/{agentId}/commands', { agentId: a.id })
  const [at, setAt] = useState(0)
  const [isShut, setShut] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const kept = useRef<readonly Pasted[]>([])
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
  const keep = useWhileShown(
    (images: readonly Pasted[]) => {
      forget(kept.current)
      kept.current = images
    },
    forget,
  )
  useSync(() => () => keep([]), [])
  const stop = async () => {
    const unsent = await onStop()
    if (!unsent) return
    const back = pickedUp(unsent, kept.current)
    addToDraft(a.id, back.text, true)
    if (!back.images.length) return
    kept.current = []
    pictures.putBack(back.images)
  }
  const submit = () => {
    const sent = text.trim()
    if ((!sent && !pictures.images.length) || pictures.isAdding) return
    const images = pictures.take()
    setText('')
    void onSend(sent, images).then(how => {
      if (how !== Said.Refused) return keep(images)
      pictures.putBack(images)
      addToDraft(a.id, sent, true)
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
      void stop()
      return true
    }
    return false
  }
  return (
    <div class="chat-box">
      {isListed && <CommandList id={listId} found={found} isReading={!data} isPartial={data?.isPartial ?? false} at={at} query={query} onPick={pick} onAt={setAt} />}
      <PromptBox
        label={`Message ${a.title}`}
        placeholder={placeholder || (data && !all.length ? 'Message the agent' : 'Message the agent, or type / for skills')}
        value={text}
        onChange={setText}
        box={box}
        submitOn={SubmitOn.Enter}
        onSubmit={submit}
        onKey={onKey}
        pictures={pictures}
        note={
          a.coder || a.isStopped ? (
            modeName(mode)
          ) : (
            <>
              {modeName(mode) && <ModePicker mode={mode} onPick={onMode} />}
              <ModelPicker model={model || (a.model ? modelName(a.model) : '')} effort={effort} isBlocked={a.state === State.Needs} onPick={onModel} />
            </>
          )
        }
        send={{
          label: 'Send',
          isBlocked: pictures.isAdding,
          idle: isBusy && (
            <Button class="prompt-send" aria-label="Stop this turn" title="Stop this turn (Esc)" onClick={() => void stop()}>
              <Icon d={ICON.stop} size={13} width={2.2} />
            </Button>
          ),
        }}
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
