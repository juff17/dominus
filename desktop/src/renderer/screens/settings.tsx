import { useEffect, useRef, useState } from 'preact/hooks'
import { Screen, ask, go, messageOf, saveSettings, say, useNav } from '../api.ts'
import type { SettingsRow } from '../../../../backend/services/settings/api.ts'
import { actOn, send, useGot, useGotCurrent } from '../endpoints.ts'
import { useAdjust } from '../effects.ts'
import { Banner, Check, RemoveButton, Row } from '../parts.tsx'
import { Tone } from '../states.ts'
import { ReadError } from '../readerror.tsx'
import { Chevron, ICON } from '../icons.tsx'
import { Empty, Pick, Search, Switch, autoFocus } from '../ui.tsx'
import { JiraLoginRow } from './jira.tsx'
import { ForgeLoginRow } from './logins.tsx'
import { FolderField } from './folderfield.tsx'
import { EnvironmentsPanel } from './environments.tsx'
import { moveRule } from '../rules.ts'
import { keptBy } from '../unsent.ts'
import { BoardPicker, loadBoards } from './boardpicker.tsx'
import { ReplacementList } from './replacements.tsx'
import { SettingHead, SettingRow, useSaving } from './settingrow.tsx'
import { SpeechModelRow } from './speechmodel.tsx'
import { FieldDefaultsSetting, TeamSetting } from './choicepick.tsx'
import { Button, IconButton } from '../button.tsx'

const Look = { Radio: 'radio', Menu: 'menu' } as const
type Look = (typeof Look)[keyof typeof Look]
type Item = SettingsRow
type Choice = NonNullable<Item['choices']>[number]

const PROMPT_NAME: Record<string, string> = { general: 'Your instructions for every agent', flags: 'What needs a person', task: 'Your instructions', 'todo-handoff': 'Your instructions for a todo', ticket: 'Your instructions for a ticket', review: 'Your instructions for a reviewer', logs: 'Your instructions for the logs chat' }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const withoutBareHeads = (rows: Item[]): Item[] => rows.filter((r, i) => !r.head || (i + 1 < rows.length && !rows[i + 1].head))

export function Settings() {
  const { route } = useNav()
  const { data, error } = useGotCurrent('GET /v1/settings')
  const [q, setQ] = useState('')
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  if (!data) return error ? <ReadError what="the settings" why={error} /> : <Empty>Reading the settings…</Empty>
  const ql = q.toLowerCase()
  const sec = data.sections.find(s => s.id === route.id) ?? data.sections[0]
  const values = new Map(data.sections.flatMap(s => s.rows.flatMap(r => (r.key ? [[r.key, r.value] as const] : []))))
  const shown = (r: Item) => !r.hidden && (!r.when || values.get(r.when) !== false)
  const hits = ql ? data.sections.flatMap(s => s.rows.filter(r => r.key && shown(r) && `${r.label} ${r.sub} ${r.key}`.toLowerCase().includes(ql)).map(r => ({ s, r }))) : []
  const change = async (key: string, value: unknown, refused = () => {}): Promise<boolean> => {
    const r = await saveSettings({ [key]: value })
    const res = messageOf(r)
    if (!res.isOk) say(res)
    if (!res.isOk && r.status !== 0) refused()
    return res.isOk
  }
  const resetAll = async () => {
    if (!(await ask('Put every setting back to its default? Your instructions and your rules in Automations are kept.', 'Reset all', true))) return
    await actOn('DELETE /v1/settings')
  }
  return (
    <div class="page">
      <aside class="side setting-nav" aria-label="Sections">
        <Search label="Filter settings" value={q} onInput={setQ} />
        {data.sections.map((s, i) => {
          const g = s.group ?? ''
          const showGroup = g && g !== data.sections[i - 1]?.group
          const isClosed = g ? !!closed[g] : false
          return (
            <>
              {showGroup && (
                <button type="button" key={`g:${g}`} class="link side-label setting-group" aria-expanded={!isClosed} onClick={() => setClosed(c => ({ ...c, [g]: !c[g] }))}>
                  <Chevron isShut={isClosed} size={12} />
                  {g}
                </button>
              )}
              {!isClosed && (
                <Row key={s.id} isLine isMenu class="plain" isOn={!ql && s.id === sec.id} data-section={s.id} onClick={() => (setQ(''), go({ screen: Screen.Settings, id: s.id }))}>
                  {s.name}
                </Row>
              )}
            </>
          )
        })}
      </aside>
      <main class="main stack setting-main" aria-label={ql ? 'Search results' : sec.name}>
        {ql ? (
          <>
            <h2 class="pane-title">Settings with “{q}”</h2>
            {hits.map(({ s, r }) => (
              <ValueRow key={`${s.id}:${r.key}`} r={r} where={s.name} change={change} />
            ))}
            {!hits.length && <Empty>No setting matches “{q}”.</Empty>}
          </>
        ) : (
          <>
            <h2 class="pane-title">{sec.name}</h2>
            <span class="sub setting-about">{sec.where || 'Every part of Dominus reads the same file, so a change here shows everywhere at once.'}</span>
            {withoutBareHeads(sec.rows.filter(shown)).map((r, i) =>
              r.head ? (
                <SettingHead key={`h${i}`} name={r.head} sub={r.sub} />
              ) : r.key ? (
                <ValueRow key={r.key} r={r} change={change} />
              ) : r.prompt ? (
                <PromptRow key={`p:${r.prompt}`} id={r.prompt} label={PROMPT_NAME[r.prompt] ?? 'Your instructions'} />
              ) : r.login === 'gh' || r.login === 'glab' ? (
                <ForgeLoginRow key={`${r.login}-login`} cli={r.login} label={r.label ?? 'Login'} sub={r.sub ?? ''} />
              ) : r.login === 'jira' ? (
                <JiraLoginRow key="jira-login" label={r.label ?? 'Jira login'} sub={r.sub ?? ''} />
              ) : r.picker === 'board' ? (
                <BoardRow key="board" label={r.label ?? 'Board'} sub={r.sub ?? ''} id={String(values.get('jira.board') ?? '')} name={String(values.get('jira.boardName') ?? '')} />
              ) : r.picker === 'speechModel' ? (
                <SpeechModelRow key="speech-model" label={r.label ?? 'Speech model'} sub={r.sub ?? ''} />
              ) : null,
            )}
            {sec.id === 'general' && (
              <>
                <SettingHead name="Reset" />
                <SettingRow data={{ 'data-setting-fact': 'reset' }} label="Reset to defaults" sub="Every setting in every section back to its default. Your instructions and your rules in Automations are kept.">
                  <Button kind="danger" onClick={() => void resetAll()}>
                    Reset all settings
                  </Button>
                </SettingRow>
              </>
            )}
          </>
        )}
        {sec.rows.some(r => r.picker === 'environments') && (
          <div hidden={ql !== ''}>
            <EnvironmentsPanel isHidden={ql !== ''} />
          </div>
        )}
      </main>
    </div>
  )
}

