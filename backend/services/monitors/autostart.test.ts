import assert from 'node:assert/strict'
import { test } from 'node:test'

import { autoStartPatch, loginsOf, openedBy } from './autostart.ts'
import type { HostResult, Pr } from './forge.ts'

const off = { 'monitors.autoStart': false, 'monitors.autoStartAuthors': [] }
const on = { 'monitors.autoStart': true, 'monitors.autoStartAuthors': ['jl'] }

test('turning auto-start on with no names adds your logins', () => {
  assert.deepEqual(autoStartPatch({ 'monitors.autoStart': true }, off, ['jl', 'jl-gl']), { patch: { 'monitors.autoStart': true, 'monitors.autoStartAuthors': ['jl', 'jl-gl'] }, warning: '' })
})

test('turning it on with no names and no login keeps it off, with a warning', () => {
  const r = autoStartPatch({ 'monitors.autoStart': true }, off, [])
  assert.deepEqual(r.patch, { 'monitors.autoStart': false })
  assert.match(r.warning, /login/)
})

test('removing the last name turns it off, with a warning', () => {
  const r = autoStartPatch({ 'monitors.autoStartAuthors': [] }, on, ['jl'])
  assert.deepEqual(r.patch, { 'monitors.autoStartAuthors': [], 'monitors.autoStart': false })
  assert.match(r.warning, /No names/)
})

test('names already there, other names, or the switch off change nothing', () => {
  for (const [patch, now] of [
    [{ 'monitors.autoStart': true }, { ...off, 'monitors.autoStartAuthors': ['sam'] }],
    [{ 'monitors.autoStartAuthors': ['renovate[bot]'] }, on],
    [{ 'monitors.autoStart': false }, on],
    [{ 'monitors.autoStartAuthors': [] }, off],
    [{ 'hub.endedFor': 9 }, off],
  ] as const)
    assert.deepEqual(autoStartPatch({ ...patch }, now as typeof off, ['jl']), { patch, warning: '' })
})

test('logins: each host’s name once, and opened by matches a bot with or without its suffix', () => {
  const host = (me: string) => ({ forge: 'gh', host: 'h', me, at: 0, ms: 0, prs: [], ok: true }) as HostResult
  assert.deepEqual(loginsOf([host('jl'), host('JL'), host(''), host('jl-gl')]), ['jl', 'jl-gl'])
  const pr = (author: string) => ({ author }) as Pr
  assert.equal(openedBy(pr('renovate'), ['renovate[bot]']), true)
  assert.equal(openedBy(pr('Sam'), ['sam']), true)
  assert.equal(openedBy(pr('jl'), ['sam']), false)
  assert.equal(openedBy(pr(''), ['sam']), false)
})
