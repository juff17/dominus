import type { Kind } from './drawing.ts'

export type ImageFile = { blob: Blob; width?: number }
type Known = { kind: Kind; source: string; made: Promise<ImageFile>; picture: ImageFile | null; size: number }
type Shown = { url: string; n: number }

export function pictures(limits: { entries: number; size: number }, draw: (kind: Kind, source: string) => Promise<ImageFile>) {
  const known = new Map<string, Known>()
  const shown = new Map<ImageFile, Shown>()

  const isKept = (picture: ImageFile): boolean => [...known.values()].some(k => k.picture === picture)
  const revokeUnused = (picture: ImageFile): void => {
    const its = shown.get(picture)
    if (!its || its.n > 0 || isKept(picture)) return
    URL.revokeObjectURL(its.url)
    shown.delete(picture)
  }
  const drop = (place: string): void => {
    const was = known.get(place)
    known.delete(place)
    if (was?.picture) revokeUnused(was.picture)
  }
  const use = (place: string): Known | undefined => {
    const was = known.get(place)
    if (!was) return undefined
    known.delete(place)
    known.set(place, was)
    return was
  }
  const trim = (): void => {
    let size = [...known.values()].reduce((sum, k) => sum + k.size, 0)
    for (const [place, k] of known) {
      if (known.size <= limits.entries && size <= limits.size) return
      size -= k.size
      drop(place)
    }
  }

  return {
    last: (place: string): ImageFile | null => use(place)?.picture ?? null,
    of: (place: string, kind: Kind, source: string): Promise<ImageFile> => {
      const was = use(place)
      if (was?.kind === kind && was.source === source) return was.made
      drop(place)
      const mine: Known = {
        kind,
        source,
        picture: null,
        size: 0,
        made: draw(kind, source).then(
          picture => {
            if (known.get(place) !== mine) return picture
            mine.picture = picture
            mine.size = picture.blob.size + source.length
            trim()
            return picture
          },
          (err: unknown) => {
            if (known.get(place) === mine) known.delete(place)
            throw err
          },
        ),
      }
      known.set(place, mine)
      return mine.made
    },
    show: (picture: ImageFile): { url: string; leave: () => void } => {
      const its = shown.get(picture) ?? { url: URL.createObjectURL(picture.blob), n: 0 }
      its.n++
      shown.set(picture, its)
      return {
        url: its.url,
        leave: () => {
          its.n--
          revokeUnused(picture)
        },
      }
    },
  }
}
