import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { home, openAgent, useLive } from '../api.ts'
import { useAdjust } from '../effects.ts'
import { Tone } from '../states.ts'
import { CustomPick } from './choicepick.tsx'
import { splitFields } from './choices.ts'
import { type Draft, DraftState, type FieldSpec, type Fields, SprintState, type TicketFields, WRITER, WriterState } from './draft-model.ts'
import { sprintText, typeText } from './draft-names.ts'
import { Ago, Badge, Row } from '../parts.tsx'
import { historyOf } from './draft-threads.ts'
import { Button } from '../button.tsx'

type Version = Draft['versions'][number]

const NO_NAME = '—'
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

export function DraftFields({ d, fields, isUnread, busy, setField }: { d: Draft; fields: TicketFields | null; isUnread: boolean; busy: boolean; setField: (f: Fields) => void }) {
  const [isMore, setMore] = useState(false)
  const isFiled = d.state === DraftState.Filed
  const type = fields?.types.find(t => t.id === d.fields.type) ?? fields?.types.find(t => t.name.toLowerCase() === (d.fields.type ?? '').toLowerCase())
  const { main, extra } = splitFields(type?.fields ?? [], d, fields?.defaults ?? {})
  return (
    <div class="draft-fields">
      <Fact name="Board">{d.board.name}</Fact>
      {isFiled || !fields ? (
        <>
          <Fact name="Type">{typeText(d)}</Fact>
          <Fact name="Sprint">{isFiled ? d.filed?.sprint || NO_NAME : capital(sprintText(null, d.fields.sprint))}</Fact>
          {!isFiled && <span class="said draft-unread">{isUnread ? 'Couldn’t read this board’s fields, so they can’t be changed now.' : 'Reading this board’s fields…'}</span>}
        </>
      ) : (
        <>
          <Fact name="Type">
            <select class="field" aria-label="Type" value={type?.id ?? ''} disabled={busy} onChange={e => setField({ type: (e.target as HTMLSelectElement).value })}>
              {!type && <option value="">Pick one…</option>}
              {fields.types.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Fact>
          <Fact name="Sprint">
            <select class="field" aria-label="Sprint" value={d.fields.sprint ?? ''} disabled={busy} onChange={e => setField({ sprint: (e.target as HTMLSelectElement).value })}>
              <option value="">{fields.sprints.find(s => s.state === SprintState.Active)?.name ?? 'Active sprint'} (active)</option>
              {fields.sprints
                .filter(s => s.state === SprintState.Future)
                .map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              <option value="backlog">Backlog</option>
            </select>
          </Fact>
          {[...main, ...(isMore ? extra : [])].map(f => (
            <Fact key={f.id} name={f.name}>
              {f.kind ? <CustomPick f={f} fields={fields} value={d.fields.custom?.[f.id] ?? ''} busy={busy} isRefused={d.state === DraftState.Refused && !!d.refused?.fields?.includes(f.id)} onChange={v => setField({ custom: { [f.id]: v } })} /> : <FieldPick f={f} d={d} busy={busy} set={setField} />}
            </Fact>
          ))}
          {extra.length > 0 && (
            <button type="button" class="link more-btn" aria-expanded={isMore} onClick={() => setMore(m => !m)}>
              {isMore ? 'Show fewer' : `Show ${extra.length} more ${extra.length === 1 ? 'field' : 'fields'}`}
            </button>
          )}
        </>
      )}
    </div>
  )
}

export function Writer({ d }: { d: Draft }) {
  const { snapshot } = useLive()
  const writer = d.writer.agentId ? snapshot?.agents.find(a => a.id === d.writer.agentId) : undefined
  const isEnded = d.state === DraftState.Filed
  const isUnanswered = d.writer.isSession && d.writer.state === WriterState.Waiting && d.notes.some(n => !n.answered)
  const look = isEnded ? { ...WRITER.ended, name: d.writer.isSession ? 'Your session wrote this' : 'Ended when submitted' } : isUnanswered ? { ...WRITER.waiting, name: 'Not answered yet' } : WRITER[d.writer.state]
  return (
    <div class="draft-part">
      <h3 class="side-label">Writer</h3>
      <div class="card" data-tone={look.tone === Tone.Warn ? Tone.Warn : undefined}>
        <span class="ticket-row">
          <span class="grow">
            <Badge look={look} />
          </span>
          {writer && (d.writer.state === WriterState.Working || d.writer.state === WriterState.Needs || isUnanswered) && (
            <Button size="small" onClick={() => void openAgent(writer)}>
              Go to session
            </Button>
          )}
        </span>
        <span class="said ellipsis" title={d.repo ? `${d.skill} · ${home(d.repo)}` : d.skill}>
          {d.skill}
          {d.repo ? ` · ${home(d.repo)}` : ''}
        </span>
      </div>
    </div>
  )
}

export function VersionHistory({ d, at, whyOf, show }: { d: Draft; at: number; whyOf: (v: Version) => string; show: (n: number) => void }) {
  if (!d.versions.length) return null
  const row = (v: Version) => <VersionRow key={v.n} v={v} why={whyOf(v)} isOn={v.n === at} isLatest={v.n === d.version} show={show} />
  return (
    <div class="draft-part draft-versions">
      <h3 class="side-label">Version history</h3>
      {historyOf(d.versions).map(({ major, minors }) => (
        <div key={major.n}>
          {row(major)}
          {minors.length > 0 && <div class="draft-minors">{minors.map(row)}</div>}
        </div>
      ))}
    </div>
  )
}

function VersionRow({ v, why, isOn, isLatest, show }: { v: Version; why: string; isOn: boolean; isLatest: boolean; show: (n: number) => void }) {
  return (
    <Row isLine isOn={isOn} onClick={() => show(v.n)}>
      <span class={`mono draft-version${isLatest ? ' latest' : ''}`}>v{v.label}</span>
      <span class="sub grow ellipsis" title={why}>
        {why}
      </span>
      <span class="age"><Ago at={v.at} /></span>
    </Row>
  )
}

function Fact({ name, children }: { name: string; children: ComponentChildren }) {
  return (
    <>
      <span class="lbl">{name}</span>
      <span class="draft-value">{children}</span>
    </>
  )
}

function FieldPick({ f, d, busy, set }: { f: FieldSpec; d: Draft; busy: boolean; set: (x: Fields) => void }) {
  if (f.id === 'labels') return <Labels d={d} busy={busy} set={set} />
  if (f.id === 'priority')
    return (
      <select class="field" aria-label={f.name} value={d.fields.priority ?? ''} disabled={busy} onChange={e => set({ priority: (e.target as HTMLSelectElement).value })}>
        <option value="">{f.required ? 'Pick one…' : 'Default'}</option>
        {f.options.map(o => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    )
  if (f.id === 'components')
    return (
      <select class="field" aria-label={f.name} value={d.fields.components?.[0] ?? ''} disabled={busy} onChange={e => set({ components: [(e.target as HTMLSelectElement).value].filter(Boolean) })} aria-invalid={f.required && !d.fields.components?.length}>
        <option value="">{f.required ? 'Pick one…' : 'None'}</option>
        {f.options.map(o => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    )
  return (
    <span class={f.required ? 'ticket-failed' : 'said'} title="Dominus can’t set this field yet">
      {f.required ? 'required: set it in Jira' : '—'}
    </span>
  )
}

function Labels({ d, busy, set }: { d: Draft; busy: boolean; set: (x: Fields) => void }) {
  const saved = (d.fields.labels ?? []).join(' ')
  const [text, setText] = useState(saved)
  useAdjust(() => setText(saved), [saved])
  const commit = () => {
    const labels = text.split(/[\s,]+/).filter(Boolean)
    if (labels.join(' ') !== saved) set({ labels })
  }
  return <input class="field" aria-label="Labels" value={text} placeholder="none" disabled={busy} onInput={e => setText((e.target as HTMLInputElement).value)} onBlur={commit} />
}
