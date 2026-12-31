import { createRequire } from 'node:module'
import { join } from 'node:path'
import { REPO } from '../../harness.mjs'
import { notOneOf, unclean } from '../clean.mjs'
import { fromDesktop } from '../desktop.mjs'
import { bent, text, value } from '../junk.mjs'
import { PROJECT, pullUrl } from '../../fixtures/names.ts'

const HTML = ['<b>', '</b>', '<strong>', '<pre>', '</pre>', '<code>', '</code>', '<table>', '<tr>', '<td>', '</td>', '</table>', '<a href="https://a.dev/x">', '<a href="javascript:alert(1)">', '</a>', '<img src=x alt="y">', '<a ', '<td ', '<details>', '<summary>', '</summary>', '<li>', '<br>', '<h2>', '</h2>', '<blockquote>', '</blockquote>', '<!--', '-->', '<script>', '&lt;', '&#x41;', '&constructor;', '&#xE002;0&#xE003;', '&#57344;0&#57345;', '&amp;']
const MARKDOWN = ['# ', '- ', '1. ', '> ', '| a | b |', '|---|---|', '```', '```ts', '~~~', '**', '*', '__', '_', '`', '[a](https://a.dev)', '[x](javascript:alert(1))', '![i](a.png)', '![', '*a ', '[Image #1]', '~~', '---', 'https://a.dev/x', '[![b](a.png)](https://a.dev)', '<https://a.dev>', '````md', '3. ', '\\', '\n', '\n\n', '  ', 'words', '\uE0000\uE001', '\uE0020\uE003', '\uE0021\uE003', '\uE0029\uE003']
const DIFF = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,4 +1,5 @@ fn\n a\n-b\n+c\n+d\n e\n@@ -20 +21 @@\n-x\n+y\n'
const DIFF_WORDS = ['@@ -1,4 +1,5 @@', '@@ -999999999999 +1 @@', '@@ -0,0 +1 @@', '\n+', '\n-', '\n ', 'Binary files a and b differ', 'diff --git ', '\\ No newline']
const PATHS = ['a.ts', 'constructor', 'Dockerfile', 'x.toString', '.bashrc', 'src/__proto__', 'a.b.py', 'run']
const CODE = ['const a = 1', '/*', '*/', '"', "'", '`', '<div>', '&lt;', '${', '//', '#', '\n', 'def f():', '{', '}', '<span class="x">', '</span>']
const LANGUAGES = ['typescript', 'python', 'bash', 'json', 'yaml', 'xml', 'markdown', 'css', 'sql', 'go', 'rust']
const MOST_CODE = 4000
const REF = 'See backend/core/a.ts:12-14, `b.ts:3` and [this](https://a.dev/x) or https://b.dev/y.'
const ROUTES = [{ kind: 'agent', id: 'a:1', tab: 'terminal' }, { kind: 'page', page: 'board' }, { screen: 'tickets', id: 'x' }]

