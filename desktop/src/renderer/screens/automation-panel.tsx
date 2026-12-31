import { useRef, useState } from 'preact/hooks'
import { ask, messageOf, say, useOnce } from '../api.ts'
import { send } from '../endpoints.ts'
import { RemoveButton, Tag } from '../parts.tsx'
import { Chevron } from '../icons.tsx'
import { Switch } from '../ui.tsx'
import { AddRow } from './automation-add.tsx'
import { Face, FieldIcon, Mark } from './automation-art.tsx'
import { Answer, type App, type Change, type Field, Picks, type Row, type Rule, type Topic, type View, addedRules, answerLabel, changedRules, isForge, rowsOf, withoutRow } from './automation-model.ts'
import { useFlash } from './settingrow.tsx'

const HEAD: Record<Topic['pick'], string> = { fixed: '', people: 'Person', repos: 'Repo', columns: 'Column' }

export function Panel({ v, app, o, saved }: { v: View; app: App; o: Topic; saved: (v: View) => void }) {
  const [busy, once] = useOnce()
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set())
  const [lit, flash] = useFlash()
  const rows = rowsOf(v, app, o)
  const latest = useRef(v)
  latest.current = v
  const save = (rules: Rule[], which = '') =>
    void once(async () => {
      const reply = await send('PUT /v1/automations/{app}/{event}', { app, event: o.event }, { rules })
      const said = messageOf(reply)
      if (!said.isOk) return say(said)
      flash(which)
      saved(reply.body)
    })
  const change = (row: Row, c: Change) => save(changedRules(v, app, o, row, c, crypto.randomUUID()), row.which)
  const remove = async (row: Row) => {
    if (await ask(`Remove the rule for ${row.name} from “${o.name}”?`, 'Remove', true)) save(withoutRow(latest.current, app, o, row))
  }
  const flip = (which: string) =>
    setShut(was => {
      const next = new Set(was)
      if (!next.delete(which)) next.add(which)
      return next
    })
  const isAllShut = rows.every(r => shut.has(r.which))
  const isNone = !o.answers.length && rows.every(r => r.answer === Answer.Off)
  const columns = o.pick === Picks.Columns ? (v.board?.columns ?? []) : []
  const canRemove = o.pick !== Picks.Columns || rows.some(r => r.isAdded)
  return (
    <section class="auto-panel" aria-label={o.name} data-topic={o.id}>
      <header>
        <h2 class="pane-title">{o.name}</h2>
        <p class="sub">{o.about}</p>
      </header>
      {o.pick === Picks.Fixed ? (
        <div class={`auto-card ${o.fields.length ? 'auto-solo' : 'auto-one'} ${lit === rows[0].which ? 'saved' : ''}`}>
          {o.fields.length ? (
            <>
              <div class="auto-top">
                <span class="auto-name grow">{o.answers.find(a => a.value === rows[0].answer)?.about ?? answerLabel(o, rows[0].answer)}</span>
                <AnswerPick o={o} row={rows[0]} busy={busy} pick={answer => change(rows[0], { answer })} />
              </div>
              <Fields o={o} row={rows[0]} busy={busy} change={c => change(rows[0], c)} />
            </>
          ) : (
            <>
              <span class="grow">{o.answers.find(a => a.value === rows[0].answer)?.about ?? answerLabel(o, rows[0].answer)}</span>
              <AnswerPick o={o} row={rows[0]} busy={busy} pick={answer => change(rows[0], { answer })} />
            </>
          )}
        </div>
      ) : (
        <div class="auto-cards">
          <div class={`auto-heads sub ${canRemove ? '' : 'no-x'}`}>
            <span class="grow">
              {HEAD[o.pick]}
              {o.fields.length > 0 && rows.length > 1 && (
                <button type="button" class="text-link" onClick={() => setShut(new Set(isAllShut ? [] : rows.map(r => r.which)))}>
                  {isAllShut ? 'Expand all' : 'Collapse all'}
                </button>
              )}
            </span>
            <span class={o.answers.length ? 'auto-end' : 'auto-end on'}>{o.answers.length ? 'Answer' : 'On'}</span>
          </div>
          {rows.map(r => (
            <Card
              key={r.which}
              o={o}
              row={r}
              at={columns.findIndex(c => c.id === r.which)}
              of={columns.length}
              isShut={shut.has(r.which)}
              isLit={lit === r.which}
              canRemove={canRemove}
              busy={busy}
              flip={() => flip(r.which)}
              change={c => change(r, c)}
              remove={() => void remove(r)}
            />
          ))}
          {o.pick === Picks.Columns && !columns.length && <p class="sub">Needs a Jira board.</p>}
          {isNone && rows.length > 0 && <p class="sub">{o.pick === Picks.Columns ? 'No column is on, so nothing starts.' : 'No one is on, so nothing starts.'}</p>}
          {isForge(app) && o.pick !== Picks.Columns && <AddRow v={v} app={app} o={o} rows={rows} busy={busy} add={which => save(addedRules(v, app, o, which, crypto.randomUUID()), which)} />}
        </div>
      )}
    </section>
  )
}

