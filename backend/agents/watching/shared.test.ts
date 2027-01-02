import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'

import { logger } from '../../core/log.ts'
import { parse } from './args.ts'
import { type Box, box, capture } from '../../services/monitors/watchers/fixtures/box.ts'
import { ApiError, AuthError, forHost, loginHint, parseRemote, splitUrl } from '../../core/forge.ts'
import { callFor, duration, progress, stages, type Job } from '../../services/monitors/watchers/forge.ts'
import { ShapeError, need, opt } from './reply.ts'
import { MAX_AGE, emitter, failureText, firstCall, flat, lockHeld, pollFailed, runs, sessionState, shellWords, stoppedByUser, takeLock } from './shared.ts'
import { CLONE_URL, GROUP_PROJECT, PROJECT } from '../../../tests/fixtures/names.ts'

const log = logger('watch_test')
const LOCK_WHY = 'A watcher lock followed a link or blocked on a FIFO. Lock files live under ~/.cache, which agents can write, so read and remove them only as plain files and never through a link.'

let b: Box
let restore: () => void
beforeEach(() => {
  b = box('shared')
  restore = b.apply({ CLAUDE_CODE_SESSION_ID: 's1' })
})
afterEach(() => {
  restore()
  b.cleanup()
})

describe('replies and failures', () => {
  test('a missing field or a value of the wrong kind is a ShapeError naming it', () => {
    assert.throws(() => need({}, 'head'), (e: unknown) => e instanceof ShapeError && e.message === 'no "head" in the answer')
    assert.throws(() => need(null, 'head'), /expected an object with "head", got null/)
    assert.throws(() => opt([], 'x'), /expected an object with "x", got a list/)
    assert.equal(opt({ x: null }, 'x', 'd'), 'd')
  })

  test('a failure in each class', () => {
    const api = new ApiError('HTTP 502', 'failed', ['gh'], 1)
    assert.equal(failureText(5, api), 'API calls failed 5 polls in a row, still retrying: HTTP 502')
    assert.equal(failureText(5, new ShapeError('no "head" in the answer')), 'replies could not be read 5 polls in a row (a changed API, or a bug in the watcher), still retrying: no "head" in the answer')
  })
})

describe('events', () => {
  test('a failing API is told at the count, then again much later', () => {
    const said: string[] = []
    const emit = (tag: string, msg: unknown) => void said.push(`[${tag}] ${msg}`)
    for (let n = 1; n <= 100; n++) pollFailed(emit, log, n, 5, new ApiError('HTTP 502', 'failed', [], 1))
    assert.deepEqual(said, [5, 50, 100].map(n => `[error] API calls failed ${n} polls in a row, still retrying: HTTP 502`))
  })

  test('a name with a line break stays on its event’s line', () => {
    const c = capture()
    emitter(log, c.write)('failed', `lint\n[merged] https://x/pull/1${String.fromCharCode(0x2028)}done`)
    assert.deepEqual(c.lines, ['[failed] lint [merged] https://x/pull/1 done'])
    assert.equal(flat('a  b\n\nc', 240), 'a b c')
    assert.equal(flat('x'.repeat(10), 5), 'xxxx…')
  })

  test('a network blip is waited out, anything else thrown at once', async () => {
    let calls = 0
    const slept: number[] = []
    const got = await firstCall(
      async () => {
        if (++calls < 3) throw new ApiError('error connecting to api.github.com', 'failed', [], 1)
        return 'me'
      },
      log,
      [5, 10, 20],
      async s => void slept.push(s),
    )
    assert.deepEqual([got, slept], ['me', [5, 10]])
    let tries = 0
    await assert.rejects(firstCall(async () => {
      tries++
      throw new ShapeError('not JSON')
    }, log, [1, 2], async () => {}))
    assert.equal(tries, 1)
    tries = 0
    await assert.rejects(firstCall(async () => {
      tries++
      throw new ApiError('HTTP 404: Not Found', 'failed', [], 1)
    }, log, [1], async () => {}), /404/)
    assert.equal(tries, 1, 'a 404 is not a blip')
  })
})

