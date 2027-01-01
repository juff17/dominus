import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'hub-images-'))
process.env.AGENT_HUB_LOG_DIR = join(dir, 'logs')
after(() => rmSync(dir, { recursive: true, force: true }))

const images = await import('./images.ts')

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

test('a pasted image is saved in the folder given, and its path comes back', () => {
  const path = images.saveImage(PNG, 'png', join(dir, 'pasted'))
  assert.match(path, /\/pasted\/image-\d{8}-\d{6}-[a-z0-9]+\.png$/)
  assert.deepEqual(readFileSync(path), PNG)
})

test('files named on the command line are copied in, or say why not', () => {
  const a = join(dir, 'shot one.png')
  writeFileSync(a, PNG)
  const [copied] = images.attachFiles([a], join(dir, 'copied'))
  assert.ok('image' in copied)
  assert.match(copied.image, /\/copied\/image-.*\.png$/)
  assert.deepEqual(readFileSync(copied.image), PNG)
  assert.ok('error' in images.attachFiles([join(dir, 'gone.png')], join(dir, 'copied'))[0])
})

test('placeholders: renumbered in order, taken out of a name, and only well-formed images listed', () => {
  const list = [
    { n: 1, path: '/i/a.png' },
    { n: 3, path: '/i/c.png' },
  ]
  assert.deepEqual(images.renumber('[Image #3] then [Image #1] and [Image #9]', list), {
    text: '[Image #2] then [Image #1] and [Image #9]',
    images: [
      { n: 1, path: '/i/a.png' },
      { n: 2, path: '/i/c.png' },
    ],
  })
  assert.equal(images.withoutImages('[Image #1] fix  the [Image #2] layout'), 'fix the layout')
  assert.deepEqual(images.imageList([{ n: 1, path: '/a.png' }, { n: '2', path: '/b.png' }, { n: 3, path: '' }, null]), [{ n: 1, path: '/a.png' }])
  assert.deepEqual(images.imageList([{ n: 1.5, path: '/a' }, { n: 0, path: '/b' }, { n: 2, path: '/c', junk: 'x'.repeat(10) }]), [{ n: 2, path: '/c' }], 'whole numbers from 1, and nothing else kept')
  assert.equal(images.imagesLine([]), '')
  assert.equal(
    images.imagesLine(list),
    'The prompt has images attached: [Image #1] is /i/a.png, [Image #3] is /i/c.png. Read each one with the Read tool before you start.',
  )
})

test('the sweep removes old images nothing names, and leaves the rest', () => {
  const into = join(dir, 'sweep')
  const save = () => images.saveImage(PNG, 'png', into)
  const [old, named, fresh] = [save(), save(), save()]
  const day = 24 * 60 * 60 * 1000
  const then = (Date.now() - 2 * day) / 1000
  for (const p of [old, named]) utimesSync(p, then, then)
  assert.equal(images.sweepImages(into, new Set([named]), day), 1)
  assert.ok(!existsSync(old))
  assert.deepEqual(readdirSync(into).sort(), [named, fresh].map(p => p.split('/').pop()).sort())
  assert.equal(images.sweepImages(join(dir, 'never-made'), new Set(), day), 0)
})

test('the sweep takes only its own image files, and never through a linked folder', () => {
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const day = 24 * 60 * 60 * 1000
  const then = (Date.now() - 2 * day) / 1000
  for (const name of ['.zshrc', 'notes.txt']) {
    writeFileSync(join(home, name), 'x')
    utimesSync(join(home, name), then, then)
  }
  const pictures = join(dir, 'pictures')
  mkdirSync(pictures)
  const old = images.saveImage(PNG, 'png', pictures)
  utimesSync(old, then, then)
  const linked = join(dir, 'linked')
  symlinkSync(pictures, linked)
  assert.equal(images.sweepImages(linked, new Set(), day), 0)
  assert.ok(existsSync(old), 'an old image behind a link stays')
  assert.equal(images.sweepImages(home, new Set(), day), 0, 'not image-… names')
  assert.deepEqual(readdirSync(home).sort(), ['.zshrc', 'notes.txt'])
})

test('the paths of a message’s images are read back as they were sent, and words that only look like them are not', () => {
  const paths = ['/tmp/a.png', '/tmp/b, c.png']
  const line = images.imagesLine(paths.map((path, i) => ({ n: i + 1, path })))
  assert.deepEqual(images.imagePaths(`See [Image #1] is odd\n\n${line}`), paths)
  assert.deepEqual(images.imagePaths(line), paths)
  assert.deepEqual(images.imagePaths('See [Image #1] is /tmp/a.png'), [])
})
