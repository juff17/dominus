export function checkSvg(text) {
  const svg = text.trim()
  if (!/^(<\?xml[^>]*>\s*)?<svg[\s>]/.test(svg)) return { error: 'the source must be one <svg> element' }
  if (/<script|<foreignObject|\son\w+\s*=/i.test(svg)) return { error: 'no <script>, <foreignObject> or on* handlers: draw with shapes and text only' }
  if (/(?:href|src)\s*=\s*["'](?:https?:|file:|\/\/)/i.test(svg)) return { error: 'no outside links or images: everything must be inside the SVG' }
  const root = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(svg)?.[0] ?? ''
  const viewBox = root.match(/\sviewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/)
  if (!viewBox) return { error: 'the <svg> needs a viewBox="0 0 W H"' }
  const [w, h] = [Number(viewBox[3]), Number(viewBox[4])]
  if (!(w > 0 && h > 0)) return { error: 'the viewBox needs a width and height above 0' }
  return { svg, w, h, ox: Number(viewBox[1]), oy: Number(viewBox[2]) }
}

export async function readSource(kind, given) {
  if (kind === 'mermaid') return { source: given }
  if (kind === 'svg') return { source: given, checked: checkSvg(given) }
  const { drawLayout } = await import('../hooks/layout/draw.ts')
  const placed = drawLayout(given)
  return placed.error ? { source: '', checked: { error: placed.error } } : { source: placed.svg, checked: checkSvg(placed.svg) }
}
