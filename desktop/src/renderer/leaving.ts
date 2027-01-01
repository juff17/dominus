import { changes } from './effects.ts'

type Check = () => Promise<boolean>
let check: Check | null = null
const guards = changes()
export const followGuards = guards.listen
export function guardLeaving(next: Check | null): void {
  check = next
  guards.tell()
}
export const isGuarded = (): boolean => check !== null
export const mayLeave = (): Promise<boolean> => (check ? check() : Promise.resolve(true))
