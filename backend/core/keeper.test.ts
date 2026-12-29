import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keeper } from './keeper.ts'

function counted() {
  const reads: string[] = []
  const read = (key: string) => async () => {
    reads.push(key)
    return key
  }
  return { reads, read }
}

test('reads asked for at once share one read, and a later one gets the kept answer', async () => {
  const { reads, read } = counted()
  const keep = keeper<string>(2)
  assert.deepEqual(await Promise.all([keep('a', read('a')), keep('a', read('a'))]), ['a', 'a'])
  assert.equal(await keep('a', read('a')), 'a')
  assert.deepEqual(reads, ['a'])
})

test('past its most, the answer unused for longest goes', async () => {
  const { reads, read } = counted()
  const keep = keeper<string>(2)
  await Promise.all(['a', 'b', 'a', 'c', 'a', 'b'].map(key => keep(key, read(key))))
  assert.deepEqual(reads, ['a', 'b', 'c', 'b'])
})

test('a failed read reaches everyone who asked and is tried again next time', async () => {
  const keep = keeper<string>(2)
  const fails = async () => Promise.reject(new Error('git failed'))
  const both = await Promise.allSettled([keep('a', fails), keep('a', fails)])
  assert.deepEqual(both.map(r => r.status), ['rejected', 'rejected'])
  assert.equal(await keep('a', async () => 'read'), 'read')
})
