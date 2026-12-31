import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const RULE = '─'.repeat(60)

export function chatScreen(file) {
  const state = JSON.parse(readFileSync(file, 'utf8'))
  let typed = state.typed ?? ''
  let isMenu = false
  let at = 0
  const given = (state.questions ?? []).map(() => new Set())
  const tell = (...entries) => appendFileSync(state.transcript, entries.map(e => `${JSON.stringify({ timestamp: new Date().toISOString(), ...e })}\n`).join(''))
  const save = () => writeFileSync(file, JSON.stringify(state))
  const user = content => ({ type: 'user', message: { role: 'user', content } })
  const settled = () => {
    writeFileSync(state.session, JSON.stringify({ ...JSON.parse(readFileSync(state.session, 'utf8')), status: 'busy', statusUpdatedAt: Date.now() }))
  }
  const option = (n, label, isOn, extra = '') => ` ${isOn ? '❯' : ' '} ${n}. ${extra}${label}`

  const body = () => {
    if (isMenu) return ['▔'.repeat(60), '  Select model', '', option(1, 'Opus', true), option(2, 'Haiku', false), '', '  enter to save · esc to cancel']
    if (state.permission) return [RULE, ' Bash command', '', `   ${state.permission.command}`, '', ' Do you want to proceed?', ...state.permission.choices.map((c, i) => option(i + 1, c, i === 0)), '', ' esc to cancel']
    if (state.questions) {
      const q = state.questions[at]
      if (!q) return [RULE, '  Ask  Submit', '', option(1, 'Submit answers', true), option(2, 'Cancel', false), '', '  esc to cancel']
      const tick = i => (q.multiSelect ? `[${given[at].has(i) ? '✔' : ' '}] ` : '')
      return [RULE, '  Ask', '', `  ${q.question}`, '', ...q.options.map((o, i) => option(i + 1, o.label, i === 0, tick(i))), option(q.options.length + 1, 'Type something else', false), '', '  esc to cancel']
    }
    return ['Claude', '', RULE, `❯ ${typed || '\x1b[2mTry "fix the tests"\x1b[0m'}`, RULE, '  ? for shortcuts']
  }
  const draw = () => process.stdout.write(`\x1b[2J\x1b[H${body().join('\r\n')}`)

  const answered = () => {
    const answers = Object.fromEntries(state.questions.map((q, i) => [q.question, [...given[i]].sort().map(n => q.options[n].label).join(', ')]))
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
      if (!q.options[n - 1]) return
      if (q.multiSelect) {
        if (!given[at].delete(n - 1)) given[at].add(n - 1)
      } else {
        given[at].add(n - 1)
        at++
        if (state.questions.length === 1) answered()
      }
    } else typed += n
  }
  const cancel = () => {
    const id = state.permission?.id ?? state.asked
    if (state.permission || state.questions) tell(user([{ type: 'tool_result', tool_use_id: id, content: 'The user doesn’t want to proceed with this tool use.', is_error: true }]), user([{ type: 'text', text: '[Request interrupted by user for tool use]' }]))
    if (!isMenu) settled()
    isMenu = false
    delete state.permission
    delete state.questions
    save()
  }
  const enter = () => {
    if (state.questions && !isMenu) return at < state.questions.length ? at++ : answered()
    if (!typed) return
    if (typed === '/model') {
      isMenu = true
      tell({ type: 'system', subtype: 'local_command', content: '<command-name>/model</command-name><command-args></command-args>' })
    } else {
      const [, command, args = ''] = /^(\/\S+)\s*([\s\S]*)$/.exec(typed) ?? []
      tell(user(command ? `<command-message>${command.slice(1)}</command-message>\n<command-name>${command}</command-name>\n<command-args>${args}</command-args>` : typed))
      settled()
    }
    typed = ''
  }

  process.stdin.setRawMode(true)
  process.stdout.write('\x1b[?2004h')
  process.stdin.on('data', data => {
    let rest = String(data)
    while (rest) {
      const paste = /^\x1b\[200~([\s\S]*?)\x1b\[201~/.exec(rest)
      if (paste) typed += paste[1].replaceAll('\r', '\n')
      else if (rest.startsWith('\x1b[C')) at++
      else if (rest[0] === '\x1b') cancel()
      else if (rest[0] === '\r') enter()
      else if (/[1-9]/.test(rest[0])) digit(Number(rest[0]))
      else typed += rest[0]
      rest = rest.slice(paste ? paste[0].length : rest.startsWith('\x1b[C') ? 3 : 1)
    }
    draw()
  })
  draw()
  setInterval(() => {}, 1000)
}
