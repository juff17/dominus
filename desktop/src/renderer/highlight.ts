// Colouring the Changes tab's code by language, the parts that need no
// highlighter: which language a file is in, the old and new files rebuilt
// from a whole-file diff, and highlight.js's HTML cut into lines of tokens.
// The colouring itself runs in highlight.worker.ts, off the window's thread.

import type { Parsed } from './diffrows.ts'

// One run of text and the highlight.js class it's drawn with ('' for none).
export type Token = [text: string, cls: string]
// A file's lines, each its tokens, indexed by line number less one.
export type Coloured = Token[][]

// highlight.js's names for the languages highlight.worker.ts registers, by
// extension, by whole file name, and by a shebang's interpreter.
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

// The language a file is coloured in, from its name, then (with no
// extension) its first line's shebang; null for one there's no colouring for.
export function langOf(path: string, firstLine = ''): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const byName = BY_NAME[name] ?? (name.startsWith('dockerfile.') || name.startsWith('containerfile.') ? 'dockerfile' : undefined)
  if (byName) return byName
  const dot = name.lastIndexOf('.')
  if (dot > 0) return BY_EXT[name.slice(dot + 1)] ?? null
  // `#!/usr/bin/env -S python3 -u` and `#!/bin/bash` alike: the program, less its version.
  const m = /^#!\s*(?:\/usr\/bin\/env\s+(?:-\S+\s+)*)?(?:\S*\/)?([\w.-]+)/.exec(firstLine)
  return m ? (BY_SHEBANG[m[1].replace(/[\d.]+$/, '')] ?? null) : null
}

// The old file and the new, as far as a whole-file diff (`full=true`, one
// hunk of every line) holds them: each line at its own number. A side the
// diff has no lines for (a new file's old side) is ''.
export function filesOf(p: Parsed): { old: string; new: string } {
  const old: string[] = []
  const neu: string[] = []
  for (const h of p.hunks)
    for (const l of h.lines) {
      if (l.o !== null) old[l.o - 1] = l.text
      if (l.n !== null) neu[l.n - 1] = l.text
    }
  // A hole (never there in a whole-file diff) stays an empty line, so the
  // lines after it keep their numbers.
  return { old: Array.from(old, l => l ?? '').join('\n'), new: Array.from(neu, l => l ?? '').join('\n') }
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'", '#39': "'" }
const unentity = (s: string): string => s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, e: string) => ENTITY[e])

// highlight.js's HTML, cut at its newlines into lines of tokens. A span open
// across a newline (a comment, a string) goes on into the next line, and
// each token takes its innermost span's class, as the nesting would draw it.
export function linesOfHtml(html: string): Coloured {
  const lines: Coloured = [[]]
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

// A line's tokens when they spell its text exactly; otherwise null, and it
// shows plain (with whitespace ignored, an unchanged line's two sides can
// differ from the file it was coloured from).
export function tokensFor(lines: Coloured | undefined, num: number | null, text: string): Token[] | null {
  const toks = num ? lines?.[num - 1] : undefined
  if (!toks) return null
  let joined = ''
  for (const [t] of toks) joined += t
  return joined === text ? toks : null
}

// What goes to the worker and back: whole files in one language, then each
// one's lines of tokens, or why it couldn't.
export type Ask = { id: number; lang: string; texts: string[] }
export type Answer = { id: number; files: Coloured[] } | { id: number; err: string }

// The one worker, made on first use beside the page's own script (build.mjs
// writes it to dist/), and the asks still waiting on it.
let worker: Worker | null = null
let nextId = 0
const waiting = new Map<number, { ok: (files: Coloured[]) => void; fail: (err: Error) => void }>()

// The files coloured in `lang`, off the window's thread.
export function colourFiles(lang: string, texts: string[]): Promise<Coloured[]> {
  return new Promise((ok, fail) => {
    try {
      if (!worker) {
        const w = new Worker(new URL('highlight.worker.js', location.href))
        w.onmessage = (e: MessageEvent<Answer>) => {
          const a = e.data
          const p = waiting.get(a.id)
          waiting.delete(a.id)
          if (p) 'err' in a ? p.fail(new Error(a.err)) : p.ok(a.files)
        }
        // A worker that won't load or breaks fails every ask, and the next
        // ask makes a new one.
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
      waiting.set(id, { ok, fail })
      worker.postMessage({ id, lang, texts } satisfies Ask)
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)))
    }
  })
}
