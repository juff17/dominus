import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Command } from './api.ts'
import { askClaude, commandLists } from './commands.ts'

function claude(t: TestContext, body: string): { program: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'chat-commands-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const program = join(dir, 'claude')
  writeFileSync(program, `#!${process.execPath}\n${body}\n`)
  chmodSync(program, 0o755)
  return { program, dir }
}

const answers = (commands: object[]): string => `
process.stdin.once('data', d => {
  const { request_id } = JSON.parse(String(d))
  console.log(JSON.stringify({ type: 'system', subtype: 'hook_started' }))
  console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { commands: ${JSON.stringify(commands)} } } }))
})
setInterval(() => {}, 1000)`

test('Claude Code’s own list, with where each comes from, and without what nobody can use', async t => {
  const { program, dir } = claude(t, answers([
    { name: 'dominus:check', description: '(dominus) Review and test one change', argumentHint: '[ticket]' },
    { name: 'mine', description: 'My own skill', argumentHint: '' },
    { name: 'usage', description: 'Show the cost', argumentHint: '', aliases: ['cost'], builtin: true },
    { name: 'agents', description: '(removed) Ask Claude instead', builtin: true },
    { name: '__remote-workflow', description: 'Run a workflow', builtin: true },
  ]))
  const found = await askClaude(program, dir)
  assert.deepEqual(found.slice(0, 3), [
    { name: 'dominus:check', what: 'Review and test one change', args: '[ticket]', from: 'dominus', aliases: [] },
    { name: 'mine', what: 'My own skill', args: '', from: '', aliases: [] },
    { name: 'usage', what: 'Show the cost', args: '', from: 'Claude', aliases: ['cost'] },
  ])
  assert.ok(!found.some(c => c.name === 'agents' || c.name.startsWith('_')))
  assert.equal(found.filter(c => c.name === 'resume').length, 1, 'the ones only the terminal has are added')
})

test('a Claude Code that ends or says nothing is an error, not a hang', async t => {
  const ends = claude(t, 'process.exit(3)')
  await assert.rejects(askClaude(ends.program, ends.dir), /ended with 3/)
  const quiet = claude(t, 'setInterval(() => {}, 1000)')
  await assert.rejects(askClaude(quiet.program, quiet.dir, 200), /in time/)
})

const one = (name: string): Command => ({ name, what: '', args: '', from: '', aliases: [] })

test('a folder’s list is kept, and read again behind the old one after a minute', async () => {
  let now = 0
  let n = 0
  const lists = commandLists({ ask: async () => [one(`v${++n}`)], now: () => now, skills: () => [] })
  const names = async () => (await lists('/a')).commands.map(c => c.name)
  assert.deepEqual([await names(), await names(), n], [['v1'], ['v1'], 1])
  now = 61_000
  assert.deepEqual(await names(), ['v1'])
  await setImmediate()
  assert.deepEqual([await names(), n], [['v2'], 2])
})

test('when Claude Code can’t be asked, the skills on disk are listed', async () => {
  const lists = commandLists({ ask: () => Promise.reject(new Error('no')), skills: () => [{ id: 'dominus:check', name: 'check', plugin: 'dominus' }] })
  const { commands, isPartial } = await lists('/a')
  assert.deepEqual([commands.map(c => [c.name, c.from]), isPartial], [[['dominus:check', 'dominus']], true])
})

test('a list that failed is asked for again at once, and the last good one stays meanwhile', async () => {
  let now = 0
  const replies = [() => Promise.reject(new Error('slow')), async () => [one('good')], () => Promise.reject(new Error('slow'))]
  const lists = commandLists({ ask: () => (replies.shift() ?? (async () => [one('good')]))(), now: () => now, skills: () => [] })
  assert.deepEqual(await lists('/a'), { commands: [], isPartial: true })
  assert.deepEqual(await lists('/a'), { commands: [one('good')], isPartial: false }, 'a partial list isn’t handed out again while a whole one is on its way')
  now = 61_000
  await lists('/a')
  await setImmediate()
  assert.deepEqual((await lists('/a')).commands, [one('good')])
})

test('with the clock set back an hour, the commands are read again', async () => {
  let n = 0
  let now = 10_000_000
  const lists = commandLists({ ask: async () => [one(`v${++n}`)], now: () => now, skills: () => [] })
  await lists('/a')
  now -= 3_600_000
  await lists('/a')
  await setImmediate()
  assert.equal(n, 2)
})
