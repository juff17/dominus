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
import { type Answer, type Ask, type Colored, linesOfHtml, startOf } from './highlight.ts'

const LANGUAGES = { bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, less, lua, makefile, markdown, nix, php, python, qml, ruby, rust, scss, sql, swift, typescript, xml, yaml }
for (const [name, fn] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, fn)

const color = (text: string, lang: string): Colored => (hljs.getLanguage(lang) ? linesOfHtml(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value) : text.split('\n').map(l => (l ? [[l, '']] : [])))

self.onmessage = (e: MessageEvent<Ask>) => {
  const { id, lang, texts } = e.data
  const say = (answer: Answer) => self.postMessage(answer)
  try {
    const starts = texts.map(startOf)
    if (starts.some(s => s !== null)) say({ id, files: texts.map((t, i) => color(starts[i] ?? t, lang)), isStart: true })
    say({ id, files: texts.map(t => color(t, lang)), isStart: false })
  } catch (err) {
    say({ id, err: err instanceof Error ? err.message : String(err) })
  }
}