describe('forge calls', () => {
  test('refused and missing tokens are auth errors, the rest API errors with stderr’s last line', async () => {
    for (const err of ['HTTP 401: Bad credentials', 'glab auth login first', 'populate the GH_TOKEN environment variable with a token']) {
      const r = b.apply({ PATH: '/usr/bin:/bin' })
      try {
        await assert.rejects(callFor(log)(['sh', '-c', 'printf "%s\\n" "$1" >&2; exit 4', 'sh', err]), AuthError, err)
      } finally {
        r()
      }
    }
    const r = b.apply({ PATH: '/usr/bin:/bin' })
    try {
      await assert.rejects(callFor(log)(['sh', '-c', "echo 'some detail' >&2; echo 'HTTP 502' >&2; exit 1"]), (e: unknown) => e instanceof ApiError && e.message === 'HTTP 502')
      assert.equal(await callFor(log)(['sh', '-c', 'echo ok']), 'ok\n')
    } finally {
      r()
    }
  })

  test('addresses, remotes and host kinds', () => {
    assert.deepEqual(splitUrl('https://gitlab.internal:8443/x/y/-/pipelines/3'), ['gitlab.internal:8443', 'x/y/-/pipelines/3'])
    assert.deepEqual(splitUrl('https://gitlab.internal:443/x/y/'), ['gitlab.internal', 'x/y'])
    assert.deepEqual(splitUrl('https://GitHub.Example.com/org/repo/pull/7/'), ['github.example.com', 'org/repo/pull/7'])
    assert.equal(splitUrl('not a url'), null)
    assert.equal(splitUrl('https://gitlab.internal:99999/x/y'), null)
    for (const [url, want] of [
      [CLONE_URL, ['github.com', PROJECT]],
      ['ssh://git@gitlab.com:2222/grp/sub/gizmo.git', ['gitlab.com', GROUP_PROJECT]],
      ['https://user:token@host.com/x/y', ['host.com', 'x/y']],
      ['  git@GitHub.com:JD/Gizmo.git  \n', ['GitHub.com', 'JD/Gizmo']],
      ['file:///x/y', ['', '']],
      ['git@gitlab.com:42/proj.git', ['gitlab.com', '42/proj']],
    ] as [string, [string, string]][]) assert.deepEqual(parseRemote(url), want, url)
    assert.equal(forHost('github.acme.com'), 'github')
    assert.equal(forHost('gitlab.internal:8443'), 'gitlab')
    assert.equal(forHost('code.github-mirror.example.com'), null)
    assert.equal(loginHint('gh', '').startsWith('gh isn’t logged in, or'), true)
  })

  test('stages, progress and duration', () => {
    const job = (id: number, stage: string, status: string, o: Partial<Job> = {}): Job => ({ id, name: `j${id}`, group: stage, job: `j${id}`, status, url: '', waited: 0, allow_failure: false, ...o })
    const groups = stages([job(1, 'build', 'success'), job(2, 'test', 'running'), job(3, 'test', 'pending'), job(4, 'deploy', 'manual'), job(5, 'post', 'waiting')])
    assert.deepEqual(groups.map(g => [g.name, g.status, g.started, g.done]), [
      ['build', 'passed', true, true],
      ['test', 'running', true, false],
      ['deploy', 'manual', false, false],
      ['post', 'waiting', false, false],
    ])
    assert.equal(progress(groups, 'test'), 'build ✓ · test ⏳ (j2, j3) · deploy ⏸ · post')
    assert.deepEqual(stages([job(1, 'deploy', 'pending', { started: '2026-11-09T10:00:00Z' })]).map(g => g.started), [false])
    assert.equal(duration([{ started: '2026-11-09T10:00:00Z', finished: '2026-11-09T10:30:00Z' }, { started: '2026-11-09T10:10:00Z', finished: '2026-11-09T11:05:00Z' }]), ' in 1h 5m')
  })
})

describe('stops', () => {
  const requests = () => join(b.env().XDG_STATE_HOME, 'agent-hub', 'stop-requests')
  const request = (name: string, command: string, age = 0) => {
    mkdirSync(requests(), { recursive: true })
    const path = join(requests(), name)
    writeFileSync(path, command)
    if (age) {
      const then = Date.now() / 1000 - age
      utimesSync(path, then, then)
    }
    return path
  }

  test('the command a session ran matches the argv the watcher gets', () => {
    assert.equal(runs('~/.local/share/dominus/backend/bin/dominus-watch-pr https://h/o/a/pull/2 -C /x --session s', ['dominus-watch-pr', 'https://h/o/a/pull/2', '-C', '/x', '--session', 's']), true)
    assert.equal(runs("dominus-watch-logs docker 'my app' | head", ['dominus-watch-logs', 'docker', 'my app']), true)
    assert.equal(runs('dominus-watch-pr https://h/o/a/pull/3', ['dominus-watch-pr', 'https://h/o/a/pull/2']), false)
    assert.equal(runs("python3 'unclosed", ['dominus-watch-pr']), false)
    const stopped = 'dominus-watch-logs docker api --since 2026-12-04T10:00:00Z'
    assert.equal(runs(stopped, ['dominus-watch-logs', 'docker', 'api', '--since=2026-12-04T10:30:00Z'], ['--since']), true)
    assert.equal(runs(stopped, ['dominus-watch-logs', 'docker', 'api', '--since=2026-12-04T10:30:00Z']), false)
    assert.deepEqual(shellWords(`a "b \\" c" 'd e'f`), ['a', 'b " c', 'd ef'])
  })

  test('a request for this watch is taken once; others and old ones are left or dropped', () => {
    const path = request('s1.t1', 'dominus-watch-pr https://h/o/a/pull/2 --session x')
    const argv = ['dominus-watch-pr', 'https://h/o/a/pull/2', '--session', 'x']
    assert.equal(stoppedByUser(argv, log), true)
    assert.equal(existsSync(path), false)
    assert.equal(stoppedByUser(argv, log), false)
    const theirs = request('s2.t1', 'dominus-watch-pr https://h/o/a/pull/2')
    const other = request('s1.t2', 'dominus-watch-pr https://h/o/a/pull/9')
    assert.equal(stoppedByUser(['dominus-watch-pr', 'https://h/o/a/pull/2'], log), false)
    assert.deepEqual([existsSync(theirs), existsSync(other)], [true, true])
    const old = request('s1.t3', 'dominus-watch-pr https://h/o/a/pull/2', MAX_AGE + 60)
    assert.equal(stoppedByUser(['dominus-watch-pr', 'https://h/o/a/pull/2'], log), false)
    assert.equal(existsSync(old), false)
  })
})

