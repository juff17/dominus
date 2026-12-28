import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { Level, logger } from './log.ts'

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

const NAMES = ['AGENT_HUB_LOG_LEVEL', 'AGENT_HUB_DEBUG', 'AGENT_HUB_SANDBOX_LOG_DIR', 'CLAUDE_CODE_SESSION_ID', 'AGENT_HUB_LOG_DIR'] as const
function having(vars: Partial<Record<(typeof NAMES)[number], string>>, work: () => void): void {
  const before = NAMES.map(name => process.env[name])
  for (const name of NAMES) if (name in vars || name !== 'AGENT_HUB_LOG_DIR') delete process.env[name]
  Object.assign(process.env, vars)
  try {
    work()
  } finally {
    NAMES.forEach((name, i) => {
      const old = before[i]
      if (old === undefined) delete process.env[name]
      else process.env[name] = old
    })
  }
}
const read = (name: string): string[] => (existsSync(join(dir, `${name}.log`)) ? readFileSync(join(dir, `${name}.log`), 'utf8').trim().split('\n') : [])
const fieldsOf = (line = ''): unknown => JSON.parse(line.slice(line.indexOf('{')))

test('the level comes from its variable, then from debug, and is info without either', () => {
  for (const [vars, written] of [
    [{}, ['INFO', 'WARN', 'ERROR']],
    [{ AGENT_HUB_DEBUG: '1' }, ['DEBUG', 'INFO', 'WARN', 'ERROR']],
    [{ AGENT_HUB_LOG_LEVEL: 'warn', AGENT_HUB_DEBUG: '1' }, ['WARN', 'ERROR']],
    [{ AGENT_HUB_LOG_LEVEL: 'loud' }, ['INFO', 'WARN', 'ERROR']],
  ] as const) {
    having(vars, () => {
      const log = logger('levels')
      for (const level of Object.values(Level)) log[level]('said')
      assert.deepEqual(read('levels').map(l => l.split(' ')[1]), written)
      assert.deepEqual(Object.values(Level).filter(level => log.enabled(level)).map(l => l.toUpperCase()), written)
      rmSync(join(dir, 'levels.log'))
    })
  }
})

test('every kind of value is written as JSON, and one that can’t be says so', () => {
  having({}, () => {
    const log = logger('values')
    log.info('kept', { n: 1, big: 5n, set: new Set(['a']), none: null, missing: undefined })
    const bad = new Error('broke')
    log.info('failed', { err: bad })
    const silent = new TypeError('')
    delete silent.stack
    log.info('failed', { err: silent })
    const circle: Record<string, unknown> = {}
    circle.self = circle
    log.info('circular', { circle })
    const [kept, failed, unnamed, circular] = read('values')
    assert.deepEqual(fieldsOf(kept), { n: 1, big: '5', set: ['a'] })
    assert.deepEqual(fieldsOf(failed), { err: 'broke', stack: bad.stack })
    assert.deepEqual(fieldsOf(unnamed), { err: 'TypeError' })
    assert.match(circular ?? '', /"logError":"fields not serializable: Converting circular structure/)
  })
})

test('the session is added to every line unless the line names one', () => {
  having({ CLAUDE_CODE_SESSION_ID: 's1' }, () => {
    logger('session').info('a', { x: 1 })
    logger('session').info('b', { claude_session: 's2' })
  })
  having({}, () => logger('session').info('c'))
  assert.deepEqual(read('session').map(l => fieldsOf(l)), [{ x: 1, claude_session: 's1' }, { claude_session: 's2' }, {}])
})

test('a log over 1 MB is set aside on the first write, then looked at every 100', () => {
  const log = logger('big')
  const file = join(dir, 'big.log')
  const fill = (size: number): void => {
    writeFileSync(file, '')
    truncateSync(file, size)
  }
  fill(1024 * 1024 + 1)
  log.error('first')
  assert.deepEqual([existsSync(`${file}.1`), read('big').length], [true, 1])
  rmSync(`${file}.1`)
  fill(1024 * 1024 + 1)
  for (let i = 0; i < 99; i++) log.error('more')
  assert.equal(existsSync(`${file}.1`), false)
  log.error('the hundred and first')
  assert.equal(existsSync(`${file}.1`), true)
  writeFileSync(join(dir, 'even.log'), '')
  truncateSync(join(dir, 'even.log'), 1024 * 1024)
  logger('even').error('x')
  assert.equal(existsSync(join(dir, 'even.log.1')), false)
})

test('a log folder that can’t be written falls back to the sandbox’s own, or to nothing', () => {
  const blocked = join(dir, 'file')
  writeFileSync(blocked, '')
  having({ AGENT_HUB_LOG_DIR: blocked, AGENT_HUB_SANDBOX_LOG_DIR: join(dir, 'other') }, () => logger('moved').error('kept'))
  assert.match(readFileSync(join(dir, 'other', 'moved.log'), 'utf8'), /ERROR moved: kept/)
  having({ AGENT_HUB_LOG_DIR: blocked }, () => assert.doesNotThrow(() => logger('moved').error('lost')))
})

test('the log file is closed after each line', () => {
  const open = (): number => readdirSync('/proc/self/fd').length
  const log = logger('closed')
  log.error('x')
  const before = open()
  for (let i = 0; i < 20; i++) log.error('x')
  assert.equal(open(), before)
})
