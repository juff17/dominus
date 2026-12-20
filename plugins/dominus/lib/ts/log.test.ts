import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { logger } from './log.ts'

const WHY = 'A logger wrote through a planted link or blocked on a FIFO. Open log files with O_NOFOLLOW and O_NONBLOCK and write only to a plain file, because sandboxed agents can write some log folders.'

let dir = ''
const was = process.env.AGENT_HUB_LOG_DIR
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'plugin-log-'))
  process.env.AGENT_HUB_LOG_DIR = dir
})
afterEach(() => {
  if (was === undefined) delete process.env.AGENT_HUB_LOG_DIR
  else process.env.AGENT_HUB_LOG_DIR = was
  rmSync(dir, { recursive: true, force: true })
})

test('the plugin logger writes a plain log file in the log folder', () => {
  logger('guard').info('decided', { id: 'a' })
  assert.match(readFileSync(join(dir, 'guard.log'), 'utf8'), / INFO guard: decided \{"id":"a"/)
})

test('the plugin logger never writes through a link planted at its log, because agents can write the log folder', () => {
  const target = join(dir, 'elsewhere')
  writeFileSync(target, 'kept\n')
  symlinkSync(target, join(dir, 'linked.log'))
  assert.doesNotThrow(() => logger('linked').error('planted link'), WHY)
  assert.equal(readFileSync(target, 'utf8'), 'kept\n', WHY)
  assert.equal(lstatSync(join(dir, 'linked.log')).isSymbolicLink(), true, WHY)
})

test('the plugin logger returns at once from a FIFO planted at its log, so a hook is never held up', () => {
  execFileSync('mkfifo', [join(dir, 'piped.log')])
  assert.doesNotThrow(() => logger('piped').error('planted fifo'), WHY)
  assert.equal(lstatSync(join(dir, 'piped.log')).isFIFO(), true, WHY)
})
