import { useEffect, useState } from 'preact/hooks'
import { Screen, act, ask, call, enc, go, messageOf, say, useApi, useNav } from '../api.ts'
import { Chevron, Empty, Pick, Search, Switch } from '../ui.tsx'
import { JiraLoginRow } from './jira.tsx'
import { ForgeLoginRow } from './logins.tsx'
import { FolderField } from './folderfield.tsx'
import { EnvironmentsPanel } from './environments.tsx'
import { moveRule } from '../rules.ts'
import { BoardPicker, loadBoards } from './boardpicker.tsx'
import { ReplacementList } from './replacements.tsx'
import { SpeechModelRow } from './speechmodel.tsx'
import { FieldDefaultsSetting, TeamSetting } from './choicepick.tsx'

type Choice = { value: string; label: string }
const Look = { Radio: 'radio', Menu: 'menu' } as const
type Look = (typeof Look)[keyof typeof Look]
type Row = {
  key?: string
  head?: string
  label?: string
  sub?: string
  note?: string
  type?: 'bool' | 'choice' | 'number' | 'text' | 'file' | 'list' | 'hosts' | 'flags' | 'order' | 'prompt' | 'skill' | string
  choices?: Choice[]
  look?: Look
  min?: number
  step?: number
  max?: number
  unit?: string
  empty?: string
  dir?: boolean
  exec?: boolean
  default?: unknown
  value?: unknown
  prompt?: string
  login?: string
  picker?: string
  hidden?: boolean
  none?: boolean
  keep?: string[]
  when?: string
  warn?: string
}
type View = { sections: { id: string; group?: string; name: string; where: string; rows: Row[] }[] }
type Prompt = { id: string; path: string; body: string; default: string; custom: boolean }

