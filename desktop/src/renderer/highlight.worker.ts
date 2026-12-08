// The Changes tab's highlighter, in a Web Worker so a big file colours
// without holding up the window. It takes whole files and gives back their
// lines as tokens (highlight.ts), so a line deep in a comment or a string is
// coloured as part of it.

import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import go from 'highlight.js/lib/languages/go'
import ini from 'highlight.js/lib/languages/ini'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import less from 'highlight.js/lib/languages/less'
import lua from 'highlight.js/lib/languages/lua'
import makefile from 'highlight.js/lib/languages/makefile'
import markdown from 'highlight.js/lib/languages/markdown'
import nix from 'highlight.js/lib/languages/nix'
import php from 'highlight.js/lib/languages/php'
import python from 'highlight.js/lib/languages/python'
import qml from 'highlight.js/lib/languages/qml'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import scss from 'highlight.js/lib/languages/scss'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { type Answer, type Ask, type Coloured, linesOfHtml } from './highlight.ts'

const LANGUAGES = { bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, less, lua, makefile, markdown, nix, php, python, qml, ruby, rust, scss, sql, swift, typescript, xml, yaml }
for (const [name, fn] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, fn)

// A file whose language isn't registered comes back as one plain token a
// line, so the tab shows it as it always has.
const colour = (text: string, lang: string): Coloured => (hljs.getLanguage(lang) ? linesOfHtml(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value) : text.split('\n').map(l => (l ? [[l, '']] : [])))

self.onmessage = (e: MessageEvent<Ask>) => {
  const { id, lang, texts } = e.data
  let answer: Answer
  try {
    answer = { id, files: texts.map(t => colour(t, lang)) }
  } catch (err) {
    answer = { id, err: err instanceof Error ? err.message : String(err) }
  }
  self.postMessage(answer)
}
