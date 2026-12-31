import type { State } from '../../../backend/core/changes.ts'

type Older = { revs?: Record<string, string> }

export const isFromOlder = (snap: object): boolean => !('seq' in snap)

function isUnder(key: string, path: string): boolean {
  const [k, p] = [key.split('/'), path.split('?')[0].split('/')]
  return p.length >= k.length && k.every((seg, i) => (seg === '*' ? p[i] !== '' : seg === p[i]))
}

export function followOlder<S extends State>({ show, readAgain }: { show: (snap: S) => void; readAgain: (isStale: (path: string) => boolean) => void }) {
  let revs: Record<string, string> | null = null
  return {
    snapshot: (snap: S & Older) => {
      const was = revs
      revs = snap.revs ?? {}
      const now = revs
      show(snap)
      const changed = was ? Object.keys(now).filter(key => was[key] !== now[key]) : []
      if (changed.length) readAgain(path => changed.some(key => isUnder(key, path)))
    },
  }
}
