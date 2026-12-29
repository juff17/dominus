import { act, useApi, useOnce } from '../api.ts'
import { Badge, Banner } from '../parts.tsx'
import { Tone } from '../states.ts'
import { SettingRow } from './settingrow.tsx'
import { Button } from '../button.tsx'

type Model = { state: 'missing' | 'downloading' | 'unpacking' | 'ready' | 'failed'; percent: number; err: string }

export function SpeechModelRow({ label, sub }: { label: string; sub: string }) {
  const { data } = useApi<{ isOn: boolean; model: Model }>('/v1/dictation')
  const [busy, once] = useOnce()
  const model = data?.model
  const isGetting = model?.state === 'downloading' || model?.state === 'unpacking'
  const failed = model?.state === 'failed' && (
    <Banner tone={Tone.Danger} role="alert">
      Couldn’t install it: {model.err}
    </Banner>
  )
  return (
    <SettingRow data={{ 'data-setting-fact': 'speech-model' }} label={label} sub={sub} more={failed}>
      {model?.state === 'ready' ? (
        <Badge tone={Tone.Ok} mark="✓">
          Installed
        </Badge>
      ) : isGetting ? (
        <span role="status" class="sub">
          {model.state === 'unpacking' ? 'Unpacking…' : `Downloading ${model.percent}%`}
        </span>
      ) : (
        <Button disabled={busy || !data?.isOn} title={data?.isOn ? undefined : 'Turn on dictation first'} onClick={() => void once(() => act('POST', '/v1/dictation/model'))}>
          {model?.state === 'failed' ? 'Try again' : 'Download'}
        </Button>
      )}
    </SettingRow>
  )
}
