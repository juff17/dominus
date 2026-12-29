import regular from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2'
import semiBold from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-600-normal.woff2'

export async function loadFonts(): Promise<boolean> {
  const loads = await Promise.allSettled([...document.fonts].map(face => face.load()))
  return loads.every(l => l.status === 'fulfilled')
}

const face = (weight: number, url: string): string => `@font-face { font-family: "JetBrains Mono"; font-weight: ${weight}; src: url("${url}"); }`
const STYLE = `<style>${face(400, regular)}${face(600, semiBold)}</style>`

export const withFont = (svg: string): string => (svg.includes('JetBrains Mono') ? svg.replace(/<svg\b[^>]*>/, root => `${root}${STYLE}`) : svg)
