import assert from 'node:assert/strict'
import { mkdirSync, utimesSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'

import { logger } from '../../core/log.ts'
import { parse } from './args.ts'
import { type Box, box, capture } from './fixtures/box.ts'
import { ApiError, AuthError, GitHub, TimeoutExpired, duration, forHost, parseRemote, progress, run, splitUrl, stages, type Job } from './forge.ts'
import { PyError, get, item, pyJson, pyRepr, quote } from './py.ts'
import { MAX_AGE, emitter, failureText, firstCall, flat, lockHeld, pollFailed, runs, sessionState, shlexSplit, stoppedByUser, takeLock } from './shared.ts'

const log = logger('watch_test')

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

describe('Python’s words', () => {
  test('repr, json.dumps and quote', () => {
    assert.equal(pyRepr('head'), "'head'")
    assert.equal(pyRepr("it's"), `"it's"`)
    assert.equal(pyRepr(['gh', 'api', null, true, 1.5]), "['gh', 'api', None, True, 1.5]")
    assert.equal(pyJson({ a: ['x', 'é'], b: null, c: true }), '{"a": ["x", "\\u00e9"], "b": null, "c": true}')
    assert.equal(pyJson({ id: 'p', pr: { key: 'k' } }, 2), '{\n  "id": "p",\n  "pr": {\n    "key": "k"\n  }\n}')
    assert.equal(quote('release 1.x'), 'release%201.x')
    assert.equal(quote('grp/sub/gad', ''), 'grp%2Fsub%2Fgad')
  })

  test('d[k] and d.get(k) fail as Python’s do', () => {
    assert.throws(() => item({}, 'head'), (e: unknown) => e instanceof PyError && e.type === 'KeyError' && e.message === "'head'")
    assert.throws(() => item(null, 'head'), /'NoneType' object is not subscriptable/)
    assert.throws(() => get(null, 'x'), /'NoneType' object has no attribute 'get'/)
    assert.throws(() => item([], 0), /list index out of range/)
  })

  test('a failure in each class', () => {
    assert.equal(failureText(5, new ApiError('HTTP 502')), 'API calls failed 5 polls in a row, still retrying: HTTP 502')
    assert.equal(failureText(5, new PyError('KeyError', "'head'")), "replies could not be read 5 polls in a row (a changed API, or a bug in the watcher), still retrying: KeyError: 'head'")
    assert.equal(new TimeoutExpired(['gh', 'api', 'user'], 90).message, "Command '['gh', 'api', 'user']' timed out after 90 seconds")
  })
})

describe('events', () => {
  test('a failing API is told at the count, then again much later', () => {
    const said: string[] = []
    const emit = (tag: string, msg: unknown) => void said.push(`[${tag}] ${msg}`)
    for (let n = 1; n <= 100; n++) pollFailed(emit, log, n, 5, new ApiError('HTTP 502'))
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
        if (++calls < 3) throw new ApiError('error connecting to api.github.com')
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
      throw new PyError('ValueError', 'not json')
    }, log, [1, 2], async () => {}))
    assert.equal(tries, 1)
    await assert.rejects(firstCall(async () => Promise.reject(new ApiError('HTTP 404: Not Found')), log, [1], async () => {}))
  })
})

