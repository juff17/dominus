import { useRef, useState } from 'preact/hooks'
import { type Brings, type UntrustedRepo, act, ago, home } from '../api.ts'
import { STATE } from '../states.ts'
import { ICON, Icon } from '../ui.tsx'

const ONLY_IF = 'Trust it only if you know the code.'

function BringsList({ brings }: { brings: Brings[] }) {
  if (!brings.length) return null
  return (
    <div class="trust-brings">
      {brings.map(b => (
        <div key={`${b.file} ${b.what}`}>
          <span>{b.what}</span>
          <span class="mono sub">{b.file}</span>
        </div>
      ))}
    </div>
  )
}

const whatRuns = (brings: Brings[]): string => (brings.length ? `${ONLY_IF} Agents there will use what the repo sets up:` : `${ONLY_IF} Agents there can read, edit and run its files.`)

export function TrustNotice({ folder, brings }: { folder: string; brings: Brings[] }) {
  return (
    <div role="status" class="trust-notice" title={folder}>
      <strong>
        <Icon d={ICON.shield} size={16} color="var(--warn)" />
        Claude doesn’t trust this folder yet
      </strong>
      <p>{whatRuns(brings)}</p>
      <BringsList brings={brings} />
    </div>
  )
}

export const TrustAct = { Trust: 'trust', Dismiss: 'dismiss' } as const
export type TrustAct = (typeof TrustAct)[keyof typeof TrustAct]
export function TrustCard({ r }: { r: UntrustedRepo }) {
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const run = async (what: TrustAct) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    await act('POST', `/v1/untrusted/${r.id}/${what}`, {})
    sending.current = false
    setBusy(false)
  }
  const n = r.starts.length
  const [first] = r.starts
  return (
    <div class="card trust-card" data-untrusted={r.id}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <span class="glyph-box" style={{ background: STATE.needs.wash, color: STATE.needs.color }}>
          <Icon d={ICON.shield} size={14} color="var(--warn)" />
        </span>
        <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
          <span class="ellipsis" style={{ fontWeight: 600 }} title={r.starts.map(s => s.title).join('\n')}>
            {n === 1 ? first.title : `${n} agents in ${r.folder.split('/').pop()}`}
          </span>
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            not started · {r.starts.every(s => s.isAuto) ? 'automatic · ' : ''}
            {ago(first.at)}
          </span>
        </span>
      </div>
      {n > 1 && (
        <ul class="trust-starts">
          {r.starts.map(s => (
            <li key={`${s.at} ${s.title}`} class="ellipsis">
              {s.title}
            </li>
          ))}
        </ul>
      )}
      <div class="trust-why">
        Claude doesn’t trust <span class="mono">{home(r.folder)}</span> yet
      </div>
      <p>{whatRuns(r.brings)}</p>
      <BringsList brings={r.brings} />
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" class="b b-fill" disabled={busy} onClick={() => void run(TrustAct.Trust)}>
          {n === 1 ? 'Trust and start' : `Trust and start ${n}`}
        </button>
        <button type="button" class="b b-line" disabled={busy} onClick={() => void run(TrustAct.Dismiss)}>
          Dismiss
        </button>
      </div>
    </div>
  )
}
