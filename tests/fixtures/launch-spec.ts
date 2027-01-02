import { CoderId } from '../../backend/agents/coders/coder.ts'
import type { LaunchSpec } from '../../backend/agents/launch.ts'

type Kind = LaunchSpec['kind']
type Named<K extends Kind> = Extract<LaunchSpec, { kind: K }>
type Unnamed<S> = S extends LaunchSpec ? Omit<S, 'coder'> & Partial<Pick<S, 'coder'>> : never

export function launchSpec<K extends Kind>(spec: Unnamed<Named<K>> & { kind: K }): Named<K>
export function launchSpec(spec: Unnamed<LaunchSpec>): object {
  return { coder: CoderId.Claude, ...spec }
}
