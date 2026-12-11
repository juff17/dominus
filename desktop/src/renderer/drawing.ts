export type Kind = 'mermaid' | 'svg'

type Mermaid = {
  initialize(config: object): void
  render(id: string, text: string): Promise<{ svg: string }>
}

const FONT = '"JetBrains Mono", ui-monospace, monospace'

export const MERMAID_CONFIG = {
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'base',
  fontFamily: FONT,
  themeVariables: {
    darkMode: true,
    background: '#0a0b0b',
    fontFamily: FONT,
    textColor: '#d9e9e3',
    primaryColor: '#262b2a',
    primaryTextColor: '#d9e9e3',
    primaryBorderColor: '#86afe2',
    secondaryColor: '#373d3c',
    tertiaryColor: '#161818',
    lineColor: '#8aa59d',
    edgeLabelBackground: '#0a0b0b',
    clusterBkg: '#101212',
    clusterBorder: '#bb9ee2',
    noteBkgColor: '#373d3c',
    noteTextColor: '#d9e9e3',
    noteBorderColor: '#e6d27c',
    actorBkg: '#262b2a',
    actorBorder: '#86afe2',
    actorTextColor: '#d9e9e3',
    signalColor: '#8aa59d',
    signalTextColor: '#d9e9e3',
    dropShadow: 'none',
  },
}

let loading: Promise<Mermaid> | undefined

function loadMermaid(): Promise<Mermaid> {
  loading ??= new Promise<Mermaid>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'mermaid.min.js'
    script.onload = () => {
      const mermaid = (window as { mermaid?: Mermaid }).mermaid
      if (!mermaid) return reject(new Error('mermaid.js didn’t load'))
      mermaid.initialize(MERMAID_CONFIG)
      resolve(mermaid)
    }
    script.onerror = () => reject(new Error('mermaid.js didn’t load'))
    document.head.append(script)
  }).catch(err => {
    loading = undefined
    throw err
  })
  return loading
}

let drawn = 0

export type Picture = { svg: string; width: number; height: number }

export async function drawSource(kind: Kind, source: string): Promise<Picture> {
  if (kind === 'svg') return sized(source)
  const mermaid = await loadMermaid()
  const { svg } = await mermaid.render(`diagram-${++drawn}`, source)
  return sized(svg)
}

const ROOT = /<svg\b[^>]*>/

export function sized(svg: string): Picture {
  const root = ROOT.exec(svg)?.[0]
  if (!root) throw new Error('The source has no <svg> element.')
  const box = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(root)
  const attr = (name: string) => Number(new RegExp(`\\s${name}\\s*=\\s*["']([\\d.]+)(px)?["']`).exec(root)?.[1])
  const width = Number(box?.[1]) || attr('width')
  const height = Number(box?.[2]) || attr('height')
  if (!(width > 0 && height > 0)) throw new Error('The SVG has no size: it needs a viewBox.')
  let tag = root.replace(/\s(width|height|style)\s*=\s*("[^"]*"|'[^']*')/g, '')
  if (!/\sxmlns\s*=/.test(tag)) tag = tag.replace(/^<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"')
  tag = tag.replace(/^<svg\b/, `<svg width="${width}" height="${height}"`)
  return { svg: svg.replace(root, tag), width, height }
}