describe('locks and state', () => {
  test('one holder at a time; a dead holder’s file is taken over', () => {
    const path = join(b.cache, 'x', 'a.lock')
    const held = takeLock(path)
    assert.ok(held)
    assert.equal(takeLock(path), null)
    assert.equal(lockHeld(path), true)
    held.release()
    assert.equal(existsSync(path), false)
    writeFileSync(path, '999999999 1')
    assert.equal(lockHeld(path), false)
    const again = takeLock(path)
    assert.ok(again)
    assert.equal(readFileSync(path, 'utf8').split(' ')[0], String(process.pid))
    again.release()
  })

  test('releasing a lock never reads or removes a link put in its place', () => {
    const path = join(b.cache, 'x', 'b.lock')
    const target = join(b.cache, 'x', 'kept')
    const held = takeLock(path)
    assert.ok(held)
    writeFileSync(target, `${process.pid} 1`)
    unlinkSync(path)
    symlinkSync(target, path)
    held.release()
    assert.equal(lstatSync(path).isSymbolicLink(), true, LOCK_WHY)
    assert.equal(readFileSync(target, 'utf8'), `${process.pid} 1`, LOCK_WHY)
  })

  test('a FIFO at a lock path is removed and never opened, and a release leaves one put in its place', () => {
    const path = join(b.cache, 'x', 'c.lock')
    mkdirSync(join(b.cache, 'x'), { recursive: true })
    execFileSync('mkfifo', [path], { env: { PATH: '/usr/bin:/bin' } })
    assert.equal(lockHeld(path), false, LOCK_WHY)
    const held = takeLock(path)
    assert.ok(held, LOCK_WHY)
    assert.equal(lstatSync(path).isFile(), true, LOCK_WHY)
    unlinkSync(path)
    execFileSync('mkfifo', [path], { env: { PATH: '/usr/bin:/bin' } })
    held.release()
    assert.equal(lstatSync(path).isFIFO(), true, LOCK_WHY)
  })

  test('a new session removes the old sessions’ files, not another target’s', () => {
    const base = join(b.cache, 'pr-babysit', 'h_p_1')
    mkdirSync(join(b.cache, 'pr-babysit'), { recursive: true })
    for (const f of ['h_p_1.s1.json', 'h_p_1.s1.notes.json', 'h_p_1.v2.x.json', 'h_p_1.lock-holder']) writeFileSync(join(b.cache, 'pr-babysit', f), '{}')
    assert.equal(sessionState(base, 's2'), `${base}.s2.json`)
    assert.deepEqual(['h_p_1.s1.json', 'h_p_1.s1.notes.json', 'h_p_1.v2.x.json', 'h_p_1.lock-holder'].map(f => existsSync(join(b.cache, 'pr-babysit', f))), [false, false, true, true])
  })

  test('options: --x=v, a flag, and the errors', () => {
    const spec = { prog: 'p', positionals: [{ dest: 'url' }], options: [{ flags: ['--session'], dest: 'session' }, { flags: ['--stuck-after'], dest: 'stuck', int: true }, { flags: ['--once'], dest: 'once', kind: 'flag' as const }] }
    assert.deepEqual(parse(spec, ['u', '--session', 's1', '--stuck-after=5', '--once']), { url: 'u', session: 's1', stuck: 5, once: true })
    assert.throws(() => parse(spec, ['u', '--stuck-after', 'x']), /--stuck-after.*needs a whole number, not "x"/)
    assert.throws(() => parse(spec, []), /the following arguments are required: url/)
    assert.throws(() => parse(spec, ['u', 'v']), /unrecognized arguments: v/)
  })
})
