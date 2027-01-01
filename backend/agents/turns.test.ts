import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { type Turn, saidOn, transcriptPage, typedTurns } from './turns.ts'

const line = (type: string, content: unknown, more: object = {}) => saidOn(JSON.stringify({ type, message: { role: type, content }, ...more }), '/t.jsonl')
const text = { type: 'text', text: 'It retries twice' }
const tool = { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }

test('what is said is what the user typed and the agent answered, without tools and their output', () => {
  assert.deepEqual(line('user', 'Retry the login'), ['Retry the login'])
  assert.deepEqual(line('user', '<command-message>work</command-message>\n<command-name>/dominus:work</command-name>\n<command-args>Retry the refunds twice</command-args>'), ['/dominus:work Retry the refunds twice'])
  assert.deepEqual(line('user', '<system-reminder>Hidden</system-reminder>'), [])
  assert.deepEqual(line('user', [text]), ['It retries twice'])
  assert.deepEqual(line('user', 'It has "toolUseResult": and ,"toolUseResult": in it'), ['It has "toolUseResult": and ,"toolUseResult": in it'])
  assert.deepEqual(line('assistant', [text, tool]), ['It retries twice'])
  assert.deepEqual(line('assistant', [tool]), [])
  assert.deepEqual(line('user', [{ type: 'tool_result', content: [text] }], { toolUseResult: 'x' }), [])
  assert.deepEqual(line('user', 'Hidden', { isMeta: true }), [])
  assert.deepEqual(line('system', 'Hidden'), [])
  assert.deepEqual(saidOn('{"type":"user", broken', '/t.jsonl'), [])
})

test('pasted words are read without their tags, also when the message starts with them', async t => {
  const pasted = '<pasted_content id="8dfd">\nThe log\n</pasted_content id="8dfd">'
  const { file, page } = past(t, row('user', `\n\n${pasted}\n`) + row('user', pasted) + row('user', [{ type: 'text', text: `See:\n\n${pasted}\n` }]) + row('user', '<system-reminder>Hidden</system-reminder>'))
  assert.deepEqual(line('user', `\n\n${pasted}\n`), ['The log'])
  assert.deepEqual(await typedTurns(file), ['The log', 'The log', 'See:The log'])
  assert.deepEqual((await page(null)).turns.map(x => x.text).toSorted(), ['See:The log', 'The log', 'The log'])
})

const OUT = 'ein Zeichen zu viel: ü\n'.repeat(400)
const row = (type: string, content: unknown) => `${JSON.stringify({ type, message: { role: type, content } })}\n`
const step = (i: number): string => row('user', `Step ${i}`) + row('assistant', [{ type: 'text', text: `Doing ${i} ü` }, { type: 'tool_use', name: 'Bash', input: { command: `run ${i}` } }]) + row('user', [{ type: 'tool_result', content: OUT }])
const steps = (n: number) => Array.from({ length: n }, (_, i) => step(i)).join('')
const saidIn = (n: number) => Array.from({ length: n }, (_, i) => [`Step ${i}`, `Doing ${i} ü`, `Bash(run ${i})`]).flat()

function past(t: TestContext, text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'turns-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'projects', '-w', 's.jsonl')
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
  return { file, page: (cursor: string | null, limit = 200) => transcriptPage({ id: 's', cwd: '/w' }, cursor, limit, dir) }
}
type Past = ReturnType<typeof past>
async function toStart(p: Past, limit: number, cursor: string | null = null, had: Turn[] = []): Promise<string[]> {
  const { turns, nextCursor } = await p.page(cursor, limit)
  const all = [...had, ...turns]
  return nextCursor === null ? all.map(x => x.text).reverse() : toStart(p, limit, nextCursor, all)
}

test('a long transcript is read back page by page to its start, each turn once, also when a page ends inside a message', async t => {
  const p = past(t, steps(500))
  assert.deepEqual(await toStart(p, 200), saidIn(500))
  assert.deepEqual(await toStart(past(t, steps(5)), 1), saidIn(5))
  assert.equal((await p.page(null, 200)).turns[0].text, 'Bash(run 499)')
})

test('a transcript that grows between two pages loses and repeats nothing', async t => {
  const p = past(t, steps(100))
  const { turns, nextCursor } = await p.page(null, 50)
  appendFileSync(p.file, `${step(100)}{"type":"user","message":{"content":"half`)
  assert.deepEqual([...await toStart(p, 50, nextCursor), ...turns.map(x => x.text).reverse()], saidIn(100))
  assert.equal((await p.page(null, 1)).turns[0].text, 'Bash(run 100)', 'a half-written line waits for its end')
})

test('the place an app got from the version before, a count of turns, still goes on from there', async t => {
  const p = past(t, steps(10))
  assert.deepEqual((await p.page('5', 3)).turns.map(x => x.text), ['Doing 1 ü', 'Step 1', 'Bash(run 0)'])
  assert.deepEqual(await toStart(p, 3, '5'), saidIn(10).slice(0, 5))
  assert.deepEqual(await p.page('0'), { turns: [], nextCursor: null })
  assert.deepEqual(await p.page('nonsense'), { turns: [], nextCursor: null })
})

test('an older page that can’t be read is an error, not the start of the transcript', { skip: process.getuid?.() === 0 && 'root reads every file' }, async t => {
  const p = past(t, steps(10))
  const { nextCursor } = await p.page(null, 5)
  chmodSync(p.file, 0)
  await assert.rejects(p.page(nextCursor), /EACCES/)
})

test('what the user typed comes in order, without what the agent said', async t => {
  assert.deepEqual(await typedTurns(past(t, steps(3)).file), ['Step 0', 'Step 1', 'Step 2'])
})

test('the first page of a past chat comes before any other work gets a turn', async t => {
  const p = past(t, steps(500))
  let isOthersTurn = false
  setImmediate(() => (isOthersTurn = true))
  assert.equal((await p.page(null)).turns.length, 200)
  assert.equal(isOthersTurn, false)
})
