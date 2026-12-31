import { own } from '../../../backend/core/own.ts'
import type { Parsed } from './diffrows.ts'

export type Token = [text: string, cls: string]
export type Colored = Token[][]

const BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', pyi: 'python', pyw: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby',
  sh: 'bash', bash: 'bash', zsh: 'bash', ksh: 'bash',
  json: 'json', jsonc: 'json', json5: 'json', webmanifest: 'json',
  yml: 'yaml', yaml: 'yaml',
  toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini', desktop: 'ini',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  html: 'xml', htm: 'xml', xhtml: 'xml', xml: 'xml', svg: 'xml', plist: 'xml',
  css: 'css', scss: 'scss', less: 'less',
  sql: 'sql',
  dockerfile: 'dockerfile', containerfile: 'dockerfile',
  c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'csharp',
  kt: 'kotlin', kts: 'kotlin',
  swift: 'swift',
  php: 'php',
  lua: 'lua',
  nix: 'nix',
  qml: 'qml',
  mk: 'makefile',
  diff: 'diff', patch: 'diff',
}
const BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile',
  makefile: 'makefile', gnumakefile: 'makefile',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', vagrantfile: 'ruby',
  '.bashrc': 'bash', '.bash_profile': 'bash', '.profile': 'bash', '.zshrc': 'bash', '.zprofile': 'bash', '.zshenv': 'bash', pkgbuild: 'bash',
  '.gitconfig': 'ini', '.editorconfig': 'ini',
}
const BY_SHEBANG: Record<string, string> = {
  sh: 'bash', bash: 'bash', zsh: 'bash', dash: 'bash', ksh: 'bash',
  python: 'python',
  node: 'javascript', bun: 'javascript',
  deno: 'typescript', tsx: 'typescript', 'ts-node': 'typescript',
  ruby: 'ruby',
  php: 'php',
  lua: 'lua',
}

export function langOf(path: string, firstLine = ''): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const byName = own(BY_NAME, name) ?? (name.startsWith('dockerfile.') || name.startsWith('containerfile.') ? 'dockerfile' : undefined)
  if (byName) return byName
  const dot = name.lastIndexOf('.')
  if (dot > 0) return own(BY_EXT, name.slice(dot + 1)) ?? null
  const m = /^#!\s*(?:\/usr\/bin\/env\s+(?:-\S+\s+)*)?(?:\S*\/)?([\w.-]+)/.exec(firstLine)
  return m ? (own(BY_SHEBANG, m[1].replace(/[\d.]+$/, '')) ?? null) : null
}

const MOST_LINES = 1_000_000

export function filesOf(p: Parsed): { old: string; new: string } {
  if (p.hunks.some(h => Math.max(h.o, h.n) > MOST_LINES)) return { old: '', new: '' }
  const old: string[] = []
  const neu: string[] = []
  for (const h of p.hunks)
    for (const l of h.lines) {
      if (l.o !== null) old[l.o - 1] = l.text
      if (l.n !== null) neu[l.n - 1] = l.text
    }
  return { old: Array.from(old, l => l ?? '').join('\n'), new: Array.from(neu, l => l ?? '').join('\n') }
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'", '#39': "'" }
const unentity = (s: string): string => s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, e: string) => ENTITY[e])

export function linesOfHtml(html: string): Colored {
  const lines: Colored = [[]]
  const open: string[] = []
  for (const m of html.matchAll(/<span class="([^"]*)">|<\/span>|[^<]+/g)) {
    if (m[1] !== undefined) open.push(m[1])
    else if (m[0] === '</span>') open.pop()
    else {
      const cls = open.at(-1) ?? ''
      unentity(m[0])
        .split('\n')
        .forEach((text, i) => {
          if (i) lines.push([])
          if (text) lines[lines.length - 1].push([text, cls])
        })
    }
  }
  return lines
}

export function tokensFor(lines: Colored | undefined, num: number | null, text: string): Token[] | null {
  const toks = num ? lines?.[num - 1] : undefined
  if (!toks) return null
  let joined = ''
  for (const [t] of toks) joined += t
  return joined === text ? toks : null
}

export type Ask = { id: number; lang: string; texts: string[] }
export type Answer = { id: number; files: Colored[]; isStart: boolean } | { id: number; err: string }

let worker: Worker | null = null
let nextId = 0
const waiting = new Map<number, { start: (files: Colored[]) => void; ok: (files: Colored[]) => void; fail: (err: Error) => void }>()

const START_LINES = 400
export function startOf(text: string): string | null {
  let end = -1
  for (let n = 0; n < START_LINES; n++) {
    end = text.indexOf('\n', end + 1)
    if (end < 0) return null
  }
  return text.slice(0, end)
}

export function colorFiles(lang: string, texts: string[], start: (files: Colored[]) => void): Promise<Colored[]> {
  return new Promise((ok, fail) => {
    try {
      if (!worker) {
        const w = new Worker(new URL('highlight.worker.js', location.href))
        w.onmessage = (e: MessageEvent<Answer>) => {
          const a = e.data
          const p = waiting.get(a.id)
          if ('files' in a && a.isStart) return p?.start(a.files)
          waiting.delete(a.id)
          if (p) 'err' in a ? p.fail(new Error(a.err)) : p.ok(a.files)
        }
        w.onerror = e => {
          e.preventDefault()
          for (const p of waiting.values()) p.fail(new Error(e.message || "the highlighter didn't load"))
          waiting.clear()
          w.terminate()
          if (worker === w) worker = null
        }
        worker = w
      }
      const id = nextId++
      waiting.set(id, { start, ok, fail })
      worker.postMessage({ id, lang, texts } satisfies Ask)
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)))
    }
  })
}
