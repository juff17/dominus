import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { Kind } from './drawing.ts'
import { type ImageFile, pictures } from './pictures.ts'

const ONE = 's1/one'
const TWO = 's1/two'
const THREE = 's1/three'

function world(t: TestContext, limits: Partial<{ entries: number; size: number }> = {}) {
  const urls = new Set<string>()
  const draws: { source: string; done: (size?: number) => void; failed: () => void }[] = []
  let made = 0
  t.mock.method(URL, 'createObjectURL', () => {
    const url = `blob:${++made}`
    urls.add(url)
    return url
  })
  t.mock.method(URL, 'revokeObjectURL', (url: string) => assert.ok(urls.delete(url), `${url} was revoked twice`))
  const store = pictures(
    { entries: 2, size: 1000, ...limits },
    (_, source) => new Promise<ImageFile>((resolve, reject) => draws.push({ source, done: (size = 10) => resolve({ blob: new Blob(['x'.repeat(size)]), width: size }), failed: () => reject(new Error('no such arrow')) })),
  )
  const drawn = (place: string, source: string, size?: number): Promise<ImageFile> => {
    const picture = store.of(place, Kind.Mermaid, source)
    draws.at(-1)?.done(size)
    return picture
  }
  return { store, draws, urls, drawn }
}

test('a diagram drawn before is not drawn again, and two that ask at once share one drawing', async t => {
  const { store, draws } = world(t)
  const asks = [store.of(ONE, Kind.Mermaid, 'A-->B'), store.of(ONE, Kind.Mermaid, 'A-->B')]
  assert.equal(draws.length, 1)
  assert.equal(store.last(ONE), null)
  draws[0]?.done()
  const [first, second] = await Promise.all(asks)
  assert.equal(first, second)
  assert.equal(store.last(ONE), first)
  const again = store.of(ONE, Kind.Mermaid, 'A-->B')
  assert.equal(draws.length, 1)
  assert.equal(await again, first)
})

test('a changed source or kind is drawn again, and the old picture is gone at once', async t => {
  const { store, draws, drawn } = world(t)
  const old = await drawn(ONE, 'A-->B')
  const next = store.of(ONE, Kind.Mermaid, 'A-->C')
  assert.equal(store.last(ONE), null)
  draws[1]?.done()
  assert.notEqual(await next, old)
  assert.equal(store.last(ONE), await next)
  void store.of(ONE, Kind.Svg, 'A-->C')
  assert.equal(draws.length, 3)
})

test('a drawing of the old source that ends last never takes the place of the new one', async t => {
  const { store, draws } = world(t)
  const old = store.of(ONE, Kind.Mermaid, 'A-->B')
  const next = store.of(ONE, Kind.Mermaid, 'A-->C')
  draws[1]?.done()
  draws[0]?.done()
  await old
  assert.equal(store.last(ONE), await next)
})

test('a drawing that failed is not kept, and the next ask draws it again', async t => {
  const { store, draws, drawn } = world(t)
  const ask = store.of(ONE, Kind.Mermaid, 'A-->B')
  draws[0]?.failed()
  await assert.rejects(ask, /no such arrow/)
  assert.equal(store.last(ONE), null)
  const next = await drawn(ONE, 'A-->B')
  assert.equal(draws.length, 2)
  assert.equal(store.last(ONE), next)
})

test('the ones not used for longest leave when there are too many, or they are too big together', async t => {
  const many = world(t)
  const one = await many.drawn(ONE, 'A-->B')
  await many.drawn(TWO, 'A-->C')
  assert.equal(many.store.last(ONE), one)
  await many.drawn(THREE, 'A-->D')
  assert.deepEqual([ONE, TWO, THREE].map(x => many.store.last(x) !== null), [true, false, true])
  const big = world(t, { entries: 9 })
  await big.drawn(ONE, 'A-->B', 600)
  await big.drawn(TWO, 'A-->C', 600)
  assert.deepEqual([ONE, TWO].map(x => big.store.last(x) !== null), [false, true])
  const huge = await big.drawn(THREE, 'A-->D', 1200)
  assert.equal(huge.width, 1200)
  assert.equal(big.store.last(THREE), null)
})

test('a picture keeps one address while it is kept or shown, and gives it back once it is neither', async t => {
  const { store, urls, drawn } = world(t, { entries: 1 })
  const one = await drawn(ONE, 'A-->B')
  assert.equal(urls.size, 0)
  const [here, there] = [store.show(one), store.show(one)]
  assert.equal(here.url, there.url)
  here.leave()
  there.leave()
  assert.deepEqual([...urls], [here.url])
  const again = store.show(one)
  assert.equal(again.url, here.url)
  const two = await drawn(TWO, 'A-->C')
  assert.deepEqual([...urls], [here.url])
  again.leave()
  assert.equal(urls.size, 0)
  store.show(two).leave()
  assert.equal(urls.size, 1)
  await drawn(ONE, 'A-->B')
  assert.equal(urls.size, 0)
})

test('a picture that was never kept gives its address back when it leaves the screen', t => {
  const { store, urls } = world(t)
  const file = { blob: new Blob(['png']) }
  const shown = store.show(file)
  assert.equal(urls.size, 1)
  shown.leave()
  assert.equal(urls.size, 0)
})
