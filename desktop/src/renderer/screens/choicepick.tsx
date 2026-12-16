import { optionFor } from '../../../../backend/services/tickets/options.ts'
import { useEffect, useState } from 'preact/hooks'
import { act, useApi } from '../api.ts'
import { type Option, defaultFor, draftOptions, ownTeamField, ownTeamNote, ownTeamValues, settingOptions, teamsNote } from './choices.ts'
import type { FieldSpec, TicketFields } from './draft-model.ts'

const Options = ({ list }: { list: Option[] }) => (
  <>
    {list.map(o => (
      <option key={o.value} value={o.value}>
        {o.label}
      </option>
    ))}
  </>
)

const RED = { borderColor: 'rgba(242, 100, 126, 0.6)' }
type InputType = 'text' | 'number' | 'date' | 'datetime-local'
const INPUT: Partial<Record<NonNullable<FieldSpec['kind']>, { type: InputType; hint: string }>> = {
  text: { type: 'text', hint: '' },
  number: { type: 'number', hint: '' },
  date: { type: 'date', hint: '' },
  datetime: { type: 'datetime-local', hint: '' },
  words: { type: 'text', hint: 'words, with spaces between' },
  person: { type: 'text', hint: 'email or full name' },
  issue: { type: 'text', hint: 'ticket key' },
}

type PickProps = { f: FieldSpec; fields: TicketFields; value: string; busy: boolean; isRefused: boolean; onChange: (v: string) => void }

export function CustomPick(p: PickProps) {
  const input = p.f.kind && INPUT[p.f.kind]
  return input ? <ValueInput {...p} type={input.type} hint={p.f.kind === 'person' && p.f.multi ? 'emails or names, with commas' : input.hint} /> : <ChoicePick {...p} />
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
    style: { color: 'var(--text)', ...(isRefused || (f.required && !text) ? RED : {}) },
  }
  if (type === 'number') return <input type="number" step="any" {...props} />
  return type === 'text' ? <input type="text" {...props} /> : <input type={type} {...props} />
}

function ChoicePick({ f, fields, value: picked, busy, isRefused, onChange }: PickProps) {
  const value = optionFor(fields.types, f, picked) || picked
  const isMissing = f.required && (value === 'none' || (!value && !defaultFor(fields, f)))
  const note = f.kind === 'team' ? teamsNote(fields, '') : ''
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
        <span class="sub" style={{ maxWidth: 280, fontSize: 11.5, textAlign: 'right' }}>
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

export function SprintTeamSetting({ label, none, value, change }: SettingProps) {
  const { data, error, notApplicable, isLoading } = useApi<TicketFields>('/v1/tickets/fields')
  return <SettingSelect label={label} value={value} list={settingOptions(ownTeamValues(ownTeamField(data)), isLoading, none, value)} note={ownTeamNote(data, error ?? notApplicable ?? '')} pick={v => void change(v)} />
}
