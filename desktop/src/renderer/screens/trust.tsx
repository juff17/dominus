import { useRef, useState } from 'preact/hooks'
import { type Brings, type UntrustedRepo, home } from '../api.ts'
import { actOn } from '../endpoints.ts'
import { Tone } from '../states.ts'
import { ICON, Icon } from '../icons.tsx'
import { Button } from '../button.tsx'
import { Ago } from '../parts.tsx'

const ONLY_IF = 'Trust it only if you know the code.'

function BringsList({ brings }: { brings: Brings }) {
  if (!brings.length) return null
  return (
    <div class="panel trust-brings">
      {brings.map(b => (
        <div key={`${b.file} ${b.what}`}>
          <span>{b.what}</span>
          <span class="mono sub">{b.file}</span>
        </div>
      ))}
    </div>
  )
}

const whatRuns = (brings: Brings): string => (brings.length ? `${ONLY_IF} Agents there will use what the repo sets up:` : `${ONLY_IF} Agents there can read, edit and run its files.`)

export function TrustNotice({ folder, brings }: { folder: string; brings: Brings }) {
  return (
    <div role="status" class="card trust-notice" data-tone={Tone.Warn} title={folder}>
      <strong>
        <Icon d={ICON.shield} size={16} tone={Tone.Warn} />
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
  const [busy, setBusy] = useState<TrustAct | null>(null)
  const sending = useRef(false)
  const run = async (what: TrustAct) => {
    if (sending.current) return
    sending.current = true
    setBusy(what)
    await (what === TrustAct.Trust ? actOn('POST /v1/untrusted/{repoId}/trust', { repoId: r.id }) : actOn('DELETE /v1/untrusted/{repoId}', { repoId: r.id }))
    sending.current = false
    setBusy(null)
  }
  const n = r.starts.length
  const [first] = r.starts
  return (
    <div class="card trust-card" data-tone={Tone.Warn} data-untrusted={r.id}>
      <div class="card-head">
        <span class="glyph-box" data-tone={Tone.Warn}>
          <Icon d={ICON.shield} size={14} />
        </span>
        <span class="grow">
          <b class="ellipsis" title={r.starts.map(s => s.title).join('\n')}>
            {n === 1 ? first.title : `${n} agents in ${r.folder.split('/').pop()}`}
          </b>
          <span class="sub">
            not started · {r.starts.every(s => s.isAuto) ? 'automatic · ' : ''}
            <Ago at={first.at} />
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
      <div class="quote trust-why in-tone">
        Claude doesn’t trust <span class="mono">{home(r.folder)}</span> yet
      </div>
      <p>{whatRuns(r.brings)}</p>
      <BringsList brings={r.brings} />
      <div class="card-foot">
        <Button disabled={busy !== null} onClick={() => void run(TrustAct.Dismiss)}>
          Dismiss
        </Button>
        <Button kind="main" disabled={busy !== null} onClick={() => void run(TrustAct.Trust)}>
          {busy === TrustAct.Trust ? 'Starting…' : n === 1 ? 'Trust and start' : `Trust and start ${n}`}
        </Button>
      </div>
    </div>
  )
}
