import { optionFor } from '../../../../backend/services/tickets/options.ts'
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

export function ChoicePick({ f, fields, value: picked, busy, onChange }: { f: FieldSpec; fields: TicketFields; value: string; busy: boolean; onChange: (v: string) => void }) {
  const value = optionFor(fields.types, f, picked) || picked
  const isMissing = f.required && (value === 'none' || (!value && !defaultFor(fields, f)))
  const note = f.kind === 'team' ? teamsNote(fields, '') : ''
  return (
    <select class="field" aria-label={f.name} title={note || undefined} value={value} disabled={busy} onChange={e => onChange((e.target as HTMLSelectElement).value)} style={isMissing ? { borderColor: 'rgba(242, 100, 126, 0.6)' } : undefined}>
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
