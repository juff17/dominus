// The Dominus gear as SVG, made from the TUI's pixel art
// (ghostty/tui/gear-art.ts), so the sidebar, the app's icon and the TUI's
// rail draw one mark. theme/build.mjs writes the icon; the sidebar draws the
// path.

import { type Art, RAIL_REST } from '../../ghostty/tui/gear-art.ts'

export const GEAR: Art = RAIL_REST

// The art as one path in its own pixel units, a rectangle per run of pixels.
// One path rather than a rectangle each, so an antialiased edge between rows
// can't show as a seam.
export function artPath(art: Art): string {
  const parts: string[] = []
  art.forEach((row, y) => {
    for (const m of row.matchAll(/#+/g)) parts.push(`M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`)
  })
  return parts.join('')
}

// The app's icon: the gear on a rounded tile, a 4-unit margin around the
// 24-unit art, so at 32 and 64 px its pixels land on whole screen pixels.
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