const PROMPT_NAME: Record<string, string> = { general: 'Your instructions for every agent', flags: 'What needs a person', task: 'Your instructions', 'todo-handoff': 'Your instructions for a todo', ticket: 'Your instructions for a ticket', review: 'Your instructions for a reviewer', test: 'Your instructions for a tester', logs: 'Your instructions for the logs chat' }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function Settings() {
  const { route } = useNav()
  const { data, reload } = useApi<View>('/v1/settings')
  const [q, setQ] = useState('')
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  if (!data) return <Empty>Reading settings…</Empty>
  const ql = q.toLowerCase()
  const sec = data.sections.find(s => s.id === route.id) ?? data.sections[0]
  const values = new Map(data.sections.flatMap(s => s.rows.flatMap(r => (r.key ? [[r.key, r.value] as const] : []))))
  const shown = (r: Row) => !r.hidden && (!r.when || values.get(r.when) !== false)
  const hits = ql ? data.sections.flatMap(s => s.rows.filter(r => r.key && shown(r) && `${r.label} ${r.sub} ${r.key}`.toLowerCase().includes(ql)).map(r => ({ s, r }))) : []
  const change = async (key: string, value: unknown): Promise<boolean> => {
    const reply = await call('PATCH', '/v1/settings', { [key]: value })
    const res = messageOf(reply)
    if (!res.isOk) say(res)
    reload()
    return res.isOk
  }
  const resetAll = async () => {
    if (!(await ask('Put every setting back to its default? Your instructions and your rules in Automations are kept.', 'Reset all', true))) return
    await act('DELETE', '/v1/settings')
    reload()
  }
  return (
    <div class="page">
      <aside class="side" aria-label="Sections" style={{ width: 250, padding: '18px 12px', gap: 4 }}>
        <h1 style={{ margin: '0 6px 8px' }}>Settings</h1>
        <Search label="Search settings" placeholder="Search every setting" value={q} onInput={setQ} />
        <div style={{ height: 6 }} />
        {data.sections.map((s, i) => {
          const on = !ql && s.id === sec.id
          const g = s.group ?? ''
          const showGroup = g && g !== data.sections[i - 1]?.group
          const isClosed = g ? !!closed[g] : false
          return (
            <>
              {showGroup && (
                <button
                  type="button"
                  key={`g:${g}`}
                  class="link"
                  aria-expanded={!isClosed}
                  onClick={() => setClosed(c => ({ ...c, [g]: !c[g] }))}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', marginTop: i ? 8 : 0, padding: `${i ? 10 : 4}px 8px 4px`, borderTop: i ? '1px solid var(--hairline)' : undefined, fontSize: 'var(--text-xs)', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--accent)' }}
                >
                  <span style={{ fontSize: 'var(--text-xs)', width: 10 }}>{isClosed ? '▸' : '▾'}</span>
                  {g}
                </button>
              )}
              {!isClosed && (
                <button type="button" key={s.id} class="link sec" aria-current={on ? 'page' : undefined} data-section={s.id} onClick={() => (setQ(''), go({ screen: Screen.Settings, id: s.id }))} style={{ display: 'flex', alignItems: 'center', height: 30, padding: '0 10px 0 20px', borderRadius: 'var(--radius-md)', background: on ? 'var(--selected)' : 'transparent', color: on ? 'var(--fg)' : 'var(--sub)', fontWeight: on ? 600 : 500 }}>
                  {s.name}
                </button>
              )}
            </>
          )
        })}
      </aside>
      <main class="main stack" aria-label={ql ? 'Search results' : sec.name} style={{ overflow: 'auto', gap: 4 }}>
        {ql ? (
          <>
            <h2 style={{ fontSize: 'var(--text-xl)' }}>Settings with “{q}”</h2>
            {hits.map(({ s, r }) => (
              <SettingRow key={`${s.id}:${r.key}`} r={r} where={s.name} change={change} />
            ))}
            {!hits.length && <Empty>No setting has that in it.</Empty>}
          </>
        ) : (
          <>
            <h2 style={{ fontSize: 'var(--text-xl)' }}>{sec.name}</h2>
            <span class="sub" style={{ marginBottom: 10 }}>
              {sec.where || 'Every part of Dominus reads the same file, so a change here shows everywhere at once.'}
            </span>
            {sec.rows.filter(shown).map((r, i) =>
              r.head ? (
                <div key={`h${i}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <h3 style={{ marginTop: 22, paddingBottom: 2, fontSize: 'var(--text-lg)', fontWeight: 700, color: 'var(--accent)' }}>{r.head}</h3>
                  {r.sub && (
                    <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
                      <Rich text={r.sub} />
                    </span>
                  )}
                </div>
              ) : r.key ? (
                <SettingRow key={r.key} r={r} change={change} />
              ) : r.prompt ? (
                <PromptRow key={`p${i}`} id={r.prompt} label={PROMPT_NAME[r.prompt] ?? 'Your instructions'} />
              ) : r.login === 'gh' || r.login === 'glab' ? (
                <ForgeLoginRow key={`${r.login}-login`} cli={r.login} label={r.label ?? 'Login'} sub={r.sub ?? ''} />
              ) : r.login === 'jira' ? (
                <JiraLoginRow key="jira-login" label={r.label ?? 'Jira login'} sub={r.sub ?? ''} />
              ) : r.picker === 'board' ? (
                <BoardRow key="board" label={r.label ?? 'Board'} sub={r.sub ?? ''} id={String(values.get('jira.board') ?? '')} name={String(values.get('jira.boardName') ?? '')} reload={reload} />
              ) : r.picker === 'speechModel' ? (
                <SpeechModelRow key="speech-model" label={r.label ?? 'Speech model'} sub={r.sub ?? ''} />
              ) : r.picker === 'environments' ? (
                <EnvironmentsPanel key="environments" />
              ) : null,
            )}
            {sec.id === 'general' && (
              <>
                <h3 style={{ marginTop: 22, paddingBottom: 2, fontSize: 'var(--text-lg)', fontWeight: 700, color: 'var(--accent)' }}>Reset</h3>
                <div data-setting-fact="reset" style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '12px 0', borderBottom: '1px solid var(--hairline)' }}>
                  <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <b style={{ fontWeight: 600 }}>Reset to defaults</b>
                    <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
                      Every setting in every section back to its default. Your instructions and your rules in Automations are kept.
                    </span>
                  </div>
                  <button type="button" class="b b-danger" onClick={() => void resetAll()}>
                    Reset all settings
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </main>
    </div>
  )
}

function SettingRow({ r, where, change }: { r: Row; where?: string; change: (k: string, v: unknown) => Promise<boolean> }) {
  const key = r.key as string
  return (
    <div data-setting={key} style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '12px 0', borderBottom: '1px solid var(--hairline)' }}>
      <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
          <b style={{ fontWeight: 600 }}>{r.label}</b>
          {where && <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>{where}</span>}
        </span>
        {r.sub && (
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            <Rich text={r.sub} />
          </span>
        )}
        {r.note && (
          <span class="note">
            <Rich text={r.note} />
          </span>
        )}
      </div>
      <div style={{ flexShrink: 0, maxWidth: '55%' }}>
        <Control r={r} change={v => change(key, v)} />
      </div>
    </div>
  )
}

function Control({ r, change }: { r: Row; change: (v: unknown) => Promise<boolean> }) {
  const [text, setText] = useState('')
  const asText = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v === undefined || v === null || (r.none && v === 0) ? '' : String(v))
  useEffect(() => setText(asText(r.value)), [JSON.stringify(r.value)])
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
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        {r.choices.map(c => (
          <Switch key={c.value} label={c.label} on={on.has(c.value)} onChange={v => void change(r.choices?.map(x => x.value).filter(x => (x === c.value ? v : on.has(x))))}>
            {c.label}
          </Switch>
        ))}
      </div>
    )
  }
  if (r.type === 'list' || r.type === 'hosts') return <ListControl r={r} label={label} change={change} />
  if (r.type === 'order' && r.choices) return <OrderControl label={label} choices={r.choices} value={r.value} change={change} />
  const isList = Array.isArray(r.default)
  const put = (v: unknown) => {
    if (same(v, r.value)) return
    void change(v).then(took => {
      if (!took) setText(asText(r.value))
    })
  }
  if (r.type === 'file')
    return (
      <div style={{ width: 300, maxWidth: '100%' }}>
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
      style={{ display: 'flex', alignItems: 'center', gap: 8 }}
      onSubmit={e => {
        e.preventDefault()
        save()
      }}
    >
      <input aria-label={label} class="field mono" placeholder={r.empty ?? ''} value={text} onInput={e => setText((e.target as HTMLInputElement).value)} onBlur={save} style={{ width: r.type === 'number' ? 100 : 280, outline: 'none', fontSize: 'var(--text-sm)' }} />
      {r.unit && (
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          {r.unit}
        </span>
      )}
    </form>
  )
}

async function pickSkill(r: Row, v: string, change: (v: unknown) => Promise<boolean>): Promise<void> {
  const leaving = v !== r.default && r.value === r.default
  if (leaving && r.warn && !(await ask(r.warn, 'Use my skill'))) return
  await change(v)
}

function SettingPick({ label, look, value, choices, onChange }: { label: string; look?: Look; value: string; choices: Choice[]; onChange: (v: string) => void }) {
  return <Pick label={label} value={value} options={choices.map(c => c.value)} names={Object.fromEntries(choices.map(c => [c.value, c.label]))} onChange={onChange} menu={look === Look.Menu} end />
}

function ListControl({ r, label, change }: { r: Row; label: string; change: (v: unknown) => Promise<boolean> }) {
  const items = Array.isArray(r.value) ? (r.value as string[]) : []
  const keep = new Set(r.keep ?? [])
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const stop = () => (setText(''), setAdding(false))
  const add = async () => {
    const v = text.trim()
    if (!v || items.includes(v)) return stop()
    if (await change([...items, v])) stop()
  }
  return (
    <ul class="chips" aria-label={label}>
      {items.map(x => (
        <li key={x} class="chip mono">
          {x}
          {!keep.has(x) && (
            <button type="button" class="chip-x" aria-label={`Remove ${x}`} onClick={() => void change(items.filter(y => y !== x))}>
              ×
            </button>
          )}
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
          <input
            aria-label={`New ${label}`}
            class="field mono"
            ref={el => el?.focus()}
            placeholder="Type one, then Enter"
            value={text}
            onInput={e => setText((e.target as HTMLInputElement).value)}
            onBlur={() => void add()}
            onKeyDown={e => e.key === 'Escape' && stop()}
            style={{ width: 'calc(20ch + 26px)', height: 26, outline: 'none', fontSize: 'var(--text-sm)' }}
          />
        </form>
      ) : (
        <button type="button" class="b b-line" onClick={() => setAdding(true)}>
          + Add
        </button>
      )}
      </li>
    </ul>
  )
}

// Descriptions put each line on its own line, and **text** in bold.
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => (
        <span key={i} style={{ display: 'block' }}>
          {line.split(/\*\*(.+?)\*\*/).map((part, j) => (j % 2 ? <b key={j} style={{ fontWeight: 600, color: 'var(--soft)' }}>{part}</b> : part))}
        </span>
      ))}
    </>
  )
}

function BoardRow({ label, sub, id, name, reload }: { label: string; sub: string; id: string; name: string; reload: () => void }) {
  const [picking, setPicking] = useState(false)
  useEffect(() => void loadBoards(), [])
  return (
    <div data-setting-fact="board" style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '12px 0', borderBottom: '1px solid var(--hairline)' }}>
      <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <b style={{ fontWeight: 600 }}>{label}</b>
        {sub && (
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            <Rich text={sub} />
          </span>
        )}
      </div>
      <span class={name ? undefined : 'sub'} style={{ fontSize: 'var(--text-md)' }}>
        {name || (id ? `Board ${id}` : 'Not chosen')}
      </span>
      <button type="button" class="b b-line" onClick={() => setPicking(true)}>
        Pick a board…
      </button>
      {picking && <BoardPicker close={() => (setPicking(false), reload())} />}
    </div>
  )
}

function PromptRow({ id, label }: { id: string; label: string }) {
  const { data, reload } = useApi<{ prompts: Prompt[] }>('/v1/prompts')
  const p = data?.prompts.find(x => x.id === id)
  const [body, setBody] = useState('')
  useEffect(() => setBody(p?.body ?? ''), [p?.body])
  const save = async () => {
    if (!p || body === p.body) return
    const res = messageOf(await call('PUT', `/v1/prompts/${enc(id)}`, { body }))
    if (!res.isOk) {
      say(res)
      setBody(p.body)
    }
    reload()
  }
  const reset = async () => {
    const res = messageOf(await call('DELETE', `/v1/prompts/${enc(id)}`))
    if (!res.isOk) say(res)
    reload()
  }
  return (
    <div data-prompt={id} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 0', borderBottom: '1px solid var(--hairline)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <b style={{ fontWeight: 600 }}>{label}</b>
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            {id === 'flags' ? 'What agents flag. New agents get it while flags are on.' : 'Added to the system prompt of each new agent.'} {p?.custom ? <span class="mono">{p.path}</span> : 'Using the default.'}
          </span>
        </div>
        {p?.custom && (
          <button type="button" class="b b-line" onClick={() => void reset()}>
            Reset to default
          </button>
        )}
      </div>
      <textarea class="textarea mono" aria-label={`${label} text`} rows={Math.min(14, Math.max(4, body.split('\n').length + 1))} placeholder="Nothing added" value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} onBlur={() => void save()} style={{ fontSize: 'var(--text-sm)' }} />
    </div>
  )
}

function OrderControl({ label, choices, value, change }: { label: string; choices: Choice[]; value: unknown; change: (v: unknown) => Promise<boolean> }) {
  const saved = Array.isArray(value) ? (value as string[]) : []
  const list = saved.length === choices.length ? saved : choices.map(c => c.value)
  const nameOf = (v: string) => choices.find(c => c.value === v)?.label ?? v
  return (
    <ol aria-label={label} style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 220 }}>
      {list.map((v, i) => (
        <li key={v} data-order={v} style={{ display: 'flex', alignItems: 'center', gap: 10, height: 36, padding: '0 4px 0 12px', borderRadius: 'var(--radius-md)', background: 'var(--sunken)', border: '1px solid var(--raised)' }}>
          <span class="mono" style={{ width: 14, fontSize: 'var(--text-sm)', fontWeight: 700, color: 'var(--accent)' }}>
            {i + 1}
          </span>
          <span class="grow" style={{ fontWeight: 600 }}>
            {nameOf(v)}
          </span>
          <button type="button" class="icon-btn" aria-label={`Move ${nameOf(v)} up`} disabled={i === 0} onClick={() => void change(moveRule(list, i, -1))}>
            <Chevron up />
          </button>
          <button type="button" class="icon-btn" aria-label={`Move ${nameOf(v)} down`} disabled={i === list.length - 1} onClick={() => void change(moveRule(list, i, 1))}>
            <Chevron />
          </button>
        </li>
      ))}
    </ol>
  )
}
