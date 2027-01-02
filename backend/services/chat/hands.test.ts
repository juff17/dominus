import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { t } from '../../core/text.ts'
import { chatHands } from './hands.ts'

const RULE = '─'.repeat(60)
const box = (typed: string): string => `● Hello\n\n${RULE}\n❯ ${typed}\n${RULE}\n  ? for shortcuts\n`
const PERMISSION = `${RULE}\n Bash command\n npm test\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n`
const UNNUMBERED = `${RULE}\n  Settings\n\n  ❯ Theme\n    Model\n\n  esc to cancel\n`
const agent = { id: 's1', jobId: 'j1', cwd: '/p/app', pane: null }

function terminal({ blankLooks = 0, shows = null as string | null, openMs = 5000 } = {}) {
  const did: string[] = []
  let looks = 0
  let typed = ''
  let pasted = ''
  const hosted = async (...args: string[]) => {
    const isLook = args[0] === 'capture-pane'
    const isDrawn = looks >= blankLooks
    const now = isDrawn ? 'drawn' : 'blank'
    if (isLook) looks++
    if (args[0] === 'load-buffer') pasted = readFileSync(args.at(-1) ?? '', 'utf8')
    if (args[0] === 'paste-buffer') {
      typed = pasted
      did.push(`${now}: paste ${pasted}`)
    }
    if (args[0] === 'if-shell' && args.at(-1)?.endsWith(' Enter')) {
      typed = ''
      did.push(`${now}: Enter`)
    }
    if (args[0] === 'send-keys') did.push(`${now}: ${args.at(-1)}`)
    return { ok: true, out: isLook && isDrawn ? (shows ?? box(typed)) : '', err: '', exit: 0 }
  }
  const none = async () => ({ ok: false, out: '', err: 'not this one', exit: 1 })
  const chat = chatHands({ tabs: none, hidden: none, hosted, host: { has: () => true }, claude: () => 'claude', takeMs: 1000, menuMs: 1, openMs })
  return { chat, did, looks: () => looks }
}

test('a message to an agent that is still starting waits for its prompt box, then goes out', async () => {
  const { chat, did } = terminal({ blankLooks: 4 })
  assert.deepEqual(await chat.send(agent, 'go on'), { ok: true })
  assert.deepEqual(did, ['drawn: paste go on', 'drawn: Enter'])
})

test('Stop on an agent that is still starting presses Esc only once there is something to stop', async () => {
  const { chat, did } = terminal({ blankLooks: 4 })
  assert.deepEqual(await chat.stop(agent, async () => null), { ok: true })
  assert.deepEqual(did, ['drawn: Escape'])
})

test('a menu still refuses a message: at once and with no key when its choices can be read, else once Esc has not closed it', async () => {
  const refused = { ok: false, why: t('chat.menuOpen') }
  const asks = terminal({ shows: PERMISSION })
  assert.deepEqual(await asks.chat.send(agent, 'go on'), refused)
  assert.ok(asks.looks() < 4, `${asks.looks()} looks`)
  const other = terminal({ shows: UNNUMBERED, openMs: 1 })
  assert.deepEqual(await other.chat.send(agent, 'go on'), refused)
  assert.deepEqual(asks.did, [])
  assert.deepEqual([...new Set(other.did)], ['drawn: Escape'])
})

test('a terminal that stays blank is out of reach, for a message and for Stop', async () => {
  const { chat, did } = terminal({ blankLooks: Number.POSITIVE_INFINITY, openMs: 1 })
  const gone = { ok: false, why: t('chat.noTerminal') }
  assert.deepEqual(await chat.send(agent, 'go on'), gone)
  assert.deepEqual(await chat.stop(agent, async () => null), gone)
  assert.deepEqual(did, [])
})

test('text the user left in the terminal is never sent along', async () => {
  const { chat, did } = terminal({ blankLooks: 2, shows: box('half a thought') })
  assert.deepEqual(await chat.send(agent, 'go on'), { ok: false, why: t('chat.halfTyped') })
  assert.deepEqual(did, [])
})