function ValueRow({ r, where, change }: { r: Item; where?: string; change: (k: string, v: unknown, refused?: () => void) => Promise<boolean> }) {
  const key = r.key as string
  const note = r.note && <Banner>{r.note}</Banner>
  return (
    <SettingRow data={{ 'data-setting': key }} label={r.label ?? key} sub={r.sub} where={where} more={note}>
      <div class="setting-control">
        <Control r={r} change={(v, refused) => change(key, v, refused)} />
      </div>
    </SettingRow>
  )
}

function Control({ r, change }: { r: Item; change: (v: unknown, refused?: () => void) => Promise<boolean> }) {
  const asText = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v === undefined || v === null || (r.none && v === 0) ? '' : String(v))
  const [text, setText] = useState(() => asText(r.value))
  useAdjust(() => setText(asText(r.value)), [JSON.stringify(r.value)])
  const label = r.label ?? r.key ?? ''
  if (r.key === 'dictation.words') return <ReplacementList label={label} value={Array.isArray(r.value) ? (r.value as string[]) : []} change={change} />
  if (r.key === 'jira.teamId') return <TeamSetting label={label} none={r.empty ?? ''} value={String(r.value ?? '')} change={change} />
  if (r.key === 'jira.fieldDefaults') return <FieldDefaultsSetting none={r.empty ?? ''} value={Array.isArray(r.value) ? r.value.map(String) : []} change={change} />
  if (r.type === 'bool') return <Switch label={label} on={Boolean(r.value)} onChange={v => void change(v)} />
  if (r.type === 'skill' && r.choices) return <SettingPick label={label} look={r.look} value={String(r.value)} choices={r.choices} onChange={v => void pickSkill(r, v, change)} />
  if (r.type === 'choice' && r.choices) return <SettingPick label={label} look={r.look} value={String(r.value)} choices={r.choices} onChange={v => void change(v)} />
  if (r.type === 'number' && r.look && r.min !== undefined && r.max !== undefined) {
    const step = r.step || 1
    const values = Array.from({ length: Math.floor((r.max - r.min) / step) + 1 }, (_, i) => String((r.min as number) + i * step))
    return <SettingPick label={label} look={r.look} value={String(r.value)} choices={values.map(v => ({ value: v, label: r.unit ? `${v} ${r.unit}` : v }))} onChange={v => void change(Number(v))} />
  }
  if (r.type === 'flags' && r.choices) {
    const on = new Set(Array.isArray(r.value) ? (r.value as string[]) : [])
    return (
      <div class="setting-checks">
        {r.choices.map(c => (
          <Check key={c.value} on={on.has(c.value)} onChange={v => void change(r.choices?.map(x => x.value).filter(x => (x === c.value ? v : on.has(x))))}>
            {c.label}
          </Check>
        ))}
      </div>
    )
  }
  if (r.type === 'list' || r.type === 'hosts') return <ListControl r={r} label={label} change={change} />
  if (r.type === 'order' && r.choices) return <OrderControl label={label} choices={r.choices} value={r.value} change={change} />
  const isList = Array.isArray(r.default)
  const put = (v: unknown) => {
    if (same(v, r.value)) return
    void change(v, () => setText(asText(r.value)))
  }
  if (r.type === 'file')
    return (
      <div class="setting-file">
        <FolderField label={label} placeholder={r.empty} value={text} onChange={setText} onDone={put} files={r.dir ? undefined : r.exec ? 'exec' : 'any'} />
      </div>
    )
  const save = () => {
    const v = isList ? text.split(',').map(s => s.trim()).filter(Boolean) : r.type === 'number' ? (r.none && text.trim() === '' ? 0 : Number(text)) : text
    if (r.type === 'number' && ((text.trim() === '' && !r.none) || !Number.isFinite(v))) {
      say({ isOk: false, message: `${label} takes a number` })
      setText(asText(r.value))
      return
    }
    put(v)
  }
  return (
    <form
      class="setting-typed"
      onSubmit={e => {
        e.preventDefault()
        save()
      }}
    >
      <input aria-label={label} class={`field mono${r.type === 'number' ? ' short' : ''}`} placeholder={r.empty ?? ''} value={text} onInput={e => setText((e.target as HTMLInputElement).value)} onBlur={save} />
      {r.unit && <span class="sub">{r.unit}</span>}
    </form>
  )
}

