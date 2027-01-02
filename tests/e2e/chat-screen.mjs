import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const RULE = '─'.repeat(60)
const DASHES = '╌'.repeat(60)
const WRAP = 50
const GIVES_BACK_MS = 600
const CLEARS_LOST_MS = 200
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const BACK_TAB = '\x1b[Z'
const MODELS = ['Opus 5.6', 'Sonnet 5.6']
const LEVELS = ['Low', 'Medium', 'High']
const MODES = { auto: '⏵⏵ auto mode on', default: '⏸ manual mode on', acceptEdits: '⏵⏵ accept edits on' }

export function chatScreen(file) {
  const state = JSON.parse(readFileSync(file, 'utf8'))
  let typed = state.typed ?? ''
  let at = state.at ?? 0
  let isWriting = false
  let isOnNext = false
  let takesClearsAt = 0
  const given = (state.questions ?? []).map((_, i) => new Set(state.given?.[i]))
  const own = (state.questions ?? []).map((_, i) => state.own?.[i] ?? '')
  const tell = (...entries) => appendFileSync(state.transcript, entries.map(e => `${JSON.stringify({ timestamp: new Date().toISOString(), ...e })}\n`).join(''))
  const save = () => writeFileSync(file, JSON.stringify(state))
  const user = content => ({ type: 'user', message: { role: 'user', content } })
  const placed = () => (state.isSlow ? { uuid: randomUUID(), parentUuid: null } : {})
  const settled = () => {
    writeFileSync(state.session, JSON.stringify({ ...JSON.parse(readFileSync(state.session, 'utf8')), status: 'busy', statusUpdatedAt: Date.now() }))
  }
  const option = (n, label, isOn, extra = '') => ` ${isOn ? '❯' : ' '} ${n}. ${extra}${label}`

  const asked = text => {
    if (text.length <= WRAP) return [`  ${text}`]
    const cut = text.lastIndexOf(' ', WRAP)
    return [`  │ ${text.slice(0, cut)}`, `  │ ${text.slice(cut + 1)}`]
  }
  const body = () => {
    if (state.menu === 'config') return ['▔'.repeat(60), '  Settings  Status   Config', '  ❯ Auto-scroll  on', '  esc to go back']
    if (state.menu === 'search') return ['▔'.repeat(60), '  Settings  Status   Config', '  ⌕ Search', '  esc to close']
    if (state.menu === 'switch') return ['▔'.repeat(60), '  Select model', ...MODELS.map((m, i) => option(i + 1, m, i === state.row)), `  ● ${LEVELS[state.level]} effort ←/→ to adjust`, '  s to use this session only · enter to save · esc to cancel']
    if (state.menu) return ['▔'.repeat(60), '  Select model', '', option(1, 'Opus', true), option(2, 'Haiku', false), '', '  enter to save · esc to cancel']
    if (state.isBash) return ['Claude', '', RULE, '! ls', RULE, '  ! for shell mode']
    if (state.permission) return [RULE, ' Bash command', ...(state.permission.description ? [` ${state.permission.description}`] : []), DASHES, ` ${state.permission.command}`, DASHES, ' Do you want to proceed?', ...state.permission.choices.map((c, i) => option(i + 1, c, i === 0)), '', ' esc to cancel']
    if (state.questions) {
      const q = state.questions[at]
      const tabs = state.questions.length > 1 ? `  Ask  ${state.questions.map((x, i) => `${x.header}${given[i].size ? ' ✔' : ''}`).join('   ')}   Submit` : `  Ask · ${state.questions[0].header}`
      if (!q && state.isCut) return [RULE, '  esc to cancel']
      if (!q) return [RULE, tabs, '', option(1, 'Submit answers', true), option(2, 'Cancel', false), '', '  esc to cancel']
      const tick = i => (q.multiSelect ? `[${given[at].has(i) ? '✔' : ' '}] ` : '')
      return [RULE, tabs, '', ...asked(q.question), '', ...q.options.map((o, i) => option(i + 1, o.label, i === 0, tick(i))), option(q.options.length + 1, own[at] || 'Type something else', isWriting, tick(q.options.length)), ...(q.multiSelect ? [`${isOnNext ? '  ❯ ' : '    '}   ${state.questions.length > 1 ? 'Next' : 'Submit'}`] : []), '', '  esc to cancel']
    }
    if (state.limit) return ['Claude', '', RULE, `❯ ${typed || '\x1b[2mTry "fix the tests"\x1b[0m'}`, RULE, `▲ Usage limit reached · limit resets ${state.limit}`, `  Continuing automatically at ${state.limit} · esc to cancel · /usage-credits to continue now`]
    return ['Claude', '', RULE, `❯ ${typed || '\x1b[2mTry "fix the tests"\x1b[0m'}`, RULE, state.mode ? `  ${MODES[state.mode]}` : state.isBusy ? '  esc to interrupt' : '  ? for shortcuts']
  }
  const titled = () => (state.title ? `\x1b[${process.stdout.rows - 1};1H${RULE} ${state.title} ─` : '')
  const draw = () => process.stdout.write(`\x1b[2J\x1b[H${body().join('\r\n')}${titled()}`)

  const answered = () => {
    const answers = Object.fromEntries(state.questions.map((q, i) => [q.question, [...given[i]].sort().map(n => q.options[n]?.label ?? own[i]).join(', ')]))
    tell({ ...user([{ type: 'tool_result', tool_use_id: state.asked, content: 'Answered' }]), toolUseResult: { answers } })
    delete state.questions
    settled()
    save()
  }
  const digit = n => {
    if (state.permission) {
      const choice = state.permission.choices[n - 1]
      if (!choice) return
      tell(user([{ type: 'tool_result', tool_use_id: state.permission.id, content: /^No/.test(choice) ? 'The user doesn’t want to proceed with this tool use.' : '12 passed', is_error: /^No/.test(choice) }]))
      delete state.permission
      settled()
      save()
    } else if (state.questions) {
      const q = state.questions[at]
      if (!q) return n === 1 ? answered() : undefined
      if (n > q.options.length + 1) return
      const isOwn = n === q.options.length + 1
      if (isOwn) isWriting = true
      if (q.multiSelect) {
        if (!given[at].delete(n - 1)) given[at].add(n - 1)
      } else if (!isOwn) {
        given[at].clear()
        given[at].add(n - 1)
        at++
        if (state.questions.length === 1) answered()
      }
    } else typed += n
  }
  const next = () => {
    isWriting = false
    isOnNext = false
    at++
    if (state.questions.length === 1) answered()
  }
  const right = () => {
    if (!state.questions) return
    if (state.questions.length > 1) next()
    else isOnNext = true
  }
  const left = () => {
    if (state.questions && at > 0) at--
    isWriting = false
    isOnNext = false
  }
  const giveBack = () => {
    state.isBusy = false
    const back = state.unanswered
    delete state.unanswered
    setTimeout(() => {
      typed = back
      state.typed = back
      takesClearsAt = Date.now() + CLEARS_LOST_MS
      save()
      draw()
    }, GIVES_BACK_MS)
  }
  const clearLine = () => {
    if (Date.now() >= takesClearsAt) typed = typed.slice(0, Math.max(0, typed.lastIndexOf('\n')))
  }
  const cancel = () => {
    if (state.menu) {
      if (state.menu === 'config') state.menu = 'search'
      else delete state.menu
      return save()
    }
    if (state.unanswered) return giveBack()
    if (state.isBusy) {
      tell(user([{ type: 'text', text: '[Request interrupted by user]' }]))
      state.isBusy = false
    }
    const id = state.permission?.id ?? state.asked
    if (state.permission || state.questions) tell(user([{ type: 'tool_result', tool_use_id: id, content: 'The user doesn’t want to proceed with this tool use.', is_error: true }]), user([{ type: 'text', text: '[Request interrupted by user for tool use]' }]))
    settled()
    delete state.permission
    delete state.questions
    save()
  }
  const enter = () => {
    if (state.questions && !state.menu) {
      if (!state.questions[at]) return answered()
      if (isOnNext) return next()
      if (!isWriting || state.isDeaf) return
      given[at].add(state.questions[at].options.length)
      if (!state.questions[at].multiSelect) return next()
      isWriting = false
      isOnNext = true
      return
    }
    if (!typed || state.isDeaf) return
    if (typed === '/config') {
      state.menu = 'config'
      save()
    } else if (typed === '/model' && state.canSwitch) {
      Object.assign(state, { menu: 'switch', row: state.row ?? 0, level: state.level ?? 2 })
      save()
    } else if (typed === '/model') {
      state.menu = 'model'
      save()
      tell({ type: 'system', subtype: 'local_command', content: '<command-name>/model</command-name><command-args></command-args>' })
    } else {
      const [, command, args = ''] = /^(\/\S+)\s*([\s\S]*)$/.exec(typed) ?? []
      tell({ ...user(command ? `<command-message>${command.slice(1)}</command-message>\n<command-name>${command}</command-name>\n<command-args>${args}</command-args>` : state.isTagged ? `\n\n<pasted_content id="8dfd">\n${typed}\n</pasted_content id="8dfd">\n` : typed), ...placed() })
      settled()
      if (state.isSlow) Object.assign(state, { unanswered: typed, isBusy: true })
    }
    typed = ''
  }

  process.stdin.setRawMode(true)
  process.stdout.write('\x1b[?2004h')
  const write = text => {
    if (isWriting) own[at] += text
    else typed += text
  }
  let rest = ''
  process.stdin.on('data', data => {
    rest += String(data)
    while (rest) {
      if (rest.startsWith(PASTE_START)) {
        const end = rest.indexOf(PASTE_END)
        if (end < 0) return
        write(rest.slice(PASTE_START.length, end).replaceAll('\r', '\n'))
        rest = rest.slice(end + PASTE_END.length)
        continue
      }
      if (rest.startsWith(BACK_TAB)) {
        rest = rest.slice(BACK_TAB.length)
        if (state.mode) {
          const names = Object.keys(MODES)
          state.mode = names[(names.indexOf(state.mode) + 1) % names.length]
          save()
        }
        continue
      }
      if (state.menu === 'switch' && /^(\x1b\[[ABCD]|s)/.test(rest)) {
        const pressed = rest[0] === 's' ? 's' : rest.slice(0, 3)
        rest = rest.slice(pressed.length)
        state.row += { '\x1b[A': -1, '\x1b[B': 1 }[pressed] ?? 0
        state.level += { '\x1b[D': -1, '\x1b[C': 1 }[pressed] ?? 0
        if (pressed === 's') {
          delete state.menu
          tell(user(`<local-command-stdout>Set model to \`${MODELS[state.row]}\` for this session only with \`${LEVELS[state.level].toLowerCase()}\` effort</local-command-stdout>`))
        }
        save()
        continue
      }
      const isRight = rest.startsWith('\x1b[C')
      const isLeft = rest.startsWith('\x1b[D')
      const key = rest[0]
      rest = rest.slice(isRight || isLeft ? 3 : 1)
      if (isRight) right()
      else if (isLeft) left()
      else if (key === '\x1b') cancel()
      else if (key === '\r') enter()
      else if (key === '\x15') clearLine()
      else if (/[1-9]/.test(key) && !isWriting) digit(Number(key))
      else write(key)
    }
    if (state.isSlow) {
      state.typed = typed
      save()
    }
    if (state.questions) {
      Object.assign(state, { at, own, given: given.map(g => [...g]) })
      save()
    }
    draw()
  })
  draw()
  setInterval(() => {}, 1000)
}
