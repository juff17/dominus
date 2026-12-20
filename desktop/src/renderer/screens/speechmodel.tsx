import { act, useApi, useOnce } from '../api.ts'

type Model = { state: 'missing' | 'downloading' | 'unpacking' | 'ready' | 'failed'; percent: number; err: string }

export function SpeechModelRow({ label, sub }: { label: string; sub: string }) {
  const { data } = useApi<{ isOn: boolean; model: Model }>('/v1/dictation')
  const [busy, once] = useOnce()
  const model = data?.model
  const isGetting = model?.state === 'downloading' || model?.state === 'unpacking'
  return (
    <div data-setting-fact="speech-model" style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '12px 0', borderBottom: '1px solid var(--hairline)' }}>
      <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <b style={{ fontWeight: 600 }}>{label}</b>
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          {sub}
        </span>
        {model?.state === 'failed' && (
          <span role="alert" style={{ color: 'var(--danger)', fontSize: 'var(--text-sm)' }}>
            Couldn’t install it: {model.err}
          </span>
        )}
      </div>
      {model?.state === 'ready' ? (
        <span style={{ color: 'var(--ok)' }}>✓ Installed</span>
      ) : isGetting ? (
        <span role="status" class="sub">
          {model.state === 'unpacking' ? 'Unpacking…' : `Downloading ${model.percent}%`}
        </span>
      ) : (
        <button type="button" class="b b-line" disabled={busy || !data?.isOn} title={data?.isOn ? undefined : 'Turn on dictation first'} onClick={() => void once(() => act('POST', '/v1/dictation/model'))}>
          {model?.state === 'failed' ? 'Try again' : 'Download'}
        </button>
      )}
    </div>
  )
}
