// Reading a bash command line into the simple commands bash would run, for
// the approval guard: each command's words with quotes removed, the text its
// here-documents and here-strings feed it, and the files its redirections
// name. Commands inside $(...), backticks, process substitutions and
// unquoted here-documents land in the same flat list, since they run too.

export type Command = { words: string[]; stdin: string[]; targets: string[] }

const newCommand = (): Command => ({ words: [], stdin: [], targets: [] })

// $( inside $( deeper than this: the lexer stops rather than recurse until
// the stack runs out.
const MAX_NEST = 40

// An unclosed quote or substitution; `at` is where it opened, so the lines
// before it, which bash still runs, can be read on their own.
export class LexError extends Error {
  at: number
  constructor(message: string, at: number) {
    super(message)
    this.name = 'LexError'
    this.at = at
  }
}

type Pending = { delimiter: string; stripTabs: boolean; quoted: boolean; stdin: string[] }
type State = { cmd: Command; word: string[] | null; quoted: boolean; redirect: string | null }

const REDIRECTS = ['<<<', '<<-', '<<', '<>', '>>', '>|', '>&', '<&', '<', '>']
const DOUBLE_OPS = new Set([';;', ';&', '&&', '||', '|&'])

const pushAll = (into: Command[], from: Command[]): void => {
  for (const c of from) into.push(c)
}

export class Lexer {
  s: string
  commands: Command[] = []
  nest: number

  constructor(text: string, nest = 0) {
    this.s = text
    this.nest = nest
  }

  deeper(at: number): void {
    this.nest += 1
    if (this.nest > MAX_NEST) throw new LexError('nested too deep', at)
  }

  run(): Command[] {
    this.script(0, false)
    return this.commands
  }

