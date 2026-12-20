import { useEffect, useId, useState } from 'preact/hooks'
import { Banner } from './parts.tsx'
import { couldntRead } from './read-names.ts'
import { Tone } from './states.ts'

type Told = { name: string; why: string }
const told = new Map<string, Told>()
const listeners = new Set<() => void>()
const changed = (): void => {
  for (const l of listeners) l()
}

function useTell(name: string, why: string): void {
  const id = useId()
  useEffect(() => {
    told.set(id, { name, why })
    changed()
    return () => {
      told.delete(id)
      changed()
    }
  }, [id, name, why])
}

export function useTold(): (name: string, why: string) => boolean {
  const [, set] = useState(0)
  useEffect(() => {
    const l = () => set(n => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return (name, why) => [...told.values()].some(t => t.name === name && t.why === why)
}

export function ReadError({ what, why, read = what, isBare }: { what: string; why: string; read?: string; isBare?: boolean }) {
  useTell(read, why)
  const banner = (
    <Banner tone={Tone.Danger} role="alert">
      {couldntRead(what, why)}
    </Banner>
  )
  return isBare ? banner : <div class="pane-said">{banner}</div>
}
