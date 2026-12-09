import { type Art, GEAR } from '../../theme/gear-art.ts'

export { GEAR }

export function artPath(art: Art): string {
  const parts: string[] = []
  art.forEach((row, y) => {
    for (const m of row.matchAll(/#+/g)) parts.push(`M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`)
  })
  return parts.join('')
}

export function iconSvg(colours: { gear: string; tile: string; edge: string }): string {
  const size = GEAR.length + 8
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 ${size} ${size}">`,
    `  <rect x="0.5" y="0.5" width="${size - 1}" height="${size - 1}" rx="7" fill="${colours.tile}" stroke="${colours.edge}"/>`,
    `  <path transform="translate(4 4)" fill="${colours.gear}" d="${artPath(GEAR)}"/>`,
    '</svg>',
    '',
  ].join('\n')
}
