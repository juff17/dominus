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
