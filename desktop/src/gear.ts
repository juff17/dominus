import { type Art, GEAR } from '../../theme/gear-art.ts'

export { GEAR }

export function artPath(art: Art): string {
  const parts: string[] = []
  art.forEach((row, y) => {
    for (const m of row.matchAll(/#+/g)) parts.push(`M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`)
  })
  return parts.join('')
}

export function iconSvg(colors: { gear: string; tile: string; edge: string }): string {
  const size = GEAR.length + 8
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 ${size} ${size}">`,
    `  <rect x="0.5" y="0.5" width="${size - 1}" height="${size - 1}" rx="7" fill="${colors.tile}" stroke="${colors.edge}"/>`,
    `  <path transform="translate(4 4)" fill="${colors.gear}" d="${artPath(GEAR)}"/>`,
    '</svg>',
    '',
  ].join('\n')
}

const PX = 2
const CORNER = 6 * PX
const DOT = { r: 11, gap: 4 }

export function iconPixels(colors: { gear: string; tile: string; dot?: string }): { bgra: Uint8Array; size: number } {
  const size = (GEAR.length + 4) * PX
  const bgra = new Uint8Array(size * size * 4)
  const isTile = (x: number, y: number) => {
    const inset = (v: number) => Math.max(CORNER - (v + 0.5), v + 0.5 - (size - CORNER), 0)
    return Math.hypot(inset(x), inset(y)) <= CORNER
  }
  const isGear = (x: number, y: number) => GEAR[Math.floor(y / PX) - 2]?.[Math.floor(x / PX) - 2] === '#'
  const fromDot = (x: number, y: number) => (colors.dot ? Math.hypot(x + 0.5 - (size - DOT.r), y + 0.5 - DOT.r) : Infinity)
  const colorAt = (x: number, y: number) => {
    const far = fromDot(x, y)
    if (far <= DOT.r) return colors.dot
    if (far <= DOT.r + DOT.gap || !isTile(x, y)) return undefined
    return isGear(x, y) ? colors.gear : colors.tile
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const color = colorAt(x, y)
      if (!color) continue
      bgra.set([...[5, 3, 1].map(i => Number.parseInt(color.slice(i, i + 2), 16)), 255], (y * size + x) * 4)
    }
  }
  return { bgra, size }
}