async function pickSkill(r: Item, v: string, change: (v: unknown) => Promise<boolean>): Promise<void> {
  const leaving = v !== r.default && r.value === r.default
  if (leaving && r.warn && !(await ask(r.warn, 'Use my skill'))) return
  await change(v)
}

function SettingPick({ label, look, value, choices, onChange }: { label: string; look?: Look; value: string; choices: Choice[]; onChange: (v: string) => void }) {
  return <Pick label={label} value={value} options={choices.map(c => c.value)} names={Object.fromEntries(choices.map(c => [c.value, c.label]))} onChange={onChange} menu={look === Look.Menu} end />
}

const ADD: Record<string, string> = { 'monitors.githubHosts': 'Add a host', 'monitors.gitlabHosts': 'Add a host', 'monitors.pipelines.projects': 'Add a project', 'monitors.pipelines.refs': 'Add a branch or tag', 'logs.contexts': 'Add a context' }

function ListControl({ r, label, change }: { r: Item; label: string; change: (v: unknown) => Promise<boolean> }) {
  const items = Array.isArray(r.value) ? (r.value as string[]) : []
  const keep = new Set(r.keep ?? [])
  const [isSaving, put] = useSaving(change)
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const isTyping = useRef(false)
  const start = () => {
    isTyping.current = true
    setAdding(true)
  }
  const stop = () => {
    isTyping.current = false
    setText('')
    setAdding(false)
  }
  const add = async () => {
    if (!isTyping.current) return
    const v = text.trim()
    if (!v || items.includes(v)) return stop()
    if (!isSaving && (await put([...items, v]))) stop()
  }
  return (
    <ul class="chips" aria-label={label}>
      {items.map(x => (
        <li key={x} class="chip-edit mono">
          {x}
          {!keep.has(x) && <RemoveButton isSmall label={`Remove ${x}`} disabled={isSaving} onClick={() => void put(items.filter(y => y !== x))} />}
        </li>
      ))}
      <li>
        {adding ? (
          <form
            onSubmit={e => {
              e.preventDefault()
              void add()
            }}
          >
            <input aria-label={`New ${label}`} class="field mono" ref={autoFocus} placeholder="Type one, then Enter" value={text} onInput={e => setText((e.target as HTMLInputElement).value)} onBlur={() => void add()} onKeyDown={e => e.key === 'Escape' && stop()} />
          </form>
        ) : (
          <Button icon={ICON.plus} onClick={start}>
            {ADD[r.key ?? ''] ?? 'Add'}
          </Button>
        )}
      </li>
    </ul>
  )
}

