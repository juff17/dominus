import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { expanduser, hasCode, here, isOsError, isdir, joinPath, lexists, normpath, parentName, parentOf, pathExpanduser, pyName, realpath, resolvingOnce, split } from '../lib/ts/pypath.ts'
import { cpuMs } from '../../../tests/cpu.ts'
import { within } from '../../../tests/guard-box.ts'

const WHY = 'Join paths without collapsing `..`, because the guard resolves links afterwards and `link/..` is the parent of the link’s target. A removed working folder must resolve to /.'

function folder(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pypath-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('joinPath keeps .. as it is and lets an absolute part start over, like os.path.join', () => {
  assert.equal(joinPath('/a/link', '../api.token'), '/a/link/../api.token', WHY)
  assert.equal(joinPath('/a/link/', '..'), '/a/link/..', WHY)
  assert.equal(joinPath('', 'b'), 'b')
  assert.equal(joinPath('/a', '/b'), '/b')
})

test('realpath of link/.. lands in the folder of the link’s target, not beside the link', t => {
  const dir = folder(t)
  mkdirSync(join(dir, 'real', 'inner'), { recursive: true })
  mkdirSync(join(dir, 'links'))
  symlinkSync(join(dir, 'real', 'inner'), join(dir, 'links', 'link'))
  assert.equal(realpath(joinPath(join(dir, 'links', 'link'), '..')), join(dir, 'real'), WHY)
})

test('here() is / once the working folder is removed, so the guard still decides a command run from a deleted folder', t => {
  const dir = folder(t)
  const gone = join(dir, 'gone')
  mkdirSync(gone)
  const back = process.cwd()
  try {
    process.chdir(gone)
    rmdirSync(gone)
    assert.equal(here(), '/', WHY)
  } finally {
    process.chdir(back)
  }
})

const table = <T>(read: (path: string) => T, cases: [string, T][]): void => {
  for (const [path, want] of cases) assert.deepEqual(read(path), want, JSON.stringify(path))
}

test('normpath tidies a path as os.path.normpath does', () =>
  table(normpath, [['', '.'], ['a/./b/../c', 'a/c'], ['/a//b/', '/a/b'], ['//a', '//a'], ['///a', '/a'], ['../../a', '../../a'], ['/../a', '/a'], ['a/../..', '..'], ['a/..', '.'], ['a/../b', 'b']]))

test('split and names are read as Python reads them, and the folder above a bare name is /', () => {
  table(split, [['a/b', ['a', 'b']], ['/a', ['/', 'a']], ['a//b', ['a', 'b']], ['//', ['//', '']], ['a', ['', 'a']], ['a/', ['a', '']]])
  table(pyName, [['a/b', 'b'], ['a/./', 'a'], ['/', '']])
  table(parentName, [['/a/b', 'a'], ['a/b', 'a'], ['/b', ''], ['b', '']])
  table(parentOf, [['/a/b', '/a'], ['/a', '/'], ['a', '/']])
})

test('a home folder is filled in for ~ and ~user, and nowhere else', () => {
  const me = userInfo()
  const at = (home: string | undefined, path: string): string => within(home === undefined ? {} : { HOME: home }, () => expanduser(path))
  assert.deepEqual(['~', '~/x', 'x~', '/~/x'].map(p => at('/h/', p)), ['/h', '/h/x', 'x~', '/~/x'])
  assert.equal(at('/', '~'), '/')
  assert.equal(at(undefined, '~/x'), `${me.homedir}/x`)
  assert.equal(at('/h', '~root/x'), '/root/x')
  assert.equal(at('/h', '~no-such-user/x'), '~no-such-user/x')
})

test('a file tool’s path is tidied but keeps its .., and an unknown user is an error', () => {
  within({ HOME: '/h' }, () => {
    table(pathExpanduser, [['', '.'], ['~/a', '/h/a'], ['./~/a', '/h/a'], ['/~/a', '/~/a'], ['/a/./b/', '/a/b'], ['//a', '//a'], ['///a', '/a'], ['a/../b', 'a/../b'], ['~root/a', '/root/a']])
    assert.throws(() => pathExpanduser('~no-such-user/a'), /home directory/)
  })
})

test('realpath follows links in a row, twice, in a circle and past names that are not there', t => {
  const dir = folder(t)
  mkdirSync(join(dir, 'real', 'sub'), { recursive: true })
  symlinkSync('real', join(dir, 'one'))
  symlinkSync('one', join(dir, 'two'))
  symlinkSync(join(dir, 'real'), join(dir, 'full'))
  symlinkSync('real/sub', join(dir, 'deep'))
  symlinkSync('b', join(dir, 'a'))
  symlinkSync('a', join(dir, 'b'))
  for (const [path, want] of [
    ['two/f', 'real/f'],
    ['full/f', 'real/f'],
    ['deep/f', 'real/sub/f'],
    ['one/../one/f', 'real/f'],
    ['.//one/./f', 'real/f'],
    ['none/../one', 'real'],
    ['a/f', 'a/f'],
  ] as const) {
    assert.equal(realpath(`${dir}/${path}`), `${dir}/${want}`, path)
  }
  assert.equal(realpath('/..'), '/')
  assert.equal(within({}, () => realpath('x')), join(within({}, () => process.cwd()), 'x'))
})

test('whether a path is there or a folder, without failing, and logging only what is odd', t => {
  const dir = folder(t)
  writeFileSync(join(dir, 'f'), '')
  symlinkSync('gone', join(dir, 'dangling'))
  assert.deepEqual(['f', 'dangling', 'none', 'f/x'].map(p => lexists(join(dir, p))), [true, true, false, false])
  assert.deepEqual(['.', 'f', 'dangling', 'none'].map(p => isdir(join(dir, p))), [true, false, false, false])
  const long = join(dir, 'x'.repeat(300))
  within({ AGENT_HUB_LOG_DIR: join(dir, 'logs'), AGENT_HUB_LOG_LEVEL: 'debug' }, () => [lexists(join(dir, 'none')), isdir(join(dir, 'none')), lexists(long), isdir(long)])
  const lines = readFileSync(join(dir, 'logs', 'approval_guard.log'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 2)
  for (const line of lines) assert.match(line, /DEBUG approval_guard: path not checked .*"err":"ENAMETOOLONG"/)
})

test('a system error is told from another coded one, and from a value with no code', () => {
  for (const [value, os, coded] of [[{ code: 'ENOENT' }, true, true], [{ code: 'ERR_X' }, false, true], [{ code: 5 }, false, false], [{}, false, false], [null, false, false], ['ENOENT', false, false]] as const) assert.deepEqual([isOsError(value), hasCode(value)], [os, coded], JSON.stringify(value))
})

test('realpath climbs out of a folder that is missing and follows the links it meets after that', t => {
  const dir = folder(t)
  mkdirSync(join(dir, 'real'))
  symlinkSync(join(dir, 'real'), join(dir, 'link'))
  assert.equal(realpath(`${dir}/gone/a/../../link/x`), join(dir, 'real', 'x'))
  assert.equal(realpath(`${dir}/gone/../link`), join(dir, 'real'))
  assert.equal(realpath(`${dir}/gone/link/../b`), join(dir, 'gone', 'b'))
  assert.equal(realpath(`${dir}/gone/x/../a\0b`), `${dir}/gone/a\0b`)
})

test('a very long path that does not exist is resolved at once', () => {
  const ms = cpuMs(() => assert.equal(realpath(`/no-such-folder${'/aaaa/bbb'.repeat(20_000)}`).length, 180_015))
  assert.ok(ms < 1000, `${ms} ms`)
})

test('a link that is there but cannot be read hides none of the links below it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pypath-'))
  const back = process.cwd()
  t.after(() => {
    process.chdir(back)
    execFileSync('rm', ['-rf', dir])
  })
  const secret = join(realpathSync(dir), 'secret')
  process.chdir(dir)
  for (let depth = 0; depth < 25; depth++) {
    mkdirSync('d'.repeat(200))
    process.chdir('d'.repeat(200))
  }
  symlinkSync(secret, 'notes')
  const cwd = `/proc/${process.pid}/cwd`
  assert.throws(() => readlinkSync(cwd), { code: 'ENAMETOOLONG' })
  assert.equal(realpath(`${cwd}/notes`), secret)
})

test('resolvingOnce gives back what the work gives, one inside another too', () => {
  assert.equal(resolvingOnce(() => resolvingOnce(() => 'done')), 'done')
})