describe('forge calls', () => {
  test('refused and missing tokens are auth errors, the rest API errors with stderr’s last line', async () => {
    for (const err of ['HTTP 401: Bad credentials', 'glab auth login first', 'populate the GH_TOKEN environment variable with a token']) {
      const r = b.apply({ PATH: '/usr/bin:/bin' })
      try {
        await assert.rejects(run(['sh', '-c', 'printf "%s\\n" "$1" >&2; exit 4', 'sh', err], log), AuthError, err)
      } finally {
        r()
      }
    }
    const r = b.apply({ PATH: '/usr/bin:/bin' })
    try {
      await assert.rejects(run(['sh', '-c', "echo 'some detail' >&2; echo 'HTTP 502' >&2; exit 1"], log), (e: unknown) => e instanceof ApiError && e.message === 'HTTP 502')
      assert.equal(await run(['sh', '-c', 'echo ok'], log), 'ok\n')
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
      ['git@github.com:u/gad.git', ['github.com', 'u/gad']],
      ['ssh://git@gitlab.com:2222/grp/sub/gad.git', ['gitlab.com', 'grp/sub/gad']],
      ['https://user:token@host.com/x/y', ['host.com', 'x/y']],
      ['  git@GitHub.com:U/Gad.git  \n', ['GitHub.com', 'U/Gad']],
      ['file:///x/y', ['', '']],
      ['git@gitlab.com:42/proj.git', ['gitlab.com', '42/proj']],
    ] as [string, [string, string]][]) assert.deepEqual(parseRemote(url), want, url)
    assert.equal(forHost('github.acme.com'), 'github')
    assert.equal(forHost('gitlab.internal:8443'), 'gitlab')
    assert.equal(forHost('code.github-mirror.example.com'), null)
    assert.equal(new GitHub('', '', log).loginHint().startsWith("gh isn't logged in, or"), true)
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
  const requests = () => join(b.run, 'agent-hub', 'stop-requests')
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
    assert.equal(runs('~/.config/ghostty/bin/dominus-watch-pr https://h/o/a/pull/2 -C /x --session s', ['dominus-watch-pr', 'https://h/o/a/pull/2', '-C', '/x', '--session', 's']), true)
    assert.equal(runs("dominus-watch-logs docker 'my app' | head", ['dominus-watch-logs', 'docker', 'my app']), true)
    assert.equal(runs('dominus-watch-pr https://h/o/a/pull/3', ['dominus-watch-pr', 'https://h/o/a/pull/2']), false)
    assert.equal(runs("python3 'unclosed", ['dominus-watch-pr']), false)
    const stopped = 'dominus-watch-logs docker api --since 2026-12-04T10:00:00Z'
    assert.equal(runs(stopped, ['dominus-watch-logs', 'docker', 'api', '--since=2026-12-04T10:30:00Z'], ['--since']), true)
    assert.equal(runs(stopped, ['dominus-watch-logs', 'docker', 'api', '--since=2026-12-04T10:30:00Z']), false)
    assert.deepEqual(shlexSplit(`a "b \\" c" 'd e'f`), ['a', 'b " c', 'd ef'])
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

  test('a new session removes the old sessions’ files, not another target’s', () => {
    const base = join(b.cache, 'pr-babysit', 'h_p_1')
    mkdirSync(join(b.cache, 'pr-babysit'), { recursive: true })
    for (const f of ['h_p_1.s1.json', 'h_p_1.s1.notes.json', 'h_p_1.v2.x.json', 'h_p_1.lock-holder']) writeFileSync(join(b.cache, 'pr-babysit', f), '{}')
    assert.equal(sessionState(base, 's2'), `${base}.s2.json`)
    assert.deepEqual(['h_p_1.s1.json', 'h_p_1.s1.notes.json', 'h_p_1.v2.x.json', 'h_p_1.lock-holder'].map(f => existsSync(join(b.cache, 'pr-babysit', f))), [false, false, true, true])
  })

  test('argparse words: prefixes, --x=v, and the errors', () => {
    const spec = { prog: 'p', positionals: [{ dest: 'url' }], options: [{ flags: ['--session'], dest: 'session' }, { flags: ['--stuck-after'], dest: 'stuck', int: true }, { flags: ['--once'], dest: 'once', kind: 'flag' as const }] }
    assert.deepEqual(parse(spec, ['u', '--sess', 's1', '--stuck-after=5', '--once']), { url: 'u', session: 's1', stuck: 5, once: true })
    assert.throws(() => parse(spec, ['u', '--stuck-after', 'x']), /argument --stuck-after: invalid int value: 'x'/)
    assert.throws(() => parse(spec, []), /the following arguments are required: url/)
    assert.throws(() => parse(spec, ['u', 'v']), /unrecognized arguments: v/)
  })
})