function BoardRow({ label, sub, id, name }: { label: string; sub: string; id: string; name: string }) {
  const [picking, setPicking] = useState(false)
  useEffect(() => void loadBoards(), [])
  return (
    <SettingRow data={{ 'data-setting-fact': 'board' }} label={label} sub={sub}>
      <span class={name ? undefined : 'sub'}>{name || (id ? `Board ${id}` : 'Not chosen')}</span>
      <Button onClick={() => setPicking(true)}>
        Choose a board
      </Button>
      {picking && <BoardPicker close={() => setPicking(false)} />}
    </SettingRow>
  )
}

const Saving = { No: 'no', Failed: 'failed', UnderWay: 'underWay', Done: 'done' } as const
type Saving = (typeof Saving)[keyof typeof Saving]
const bodies = keptBy<{ body: string; saving: Saving }>('saving your instructions', b => b.saving === Saving.No || b.saving === Saving.Failed)

function PromptRow({ id, label }: { id: string; label: string }) {
  const { data, error } = useGot('GET /v1/prompts')
  const p = data?.prompts.find(x => x.id === id)
  bodies.useChanges()
  const typed = bodies.get(id)
  const body = typed?.body ?? p?.body ?? ''
  const [hasFailed, setFailed] = useState(typed !== undefined)
  useAdjust(() => {
    if (typed && (typed.saving === Saving.Done || typed.body === p?.body)) bodies.delete(id)
  }, [p?.body])
  const type = (next: string) => (next === p?.body ? bodies.delete(id) : bodies.set(id, { body: next, saving: Saving.No }))
  const save = async () => {
    if (!p || body === p.body || typed?.saving === Saving.UnderWay || typed?.saving === Saving.Done) return
    bodies.set(id, { body, saving: Saving.UnderWay })
    const res = messageOf(await send('PUT /v1/prompts/{promptId}', { promptId: id }, { body }))
    const now = bodies.get(id)
    if (now?.saving === Saving.UnderWay && now.body === body) bodies.set(id, { body, saving: res.isOk ? Saving.Done : Saving.Failed })
    setFailed(!res.isOk)
    if (!res.isOk) say(res)
  }
  const reset = async () => {
    const res = messageOf(await send('DELETE /v1/prompts/{promptId}', { promptId: id }))
    if (!res.isOk) return say(res)
    bodies.delete(id)
  }
  const where = p ? p.custom ? <span class="mono">{p.path}</span> : 'Using the default.' : error ? '' : 'Reading your instructions…'
  const resetButton = p?.custom && (
    <Button onClick={() => void reset()}>
      Reset to default
    </Button>
  )
  return (
    <SettingRow
      isStacked
      data={{ 'data-prompt': id }}
      label={label}
      sub={
        <>
          {id === 'flags' ? 'What agents flag. New agents get it while flags are on.' : 'Added to the system prompt of each new agent.'} {where}
        </>
      }
      more={
        !p && error ? (
          <ReadError isBare what="your instructions" why={error} />
        ) : (
          hasFailed &&
          p?.body !== body &&
          typed?.saving !== Saving.Done && (
            <Banner tone={Tone.Warn} role="status">
              <span class="banner-row">
                <span class="grow">Not saved yet. What you wrote is still here.</span>
                <Button onClick={() => void save()}>
                  Save again
                </Button>
              </span>
            </Banner>
          )
        )
      }
      aside={resetButton}
    >
      <textarea class="textarea mono" aria-label={`${label} text`} disabled={!p} rows={Math.min(14, Math.max(4, body.split('\n').length + 1))} placeholder="Nothing added" value={body} onInput={e => type((e.target as HTMLTextAreaElement).value)} onBlur={() => void save()} />
    </SettingRow>
  )
}

function OrderControl({ label, choices, value, change }: { label: string; choices: Choice[]; value: unknown; change: (v: unknown) => Promise<boolean> }) {
  const saved = Array.isArray(value) ? (value as string[]) : []
  const list = saved.length === choices.length ? saved : choices.map(c => c.value)
  const nameOf = (v: string) => choices.find(c => c.value === v)?.label ?? v
  return (
    <ol aria-label={label} class="setting-order">
      {list.map((v, i) => (
        <li key={v} data-order={v}>
          <span class="mono sub">{i + 1}</span>
          <b class="grow">{nameOf(v)}</b>
          <IconButton icon={ICON.up} label={`Move ${nameOf(v)} up`} disabled={i === 0} onClick={() => void change(moveRule(list, i, -1))} />
          <IconButton icon={ICON.down} label={`Move ${nameOf(v)} down`} disabled={i === list.length - 1} onClick={() => void change(moveRule(list, i, 1))} />
        </li>
      ))}
    </ol>
  )
}
