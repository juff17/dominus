import assert from 'node:assert/strict'
import { test } from 'node:test'
import { iconPixels } from '../gear.ts'
import { hasTrayHost, trayHolder } from './tray.ts'

function desk({ isOn = true, hasHost = true, isBroken = false } = {}) {
  const at = { isOn, hasHost, isBroken, made: 0, shown: 0, isMarked: false }
  const tray = trayHolder({
    make: () => {
      if (at.isBroken) throw new Error('no tray')
      at.made++
      at.shown++
      at.isMarked = false
      return { destroy: () => void at.shown--, mark: on => void (at.isMarked = on) }
    },
    isOn: () => at.isOn,
    hasHost: async () => at.hasHost,
    log: { info: () => {}, warn: () => {} },
  })
  return { at, tray }
}

test('one icon shows while the setting is on, and turning it off takes it away once', () => {
  const { at, tray } = desk()
  assert.equal(tray.sync(), false)
  assert.equal(tray.sync(), false)
  assert.deepEqual([at.made, at.shown], [1, 1])
  at.isOn = false
  assert.equal(tray.sync(), true)
  assert.equal(tray.sync(), false)
  assert.equal(at.shown, 0)
})

test('the dot comes and goes, and an icon made later still has it', async () => {
  const { at, tray } = desk({ hasHost: false })
  tray.mark(true)
  tray.sync()
  assert.equal(at.isMarked, true)
  at.hasHost = true
  await tray.keepsRunning()
  assert.deepEqual([at.made, at.isMarked], [2, true])
  tray.mark(false)
  assert.equal(at.isMarked, false)
})

test('closing the last window keeps the app only with the setting on and a tray to sit in', async () => {
  for (const [isOn, hasHost, want] of [[true, true, true], [true, false, false], [false, true, false]] as const) {
    const { tray } = desk({ isOn, hasHost })
    tray.sync()
    assert.equal(await tray.keepsRunning(), want, `on ${isOn}, host ${hasHost}`)
  }
})

test('an icon made before the tray was there is made again, so it shows', async () => {
  const { at, tray } = desk({ hasHost: false })
  tray.sync()
  at.hasHost = true
  assert.equal(await tray.keepsRunning(), true)
  assert.deepEqual([at.made, at.shown], [2, 1])
  assert.equal(await tray.keepsRunning(), true)
  assert.equal(at.made, 2)
})

test('an icon that can’t be made never leaves the app running unseen', async () => {
  const { tray } = desk({ isBroken: true })
  assert.equal(tray.sync(), false)
  assert.equal(await tray.keepsRunning(), false)
})

test('the tray is there only when the desktop says so', async () => {
  const says = (ok: boolean, out: string) => hasTrayHost(async () => ({ ok, out, err: '', exit: ok ? 0 : 1 }))
  assert.equal(await says(true, '(<true>,)\n'), true)
  assert.equal(await says(true, '(<false>,)\n'), false)
  assert.equal(await says(false, ''), false)
})

test('the icon is the gear on its tile, with clear corners', () => {
  const { bgra, size } = iconPixels({ gear: '#010203', tile: '#040506' })
  const at = (x: number, y: number) => [...bgra.slice((y * size + x) * 4, (y * size + x) * 4 + 4)]
  assert.equal(size, 56)
  assert.deepEqual(at(0, 0), [0, 0, 0, 0])
  assert.deepEqual(at(size / 2, 0), [6, 5, 4, 255])
  assert.deepEqual(at(size / 2, 4), [3, 2, 1, 255])
})

test('the dot sits in the top right corner with a clear ring around it', () => {
  const colors = { gear: '#010203', tile: '#040506' }
  const plain = iconPixels(colors)
  const { bgra, size } = iconPixels({ ...colors, dot: '#070809' })
  const at = (x: number, y: number) => [...bgra.slice((y * size + x) * 4, (y * size + x) * 4 + 4)]
  assert.deepEqual(at(size - 11, 11), [9, 8, 7, 255])
  assert.deepEqual(at(size - 11, 24), [0, 0, 0, 0])
  assert.deepEqual(at(0, size / 2), [6, 5, 4, 255])
  const half = size * (size / 2) * 4
  assert.deepEqual(bgra.slice(half), plain.bgra.slice(half))
})