const hrefsIn = v => (Array.isArray(v) ? v.flatMap(hrefsIn) : typeof v === 'object' && v !== null ? [...(typeof v.href === 'string' ? [v.href] : []), ...(typeof v.url === 'string' ? [v.url] : []), ...Object.values(v).flatMap(hrefsIn)] : [])
const notWeb = v => hrefsIn(v).find(href => !/^https?:\/\//i.test(href))

export async function open() {
  const { forgeMarkdown } = await fromDesktop('renderer/forgehtml.ts')
  const { blocks, listTree } = await fromDesktop('renderer/markdown.ts')
  const { diffMarkdown } = await fromDesktop('renderer/markdowndiff.ts')
  const { codeUrl, links, pieces } = await fromDesktop('renderer/refs.ts')
  const { changeStarts, inlineRows, noteLine, noteText, parseHunks, splitRows } = await fromDesktop('renderer/diffrows.ts')
  const { filesOf, langOf, linesOfHtml, tokensFor } = await fromDesktop('renderer/highlight.ts')
  const { mainRoute, popAddress, popHash, popOfHash, routeHash, routeOfHash } = await fromDesktop('main/popaddress.ts')
  const { eventRows, eventText, tagLabel, tagTone } = await fromDesktop('renderer/screens/event-history.ts')
  const { Tone } = await fromDesktop('renderer/states.ts')
  const { matching, startedOver, typedPath, upFrom } = await fromDesktop('renderer/folderpath.ts')
  const hljs = createRequire(join(REPO, 'desktop/package.json'))('highlight.js')
  const notes = { forge: 0, markdown: 0, diffs: 0, code: 0, refs: 0, routes: 0, events: 0 }
  let shown = ''
  const near = (r, words) => {
    shown = text(r, words)
    return shown
  }

  const RUNS = {
    forge: r => {
      const said = near(r, [...HTML, ...MARKDOWN])
      const got = blocks(forgeMarkdown(said))
      const odd = notWeb(got)
      return odd === undefined ? unclean(got) : `a comment shows a link to ${JSON.stringify(odd)}`
    },
    markdown: r => {
      const said = near(r, MARKDOWN)
      const got = blocks(said)
      const odd = notWeb(got)
      if (odd !== undefined) return `text shows a link to ${JSON.stringify(odd)}`
      if (JSON.stringify(got).includes('undefined') && !said.includes('undefined')) return 'text shows the word undefined, which nobody wrote'
      for (const b of got) if (b.t === 'list') listTree(b.items)
      return unclean(diffMarkdown(said.slice(0, MOST_CODE), bent(r, said.slice(0, MOST_CODE), MARKDOWN)))
    },
    diffs: r => {
      shown = bent(r, DIFF, DIFF_WORDS)
      const parsed = parseHunks(shown)
      const isFull = r.chance(0.5)
      const rows = splitRows(parsed, isFull)
      changeStarts(rows)
      for (const row of inlineRows(parsed, isFull)) {
        const line = noteLine(row)
        if (line) noteText('a.ts', line.n ?? 0, line.text, 'x')
      }
      const files = filesOf(parsed)
      return typeof files.old === 'string' && typeof files.new === 'string' ? unclean(rows) : 'a diff with no text'
    },
    code: r => {
      const path = r.chance(0.7) ? r.pick(PATHS) : bent(r, r.pick(PATHS))
      const code = near(r, CODE).slice(0, MOST_CODE)
      shown = `${path}\n${code}`
      const lang = langOf(path, r.pick(['', '#!/usr/bin/env python3', '#!/bin/constructor']))
      if (lang !== null && (typeof lang !== 'string' || !hljs.getLanguage(lang)) && lang !== 'qml') return `${JSON.stringify(path)} is taken for a language called ${typeof lang === 'string' ? lang : typeof lang}`
      const language = r.pick(LANGUAGES)
      shown = `${language}\n${code}`
      const lines = linesOfHtml(hljs.highlight(code, { language, ignoreIllegals: true }).value)
      const isOther = code.split('\n').some((line, i) => (tokensFor(lines, i + 1, line) ?? [[line]]).map(([t]) => t).join('') !== line)
      return isOther ? 'the colored code is not the code' : ''
    },
    refs: r => {
      shown = r.chance(0.5) ? bent(r, REF, ['`', ':', '/', '[', '](', ')', 'https://', '..']) : text(r, [REF])
      const pr = { url: pullUrl(77), project: PROJECT, forge: 'github' }
      const got = [...pieces(shown, (path, start, end) => codeUrl(pr, 'abc', path, start, end)), ...links(shown)]
      const odd = notWeb(got)
      if (odd !== undefined) return `a reference links to ${JSON.stringify(odd)}`
      typedPath(shown)
      upFrom(shown)
      startedOver('/a/', shown)
      matching([{ name: 'a' }], shown)
      return ''
    },
    routes: r => {
      const raw = r.chance(0.5) ? { ...r.pick(ROUTES), [r.pick(['id', 'tab', 'page', 'screen', 'kind'])]: value(r) } : value(r)
      shown = JSON.stringify(raw)
      const address = popAddress(raw)
      if (address && JSON.stringify(popOfHash(popHash(address))) !== JSON.stringify(address)) return 'a window’s address reads back as another'
      const route = mainRoute(raw)
      if (route && JSON.stringify(routeOfHash(routeHash(route))) !== JSON.stringify(route)) return 'a route reads back as another'
      const hash = `#${r.pick(['pop/agent/', 'pop/page/', 'go/', ''])}${text(r)}`
      popOfHash(hash)
      routeOfHash(hash)
      return ''
    },
    events: r => {
      const line = `[${r.pick(['failed', 'constructor', '__proto__', 'stage'])}] ${text(r)}`
      shown = line
      const event = { line, tag: line.slice(1, line.indexOf(']')), at: 1 }
      eventText(event)
      eventRows([{ task: 't', startedAt: 1, ended: null, events: [event] }])
      return notOneOf(tagTone(event.tag, line), Object.values(Tone), 'a tag’s tone') || (typeof tagLabel(event.tag) === 'string' ? '' : `the tag ${event.tag} has no label`)
    },
  }

  return {
    shown: () => JSON.stringify(shown),
    notes: () => notes,
    run: r => {
      const kind = r.pick(['forge', 'forge', ...Object.keys(RUNS)])
      notes[kind]++
      return RUNS[kind](r) || null
    },
  }
}
