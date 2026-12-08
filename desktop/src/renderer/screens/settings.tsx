// Settings: every setting dominusd has, from its one file. A change here
// shows in the tray at once.

import { useEffect, useState } from 'preact/hooks'
import { act, ask, call, enc, go, messageOf, say, useApi, useNav } from '../api.ts'
import { Empty, Search, Seg, Switch } from '../ui.tsx'

type Choice = { value: string; label: string }
type Row = {
  key?: string
  head?: string
  label?: string
  sub?: string
  type?: 'bool' | 'choice' | 'number' | 'text' | 'file' | 'list' | 'hosts' | 'flags' | 'prompt' | string
  choices?: Choice[]
  min?: number
  max?: number
  empty?: string
  default?: unknown
  value?: unknown
  prompt?: string
  // Rows to read, not change here: a key that lives in .env (its value is
  // never sent), and a fixed fact such as the tray's shortcut.
  env?: string
  fixed?: string
  // The on/off setting that has to be on for this row to show (a forge's hosts).
  when?: string
}
type View = { sections: { id: string; group?: string; name: string; where: string; rows: Row[] }[] }
type Prompt = { id: string; path: string; body: string }

const PROMPT_NAME: Record<string, string> = { task: 'Your instructions', 'todo-handoff': 'Your instructions for a todo', ticket: 'Your instructions for a ticket', review: 'Your instructions for a reviewer', test: 'Your instructions for a tester' }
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
  const shown = (r: Row) => !r.when || values.get(r.when) !== false
  const hits = ql ? data.sections.flatMap(s => s.rows.filter(r => r.key && shown(r) && `${r.label} ${r.sub} ${r.key}`.toLowerCase().includes(ql)).map(r => ({ s, r }))) : []
  // Whether dominusd took it.
  const change = async (key: string, value: unknown): Promise<boolean> => {
    const res = messageOf(await call('PATCH', '/v1/settings', { [key]: value }))
    if (!res.isOk) say(res)
    reload()
    return res.isOk
  }
  // One reset for everything, in General, in place of one on every row.
  const resetAll = async () => {
    if (!(await ask('Put every setting back to its default? The tray and this app both change at once. Your instructions are kept.', 'Reset all', true))) return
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
                  style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', marginTop: i ? 8 : 0, padding: `${i ? 10 : 4}px 8px 4px`, borderTop: i ? '1px solid #1d2120' : undefined, fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--patina)' }}
                >
                  <span style={{ fontSize: 10, width: 10 }}>{isClosed ? '▸' : '▾'}</span>
                  {g}
                </button>
              )}
              {!isClosed && (
                <button type="button" key={s.id} class="link sec" aria-current={on ? 'page' : undefined} data-section={s.id} onClick={() => (setQ(''), go({ screen: 'settings', id: s.id }))} style={{ display: 'flex', alignItems: 'center', height: 30, padding: '0 10px 0 20px', borderRadius: 8, background: on ? '#1f2625' : 'transparent', color: on ? 'var(--text)' : 'var(--subtext0)', fontWeight: on ? 600 : 500 }}>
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
            <h2 style={{ fontSize: 18 }}>Settings with “{q}”</h2>
            {hits.map(({ s, r }) => (
              // A setting can show in two sections (an alias): one key each.
              <SettingRow key={`${s.id}:${r.key}`} r={r} where={s.name} change={change} />
            ))}
            {!hits.length && <Empty>No setting has that in it.</Empty>}
          </>
        ) : (
          <>
            <h2 style={{ fontSize: 18 }}>{sec.name}</h2>
            <span class="sub" style={{ marginBottom: 10 }}>
              {sec.where || 'The tray and this app read the same file, so a change here shows in both at once.'}
            </span>
            {sec.rows.filter(shown).map((r, i) =>
              r.head ? (
                <h3 key={`h${i}`} style={{ marginTop: 22, paddingBottom: 2, fontSize: 15, fontWeight: 700, color: 'var(--patina)' }}>
                  {r.head}
                </h3>
              ) : r.key ? (
                <SettingRow key={r.key} r={r} change={change} />
              ) : r.prompt ? (
                <PromptRow key={`p${i}`} id={r.prompt} label={PROMPT_NAME[r.prompt] ?? 'Your instructions'} />
              ) : r.env || r.fixed !== undefined ? (
                <div key={`f${i}`} data-setting-fact={r.env ?? r.label} style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '12px 0', borderBottom: '1px solid #1d2120' }}>
                  <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <b style={{ fontWeight: 600 }}>{r.label}</b>
                    {r.sub && (
                      <span class="sub" style={{ fontSize: 12 }}>
                        {r.sub}
                      </span>
                    )}
                  </div>
                  <span class="sub mono" style={{ fontSize: 12 }}>
                    {r.env ? `${r.env} in .env` : r.fixed}
                  </span>
                </div>
              ) : null,
            )}
            {sec.id === 'general' && (
              <>
                <h3 style={{ marginTop: 22, paddingBottom: 2, fontSize: 15, fontWeight: 700, color: 'var(--patina)' }}>Reset</h3>
                <div data-setting-fact="reset" style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '12px 0', borderBottom: '1px solid #1d2120' }}>
                  <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <b style={{ fontWeight: 600 }}>Reset to defaults</b>
                    <span class="sub" style={{ fontSize: 12 }}>
                      every setting in every section back to its default; your instructions are kept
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
    <div data-setting={key} style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '12px 0', borderBottom: '1px solid #1d2120' }}>
      <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
          <b style={{ fontWeight: 600 }}>{r.label}</b>
          {where && <span class="sub" style={{ fontSize: 11.5 }}>{where}</span>}
        </span>
        {r.sub && (
          <span class="sub" style={{ fontSize: 12 }}>
            {r.sub}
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
  const asText = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v))
  useEffect(() => setText(asText(r.value)), [JSON.stringify(r.value)])
  const label = r.label ?? r.key ?? ''
  if (r.type === 'bool') return <Switch label={label} on={Boolean(r.value)} onChange={v => void change(v)} />
  // Past six, a bar of choices wraps over lines: a list instead.
  if (r.type === 'choice' && r.choices && r.choices.length > 6)
    return (
      <select class="field" aria-label={label} value={String(r.value)} onChange={e => void change((e.target as HTMLSelectElement).value)}>
        {r.choices.map(c => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    )
  if (r.type === 'choice' && r.choices) return <Seg label={label} value={String(r.value)} options={r.choices.map(c => c.value)} names={Object.fromEntries(r.choices.map(c => [c.value, c.label]))} onChange={v => void change(v)} />
  if (r.type === 'number' && r.min !== undefined && r.max !== undefined && r.max - r.min <= 8) {
    const opts = Array.from({ length: r.max - r.min + 1 }, (_, i) => String((r.min as number) + i))
    return <Seg label={label} value={String(r.value)} options={opts} onChange={v => void change(Number(v))} />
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
  // Text, a file, a key, a list or hosts: typed, then saved.
  const isList = r.type === 'list' || r.type === 'hosts' || Array.isArray(r.default)
  const save = () => {
    const v = isList ? text.split(',').map(s => s.trim()).filter(Boolean) : r.type === 'number' ? Number(text) : text
    // Not a number: NaN goes out as null, which would wipe the setting.
    if (r.type === 'number' && (text.trim() === '' || !Number.isFinite(v))) {
      say({ isOk: false, message: `${label} takes a number` })
      setText(String(r.value ?? ''))
      return
    }
    // Refused, the field shows what's saved again: left as typed, leaving
    // it would send it again.
    if (!same(v, r.value))
      void change(v).then(took => {
        if (!took) setText(asText(r.value))
      })
  }
  return (
    <form
      style={{ display: 'flex', gap: 6 }}
      onSubmit={e => {
        e.preventDefault()
        save()
      }}
    >
      <input aria-label={label} class="field mono" placeholder={r.empty ?? ''} value={text} onInput={e => setText((e.target as HTMLInputElement).value)} onBlur={save} style={{ width: 280, outline: 'none', fontSize: 12 }} />
    </form>
  )
}

function PromptRow({ id, label }: { id: string; label: string }) {
  const { data } = useApi<{ prompts: Prompt[] }>('/v1/prompts')
  const p = data?.prompts.find(x => x.id === id)
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState('')
  useEffect(() => setBody(p?.body ?? ''), [p?.body])
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 0', borderBottom: '1px solid #1d2120' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <b style={{ fontWeight: 600 }}>{label}</b>
          <span class="sub" style={{ fontSize: 12 }}>
            Added to every new agent’s first prompt. <span class="mono">{p?.path}</span>
          </span>
        </div>
        <button type="button" class="b b-line" onClick={() => setOpen(o => !o)}>
          {open ? 'Close' : 'Edit'}
        </button>
      </div>
      {open && (
        <>
          <textarea class="textarea mono" aria-label={`${label} text`} rows={10} value={body} onInput={e => setBody((e.target as HTMLTextAreaElement).value)} style={{ fontSize: 12 }} />
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" class="b b-fill" onClick={() => void act('PUT', `/v1/prompts/${enc(id)}`, { body }).then(r => r.isOk && setOpen(false))}>
              Save
            </button>
          </div>
        </>
      )}
    </div>
  )
}
