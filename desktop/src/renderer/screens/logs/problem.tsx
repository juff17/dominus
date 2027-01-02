import { Button } from '../../button.tsx'
import { Banner } from '../../parts.tsx'
import { couldntRead } from '../../read-names.ts'
import { Tone } from '../../states.ts'
import { RECONNECTING, type Stream } from './stream.ts'

export function Problem({ stream, name }: { stream: Stream; name: string }) {
  const { problem, again } = stream
  if (!problem) return null
  const isLost = problem === RECONNECTING
  return (
    <Banner tone={isLost ? Tone.Warn : Tone.Danger} isFlat role="alert">
      <span class="banner-row">
        <span class="grow">
          {isLost ? problem : couldntRead(name || 'the logs', problem)}
          {!isLost && !stream.isRefused && stream.lines.length > 0 && '. Trying again.'}
        </span>
        {again && (
          <Button size="small" onClick={again}>
            Try again
          </Button>
        )}
      </span>
    </Banner>
  )
}