  // Lexes from `start` to the end, or with `stop` up to the ) that closes a
  // $( or <(, and returns the index after it.
  script(start: number, stop: boolean): number {
    const s = this.s
    const n = s.length
    let i = start
    const opened = start - 2
    if (stop) this.deeper(opened)
    const st: State = { cmd: newCommand(), word: null, quoted: false, redirect: null }
    // Here-documents whose bodies start after this line.
    const pending: Pending[] = []
    let depth = 0

    const add = (text: string, quoted = false): void => {
      if (st.word === null) st.word = []
      st.word.push(text)
      st.quoted = st.quoted || quoted
    }
    const endWord = (): void => {
      const word = st.word
      if (word === null) return
      const text = word.join('')
      const redirect = st.redirect
      const cmd = st.cmd
      if (redirect === '<<' || redirect === '<<-') pending.push({ delimiter: text, stripTabs: redirect === '<<-', quoted: st.quoted, stdin: cmd.stdin })
      else if (redirect === '<<<') cmd.stdin.push(text)
      else if (redirect === null) cmd.words.push(text)
      else cmd.targets.push(text)
      st.word = null
      st.quoted = false
      st.redirect = null
    }
    const endCommand = (): void => {
      endWord()
      const cmd = st.cmd
      if (cmd.words.length || cmd.stdin.length || cmd.targets.length) this.commands.push(cmd)
      st.cmd = newCommand()
    }

    while (i < n) {
      const c = s[i]
      if (c === '\\') {
        if (s.startsWith('\n', i + 1)) {
          i += 2
          continue
        }
        add(s.slice(i + 1, i + 2), true)
        i += 2
      } else if (s.startsWith("$'", i)) {
        // ANSI-C quoting: \' inside doesn't end it.
        let j = i + 2
        while (j < n && s[j] !== "'") j += s[j] === '\\' ? 2 : 1
        if (j >= n) throw new LexError("unclosed $'", i)
        add(s.slice(i + 2, j).replace(/\\(.)/g, '$1'), true)
        i = j + 1
      } else if (c === "'") {
        const j = s.indexOf("'", i + 1)
        if (j < 0) throw new LexError("unclosed '", i)
        add(s.slice(i + 1, j), true)
        i = j + 1
      } else if (c === '"') {
        const [text, next] = this.quoted(i + 1, '"')
        add(text, true)
        i = next
      } else if (s.startsWith('$((', i)) {
        const j = this.arithmetic(i + 3)
        add(s.slice(i, j))
        i = j
      } else if (s.startsWith('$(', i) || ((c === '<' || c === '>') && s.startsWith('(', i + 1))) {
        const j = this.script(i + 2, true)
        add(s.slice(i, j))
        i = j
      } else if (s.startsWith('${', i)) {
        const [text, next] = this.quoted(i + 2, '}')
        add(`\${${text}}`)
        i = next
      } else if (c === '`') {
        const j = this.backtick(i + 1)
        add(s.slice(i, j))
        i = j
      } else if (c === ' ' || c === '\t') {
        endWord()
        i += 1
      } else if (c === '#' && st.word === null) {
        const j = s.indexOf('\n', i)
        i = j < 0 ? n : j
      } else if (c === '\n') {
        endCommand()
        i = this.heredocs(i + 1, pending)
        pending.length = 0
      } else if (s.startsWith('((', i) && st.word === null && !st.cmd.words.length && this.closesAsArithmetic(i)) {
        // An arithmetic command: its << is a shift, not a here-document.
        // ((cmd) ) is two subshells, and lexed as such below.
        i = this.arithmetic(i + 2)
      } else if (c === '&' && s.startsWith('>', i + 1)) {
        endWord()
        st.redirect = 'target'
        i += s.startsWith('>>', i + 1) ? 3 : 2
      } else if (c === '<' || c === '>') {
        const word = st.word
        if (word !== null && /^[0-9]+$/.test(word.join('')) && !st.quoted) {
          // The file descriptor of 2>.
          st.word = null
          st.quoted = false
        } else endWord()
        const op = REDIRECTS.find(o => s.startsWith(o, i)) ?? c
        st.redirect = op === '<<<' || op === '<<-' || op === '<<' ? op : 'target'
        i += op.length
      } else if (c === '(' && st.word !== null && !st.quoted && s.indexOf(')', i) > i) {
        // zsh's glob group, api.(tok)en: part of the word, as braces the
        // guard expands ({tok,} is tok, or nothing).
        const j = s.indexOf(')', i)
        add(`{${s.slice(i + 1, j).replaceAll('|', ',')},}`)
        i = j + 1
      } else if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
        endCommand()
        if (c === '(') depth += 1
        else if (c === ')') {
          if (depth === 0 && stop) {
            this.nest -= 1
            return i + 1
          }
          depth -= 1
        }
        i += DOUBLE_OPS.has(s.slice(i, i + 2)) ? 2 : 1
      } else {
        add(c)
        i += 1
      }
    }
    if (stop) throw new LexError('unclosed $(', opened)
    endCommand()
    return n
  }

  // Whether the (( at i is closed by an adjacent )): else it's a subshell in
  // a subshell, ((cmd) ), which runs cmd.
  closesAsArithmetic(i: number): boolean {
    const s = this.s
    const n = Math.min(s.length, i + 20_000)
    let depth = 0
    let j = i
    while (j < n) {
      const c = s[j]
      if (c === "'" || c === '"') {
        j = s.indexOf(c, j + 1)
        if (j < 0) return true
      } else if (c === '(') depth += 1
      else if (c === ')') {
        depth -= 1
        if (depth === 1) return s.startsWith(')', j + 1)
      }
      j += 1
    }
    return true
  }

  // Reads double-quoted text from `start` up to `end` (null for the end of
  // the text), lexing the $(...) and backticks in it, and returns the text
  // and the index after `end`.
  quoted(start: number, end: string | null): [string, number] {
    const s = this.s
    const n = s.length
    const out: string[] = []
    let i = start
    while (i < n) {
      const c = s[i]
      if (c === end) return [out.join(''), i + 1]
      if (c === '\\' && i + 1 < n) {
        out.push('$`"\\\n'.includes(s[i + 1]) ? s[i + 1] : s.slice(i, i + 2))
        i += 2
        continue
      }
      let j: number
      if (s.startsWith('$((', i)) j = this.arithmetic(i + 3)
      else if (s.startsWith('$(', i)) j = this.script(i + 2, true)
      else if (c === '`') j = this.backtick(i + 1)
      else {
        out.push(c)
        i += 1
        continue
      }
      out.push(s.slice(i, j))
      i = j
    }
    if (end === null) return [out.join(''), n]
    throw new LexError(`unclosed ${end}`, start - 1)
  }

  // Skips $(( ... )) or (( ... )) from just inside it, lexing any $(...) in
  // it, and returns the index after the closing parentheses.
  arithmetic(start: number): number {
    const s = this.s
    const n = s.length
    let depth = 2
    let i = start
    const opened = start - 2
    this.deeper(opened)
    while (i < n) {
      if (s.startsWith('$((', i)) i = this.arithmetic(i + 3)
      else if (s.startsWith('$(', i)) i = this.script(i + 2, true)
      else if (s[i] === '`') i = this.backtick(i + 1)
      else {
        depth += s[i] === '(' ? 1 : s[i] === ')' ? -1 : 0
        i += 1
        if (depth === 0) {
          this.nest -= 1
          return i
        }
      }
    }
    throw new LexError('unclosed $((', opened)
  }

  // Lexes the command in `...` from just inside it and returns the index
  // after the closing backtick.
  backtick(start: number): number {
    const s = this.s
    const n = s.length
    let j = start
    while (j < n && s[j] !== '`') j += s[j] === '\\' ? 2 : 1
    if (j >= n) throw new LexError('unclosed `', start - 1)
    const inner = s.slice(start, j).replace(/\\([`$\\])/g, '$1')
    pushAll(this.commands, new Lexer(inner, this.nest + 1).run())
    return j + 1
  }

  // Reads the bodies of the here-documents opened on the line that just
  // ended, from `start`, and returns the index after the last one. An
  // unquoted delimiter means the shell expands the body, so its $(...) and
  // backticks run.
  heredocs(start: number, pending: Pending[]): number {
    const s = this.s
    const n = s.length
    let i = start
    for (const doc of pending) {
      const lines: string[] = []
      while (i < n) {
        let j = s.indexOf('\n', i)
        if (j < 0) j = n
        const line = s.slice(i, j)
        i = Math.min(j + 1, n)
        if ((doc.stripTabs ? line.replace(/^\t+/, '') : line) === doc.delimiter) break
        lines.push(line)
      }
      let body = lines.join('\n')
      if (!doc.quoted) {
        const inner = new Lexer(body, this.nest + 1)
        body = inner.quoted(0, null)[0]
        pushAll(this.commands, inner.commands)
      }
      doc.stdin.push(body)
    }
    return i
  }
}

const SHLEX_SPACE = ' \t\r\n'

// What shlexSplit throws where shlex raises ValueError.
export class ShlexError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShlexError'
  }
}

// shlex.split in POSIX mode: words split at whitespace, '...' literal, "..."
// with \ escaping only " and \, \ outside quotes escaping anything. An
// unclosed quote or a trailing \ throws.
export function shlexSplit(s: string): string[] {
  const out: string[] = []
  let cur: string | null = null
  let i = 0
  const n = s.length
  while (i < n) {
    const c = s[i]
    if (SHLEX_SPACE.includes(c)) {
      if (cur !== null) out.push(cur)
      cur = null
      i += 1
    } else if (c === '\\') {
      if (i + 1 >= n) throw new ShlexError('No escaped character')
      cur = (cur ?? '') + s[i + 1]
      i += 2
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1)
      if (j < 0) throw new ShlexError('No closing quotation')
      cur = (cur ?? '') + s.slice(i + 1, j)
      i = j + 1
    } else if (c === '"') {
      let text = ''
      i += 1
      for (;;) {
        if (i >= n) throw new ShlexError('No closing quotation')
        const ch = s[i]
        if (ch === '"') {
          i += 1
          break
        }
        if (ch === '\\') {
          if (i + 1 >= n) throw new ShlexError('No escaped character')
          text += s[i + 1] === '"' || s[i + 1] === '\\' ? s[i + 1] : ch + s[i + 1]
          i += 2
          continue
        }
        text += ch
        i += 1
      }
      cur = (cur ?? '') + text
    } else {
      cur = (cur ?? '') + c
      i += 1
    }
  }
  if (cur !== null) out.push(cur)
  return out
}
