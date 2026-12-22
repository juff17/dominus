import { antigravity } from './antigravity.ts'
import type { HookedCoder, HookedId } from './coder.ts'

const HOOKED: Record<HookedId, HookedCoder> = { antigravity }

export const isHooked = (v: unknown): v is HookedId => typeof v === 'string' && Object.hasOwn(HOOKED, v)
export const hooked = (id: HookedId): HookedCoder => HOOKED[id]
