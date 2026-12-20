import { optionFor } from '../../../../backend/services/tickets/options.ts'
import { useEffect, useState } from 'preact/hooks'
import { act, useApi } from '../api.ts'
import { type Option, defaultFor, defaultRows, draftOptions, settingOptions, teamsNote, withDefault } from './choices.ts'
import { FieldKind, type FieldSpec, type TicketFields } from './draft-model.ts'

const Options = ({ list }: { list: Option[] }) => (
  <>
    {list.map(o => (
      <option key={o.value} value={o.value}>
        {o.label}
      </option>
    ))}
  </>
)

const RED = { borderColor: 'var(--danger-line)' }
const InputType = { Text: 'text', Number: 'number', Date: 'date', DatetimeLocal: 'datetime-local' } as const
type InputType = (typeof InputType)[keyof typeof InputType]
const INPUT: Partial<Record<NonNullable<FieldSpec['kind']>, { type: InputType; hint: string }>> = {
  text: { type: InputType.Text, hint: '' },
  number: { type: InputType.Number, hint: '' },
  date: { type: InputType.Date, hint: '' },
  datetime: { type: InputType.DatetimeLocal, hint: '' },
  words: { type: InputType.Text, hint: 'words, with spaces between' },
  person: { type: InputType.Text, hint: 'email or full name' },
  issue: { type: InputType.Text, hint: 'ticket key' },
}

type PickProps = { f: FieldSpec; fields: TicketFields; value: string; busy: boolean; isRefused: boolean; onChange: (v: string) => void }

export function CustomPick(p: PickProps) {
  const input = p.f.kind && INPUT[p.f.kind]
  return input ? <ValueInput {...p} type={input.type} hint={p.f.kind === FieldKind.Person && p.f.multi ? 'emails or names, with commas' : input.hint} /> : <ChoicePick {...p} />
}

function ValueInput({ f, value, busy, isRefused, onChange, type, hint }: PickProps & { type: InputType; hint: string }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = () => {
    if (text.trim() !== value) onChange(text.trim())
  }
  const props = {
    class: 'field',
    'aria-label': f.name,
    placeholder: hint || (f.required ? 'required' : 'none'),
    value: text,
    disabled: busy,
    onInput: (e: Event) => setText((e.target as HTMLInputElement).value),
    onBlur: commit,
    style: { color: 'var(--fg)', ...(isRefused || (f.required && !text) ? RED : {}) },
  }
  if (type === InputType.Number) return <input type="number" step="any" {...props} />
  return type === InputType.Text ? <input type="text" {...props} /> : <input type={type} {...props} />
}

function ChoicePick({ f, fields, value: picked, busy, isRefused, onChange }: PickProps) {
  const value = optionFor(fields.types, f, picked) || picked
  const isMissing = f.required && (value === 'none' || (!value && !defaultFor(fields, f)))
  const note = f.kind === FieldKind.Team ? teamsNote(fields, '') : ''
  return (
    <select class="field" aria-label={f.name} title={note || undefined} value={value} disabled={busy} onChange={e => onChange((e.target as HTMLSelectElement).value)} style={isMissing || isRefused ? RED : undefined}>
      <Options list={draftOptions(fields, f, value)} />
    </select>
  )
}

type SettingProps = { label: string; none: string; value: string; change: (v: unknown) => Promise<boolean> }

function SettingSelect({ label, value, list, note, pick }: { label: string; value: string; list: Option[]; note: string; pick: (v: string) => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
      <select class="field" aria-label={label} value={value} onChange={e => pick((e.target as HTMLSelectElement).value)} style={{ maxWidth: 280 }}>
        <Options list={list} />
      </select>
      {note && (
        <span class="sub" style={{ maxWidth: 280, fontSize: 'var(--text-sm)', textAlign: 'right' }}>
          {note}
        </span>
      )}
    </div>
  )
}

export function TeamSetting({ label, none, value, change }: SettingProps) {
  const { data, error, notApplicable, isLoading } = useApi<TicketFields>('/v1/tickets/fields')
  const pick = async (v: string) => {
    if (await change(v)) void act('POST', '/v1/tickets/refresh')
  }
  return <SettingSelect label={label} value={value} list={settingOptions(data?.teams ?? null, isLoading, none, value)} note={teamsNote(data, error ?? notApplicable ?? '')} pick={v => void pick(v)} />
}

export function FieldDefaultsSetting({ none, value, change }: { none: string; value: string[]; change: (v: unknown) => Promise<boolean> }) {
  const { data, error, notApplicable, isLoading } = useApi<TicketFields>('/v1/tickets/fields?all=true')
  const [added, setAdded] = useState<string[]>([])
  const why = error ?? notApplicable
  if (!data) return <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>{why ? `Can't list the fields: ${why}` : isLoading ? 'Reading from Jira…' : ''}</span>
  const { rows, rest } = defaultRows(data.types, value, added)
  if (!rows.length && !rest.length) return <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>This project has no list fields.</span>
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'auto 200px', gap: 8, alignItems: 'center', justifyContent: 'end' }}>
      {rows.map(r => (
        <label key={r.id} style={{ display: 'contents' }}>
          <span class="sub" style={{ fontSize: 'var(--text-sm)', textAlign: 'right' }}>
            {r.name}
          </span>
          <select class="field" value={r.value} onChange={e => void change(withDefault(value, r.id, (e.target as HTMLSelectElement).value))}>
            <Options list={settingOptions(r.options, false, none, r.value)} />
          </select>
        </label>
      ))}
      {rest.length > 0 && (
        <select class="field" aria-label="Add a field" value="" onChange={e => setAdded([...added, (e.target as HTMLSelectElement).value])} style={{ gridColumn: 2 }}>
          <Options list={settingOptions(rest, false, 'Add a field…', '')} />
        </select>
      )}
    </div>
  )
}
