import { dirname, join, normalize } from 'node:path'

export type Link = { line: number; target: string }

export function stripCode(text: string): string {
  return text
    .replace(/^(```|~~~)[\s\S]*?^\1/gm, block => block.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, span => ' '.repeat(span.length))
}

export function linksIn(text: string): Link[] {
  const out: Link[] = []
  const lines = stripCode(text).split('\n')
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g)) out.push({ line: i + 1, target: (m[1] ?? m[2])! })
    const ref = /^\s*\[[^\]]+\]:\s*<?(\S+?)>?(\s|$)/.exec(line)
    if (ref) out.push({ line: i + 1, target: ref[1]! })
  })
  return out
}

export function isLocal(target: string): boolean {
  return !/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)
}

export function resolveTarget(file: string, target: string): string {
  const path = decodeURIComponent(target.split('#')[0]!.split('?')[0]!)
  return normalize(path.startsWith('/') ? path.slice(1) : join(dirname(file), path)).replace(/\/$/, '')
}

export function brokenLinks(files: Map<string, string>, exists: (path: string) => boolean): string[] {
  const out: string[] = []
  for (const [file, text] of files) {
    if (!file.endsWith('.md')) continue
    for (const { line, target } of linksIn(text)) {
      if (!isLocal(target)) continue
      const path = resolveTarget(file, target)
      if (path.startsWith('..') || !exists(path)) out.push(`${file}:${line}: ${target} points at nothing`)
    }
  }
  return out
}