const ROWS = ['Default (recommended)  Opus 5.6 · For complex work', 'Opus 5.6 ✔             For complex work', 'Fable 5.2              For your toughest challenges', 'Sonnet 5.6             Most efficient', 'Haiku 5.5              Fastest']
const LEVELS = ['Low', 'Medium', 'High', 'xHigh', 'Max']
const SWITCH = `${'▔'.repeat(60)}\n  Switch model?\n  Your next response will be slower\n  ❯ 1. Yes, switch to Sonnet 5.6\n    2. No, go back\n  enter to confirm · esc to cancel\n`

function modelTerminal({ doesAsk = false, isStuck = false, isBlocked = false } = {}) {
  const did: string[] = []
  let shown: 'box' | 'menu' | 'asks' = 'box'
  let typed = ''
  let pasted = ''
  let row = 1
  let level = 2
  const menu = () => `${'▔'.repeat(60)}\n  Select model\n${ROWS.map((r, i) => `  ${i === row ? '❯' : ' '} ${i + 1}.  ${r}`).join('\n')}\n    ▸   More models\n  ● ${LEVELS[level]} effort ←/→ to adjust\n  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel\n`
  const press = (key: string) => {
    did.push(key)
    if (key === 'Escape') shown = 'box'
    if (key === '1') shown = 'box'
    if (key === 's') shown = doesAsk ? 'asks' : 'box'
    if (isStuck) return
    if (key === 'Down') row++
    if (key === 'Up') row--
    if (key === 'Right') level++
    if (key === 'Left') level--
  }
  const hosted = async (...args: string[]) => {
    if (args[0] === 'load-buffer') pasted = readFileSync(args.at(-1) ?? '', 'utf8')
    if (args[0] === 'paste-buffer') typed = pasted
    if (args[0] === 'if-shell' && args.at(-1)?.endsWith(' Enter')) {
      did.push(`${typed} Enter`)
      typed = ''
      shown = 'menu'
    }
    if (args[0] === 'send-keys') press(args.at(-1) ?? '')
    const said = did.includes('s') && !isBlocked ? `  ⎿  Set model to ${ROWS[row].split('  ')[0].replace(' ✔', '')} for this session only\n` : ''
    const screen = shown === 'menu' ? menu() : shown === 'asks' ? SWITCH : said + box(typed)
    return { ok: true, out: args[0] === 'capture-pane' ? screen : '', err: '', exit: 0 }
  }
  const none = async () => ({ ok: false, out: '', err: 'not this one', exit: 1 })
  const chat = chatHands({ tabs: none, hidden: none, hosted, host: { has: () => true }, claude: () => 'claude', takeMs: 200, menuMs: 1, openMs: 200 })
  return { chat, did }
}

test('a model and an effort are picked in the /model menu, for this session only', async () => {
  const { chat, did } = modelTerminal()
  assert.deepEqual(await chat.setModel(agent, { model: 'sonnet', effort: 'low' }), { ok: true, model: 'Sonnet 5.6', effort: 'low' })
  assert.deepEqual(did, ['/model Enter', 'Down', 'Down', 'Left', 'Left', 's'])
})

test('Claude asking to confirm a switch is answered yes', async () => {
  const { chat, did } = modelTerminal({ doesAsk: true })
  assert.deepEqual(await chat.setModel(agent, { model: 'haiku' }), { ok: true, model: 'Haiku 5.5', effort: 'high' })
  assert.deepEqual(did.slice(-2), ['s', '1'])
})

test('a menu that does not move is closed, and nothing is picked', async () => {
  const { chat, did } = modelTerminal({ isStuck: true })
  assert.deepEqual(await chat.setModel(agent, { effort: 'max' }), { ok: false, why: t('chat.notTaken') })
  assert.deepEqual(did, ['/model Enter', 'Right', 'Escape'])
})

test('a switch Claude never says it made is not called done', async () => {
  const { chat } = modelTerminal({ isBlocked: true })
  assert.deepEqual(await chat.setModel(agent, { model: 'sonnet' }), { ok: false, why: t('chat.notTaken') })
})
