import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bare, matching, startedOver, typedPath, under, upFrom } from './folderpath.ts'

test('typed text splits into the folder to list and the words to filter by', () => {
  assert.deepEqual(typedPath('~/projects/'), { dir: '~/projects', q: '' })
  assert.deepEqual(typedPath('~/projects/pay'), { dir: '~/projects', q: 'pay' })
  assert.deepEqual(typedPath('~/'), { dir: '~', q: '' })
  assert.deepEqual(typedPath('~'), { dir: '~', q: '' })
  assert.deepEqual(typedPath(''), { dir: '~', q: '' })
  assert.deepEqual(typedPath('proj'), { dir: '~', q: 'proj' })
  assert.deepEqual(typedPath('/'), { dir: '/', q: '' })
  assert.deepEqual(typedPath('/et'), { dir: '/', q: 'et' })
  assert.deepEqual(typedPath(' /srv//app'), { dir: '/srv', q: 'app' })
})

test('a picked folder has no slash at its end, except the root', () => {
  assert.equal(bare('~/projects/ '), '~/projects')
  assert.equal(bare('~/'), '~')
  assert.equal(bare('/'), '/')
  assert.equal(bare(''), '')
})

test('going in and up', () => {
  assert.equal(under('~/projects', 'api'), '~/projects/api')
  assert.equal(under('/', 'srv'), '/srv')
  assert.equal(upFrom('~/projects/api'), '~/projects')
  assert.equal(upFrom('~/projects'), '~')
  assert.equal(upFrom('/srv'), '/')
  assert.equal(upFrom('~'), null)
  assert.equal(upFrom('/'), null)
})

test('names that start with the words come first, and hidden folders show only after a dot', () => {
  const folders = ['.config', 'admin-portal', 'billing-jobs', 'Infra', 'web'].map(name => ({ name }))
  const names = (q: string) => matching(folders, q).map(f => f.name)
  assert.deepEqual(names('in'), ['Infra', 'admin-portal', 'billing-jobs'])
  assert.deepEqual(names(''), ['admin-portal', 'billing-jobs', 'Infra', 'web'])
  assert.deepEqual(names('.c'), ['.config'])
  assert.deepEqual(names('conf'), [])
})

test('a whole path pasted or typed after the folder already there replaces it', () => {
  assert.equal(startedOver('~/projects/api/', '~/projects/api/~/work/web'), '~/work/web')
  assert.equal(startedOver('~/projects/api/', '~/projects/api//srv/app'), '/srv/app')
  assert.equal(startedOver('~/projects/api/~', '~/projects/api/~/'), '~/')
  assert.equal(startedOver('~/projects/', '~/projects/a'), '~/projects/a')
  assert.equal(startedOver('~/projects/', '~/projects//'), '~/projects//')
  assert.equal(startedOver('', '~/work'), '~/work')
})

test('a path of slashes keeps one, and a long run of them is read at once', () => {
  assert.equal(bare(' /a// '), '/a')
  assert.equal(bare('///'), '/')
  const started = performance.now()
  assert.equal(bare(`${'/'.repeat(60_000)}a`).length, 60_001)
  assert.ok(performance.now() - started < 500)
})