type CardProps = { o: Topic; row: Row; at: number; of: number; isShut: boolean; isLit: boolean; canRemove: boolean; busy: boolean; flip: () => void; change: (c: Change) => void; remove: () => void }

function Card({ o, row, at, of, isShut, isLit, canRemove, busy, flip, change, remove }: CardProps) {
  const isOff = row.answer === Answer.Off
  const labelOf = (f: Field, i: number): string => f.options.find(x => x.value === row.values[i])?.label ?? ''
  const name = (
    <>
      <Face o={o} which={row.which} name={row.name} at={at} of={of} />
      <span class="auto-split">
        <b class="ellipsis">{row.name}</b>
        {isShut && o.fields.length > 0 && (
          <span class="auto-tags">
            {!isOff &&
              o.fields.map((f, i) =>
                f.of === 'env' && !row.values[i] ? null : (
                  <Tag key={f.id} title={f.name}>
                    <FieldIcon id={f.id} size={12} />
                    {labelOf(f, i)}
                  </Tag>
                ),
              )}
          </span>
        )}
      </span>
    </>
  )
  return (
    <div class={`auto-card ${isOff ? 'off' : ''} ${isLit ? 'saved' : ''}`} data-which={row.which}>
      <div class="auto-top">
        {o.fields.length ? (
          <button type="button" class="auto-name" aria-expanded={!isShut} onClick={flip}>
            <Chevron isShut={isShut} />
            {name}
          </button>
        ) : (
          <span class="auto-name">{name}</span>
        )}
        <AnswerPick o={o} row={row} busy={busy} pick={answer => change({ answer })} />
        {canRemove && (
          <span class="auto-x">
            {row.isAdded && <RemoveButton title="Remove" label={`Remove ${row.name}`} disabled={busy} onClick={remove} />}
          </span>
        )}
      </div>
      {o.fields.length > 0 && !isShut && <Fields o={o} row={row} busy={busy} change={change} />}
    </div>
  )
}

function Fields({ o, row, busy, change }: { o: Topic; row: Row; busy: boolean; change: (c: Change) => void }) {
  return (
    <div class="auto-fields">
      {o.fields.map((f, i) => (
        <label key={f.id}>
          <span class="lbl">
            <FieldIcon id={f.id} />
            {f.name}
          </span>
          <select class="field" aria-label={row.name ? `${f.name}, ${row.name}` : f.name} value={row.values[i]} disabled={busy || row.answer === 'off'} onChange={e => change({ field: f, value: (e.target as HTMLSelectElement).value })}>
            {f.options.map(x => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  )
}

function AnswerPick({ o, row, busy, pick }: { o: Topic; row: Row; busy: boolean; pick: (a: Answer) => void }) {
  const label = row.name ? `${o.name}, ${row.name}` : o.name
  if (!o.answers.length) return <Switch label={label} on={row.answer !== Answer.Off} disabled={busy} onChange={isOn => pick(isOn ? Answer.On : Answer.Off)} />
  if (o.answers.length === 1)
    return (
      <span class="auto-answer" data-answer={row.answer}>
        <Mark answer={row.answer} />
        {answerLabel(o, row.answer)}
      </span>
    )
  return (
    <select class="auto-answer" data-answer={row.answer} aria-label={label} value={row.answer} disabled={busy} onChange={e => pick((e.target as HTMLSelectElement).value as Answer)}>
      <button type="button">
        <Mark answer={row.answer} />
        <span>{answerLabel(o, row.answer)}</span>
      </button>
      {o.answers.map(a => (
        <option key={a.value} value={a.value}>
          <Mark answer={a.value} />
          <span>
            <b>{a.label}</b>
            <span class="sub">{a.about}</span>
          </span>
        </option>
      ))}
    </select>
  )
}
