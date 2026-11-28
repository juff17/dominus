import assert from 'node:assert/strict'
import { test } from 'node:test'

import { attachImageTo } from './images.ts'

test('an image is numbered after the field’s and its placeholder inserted', () => {
  const into = { images: [{ n: 2, path: '/a.png' }] }
  const typed: string[] = []
  attachImageTo(into, '/b.png', m => void typed.push(m))
  assert.deepEqual(into.images, [
    { n: 2, path: '/a.png' },
    { n: 3, path: '/b.png' },
  ])
  assert.deepEqual(typed, ['[Image #3]'])
  const none: { images?: { n: number; path: string }[] } = {}
  attachImageTo(none, '/c.png', () => {})
  assert.deepEqual(none.images, [{ n: 1, path: '/c.png' }])
})
