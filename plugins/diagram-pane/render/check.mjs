export function checkSvg(text) {
  const svg = text.trim()
  if (!/^(<\?xml[^>]*>\s*)?<svg[\s>]/.test(svg)) return { error: 'the source must be one <svg> element' }
  if (/<script|<foreignObject|\son\w+\s*=/i.test(svg)) return { error: 'no <script>, <foreignObject> or on* handlers: draw with shapes and text only' }
  if (/(?:href|src)\s*=\s*["'](?:https?:|file:|\/\/)/i.test(svg)) return { error: 'no outside links or images: everything must be inside the SVG' }
  const viewBox = svg.match(/viewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/)
  if (!viewBox) return { error: 'the <svg> needs a viewBox="0 0 W H"' }
  const [w, h] = [Number(viewBox[3]), Number(viewBox[4])]
  if (!(w > 0 && h > 0)) return { error: 'the viewBox needs a width and height above 0' }
  return { svg, w, h, ox: Number(viewBox[1]), oy: Number(viewBox[2]) }
}
